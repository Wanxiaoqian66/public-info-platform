import { config } from '../config.js';
import { fetchJson } from '../lib/fetch-json.js';
import { mapLimit } from '../lib/concurrency.js';
import { writeRawSnapshot } from '../lib/store.js';

export const id = 'dcd-auto';
export const name = '懂车帝 · 汽车销量榜（第三方终端销量口径）';
export const homepage = 'https://www.dongchedi.com/sales';

/** 慢源：逐月抓取销量榜，缓存 24 小时 */
export const cacheTtlMs = 24 * 60 * 60 * 1000;

const API = 'https://www.dongchedi.com/motor/pc/car/rank_data';
const HEADERS = { referer: 'https://www.dongchedi.com/sales' };
const MAX_MONTHS = 40; // 逐月回溯上限

const monthKey = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`;

function url({ month, offset, count = 100, type = 11 }) {
  return (
    `${API}?aid=1839&app_name=auto_web_pc&city_name=&count=${count}&offset=${offset}` +
    `&month=${month}&new_energy_type=&rank_data_type=${type}` +
    `&brand_id=&price=&manufacturer=&series_type=&nation=0`
  );
}

/** 抓某个月份的完整榜单（分页） */
async function fetchMonth(month) {
  const first = await fetchJson(url({ month, offset: 0 }), { headers: HEADERS, timeoutMs: 20000, retries: 2 });
  const firstList = first.json?.data?.list;
  if (!Array.isArray(firstList) || firstList.length === 0) return null;

  const rows = [...firstList];
  // 接口的 total 恒为 0，只能按 has_more 翻页
  let offset = 100;
  let hasMore = Boolean(first.json?.data?.paging?.has_more);
  let guard = 0;
  while (hasMore && guard < 12) {
    const res = await fetchJson(url({ month, offset }), { headers: HEADERS, timeoutMs: 20000, retries: 1 });
    const list = res.json?.data?.list || [];
    if (list.length === 0) break;
    rows.push(...list);
    hasMore = Boolean(res.json?.data?.paging?.has_more);
    offset += 100;
    guard += 1;
  }
  return rows;
}

export async function fetchData() {
  const now = new Date();
  const months = [];
  for (let i = 1; i <= MAX_MONTHS; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push(monthKey(d));
  }

  // 逐月抓取（从最近月份往前），一旦某月与最新月完全相同即视为超出接口覆盖范围
  const collected = [];
  const latestRows = await fetchMonth(months[0]);
  if (!latestRows) throw new Error('懂车帝销量榜接口返回空数据');
  collected.push({ month: months[0], rows: latestRows });
  const latestSignature = latestRows.slice(0, 5).map((r) => `${r.series_id}:${r.count}`).join('|');

  let missingStreak = 0;
  for (let i = 1; i < months.length; i += 1) {
    // 串行推进，避免对第三方站点造成压力
    const rows = await fetchMonth(months[i]);
    if (!rows) break;
    const signature = rows.slice(0, 5).map((r) => `${r.series_id}:${r.count}`).join('|');
    if (signature === latestSignature) {
      // 该月无数据，接口回落到了最新月；允许偶发缺口，连续 3 个月缺失才停止
      missingStreak += 1;
      if (missingStreak >= 3) break;
      continue;
    }
    missingStreak = 0;
    collected.push({ month: months[i], rows });
  }

  const series = new Map();
  const monthly = [];
  for (const { month, rows } of collected.sort((a, b) => a.month.localeCompare(b.month))) {
    let total = 0;
    for (const r of rows) {
      const count = Number(r.count);
      if (!r.series_name || !Number.isFinite(count) || count <= 0) continue;
      total += count;
      const key = String(r.series_id || r.series_name);
      if (!series.has(key)) {
        series.set(key, {
          seriesId: r.series_id ?? null,
          seriesName: r.series_name,
          brandId: r.brand_id ?? null,
          brandName: r.brand_name || '未标注品牌',
          subBrandName: r.sub_brand_name || null,
          minPrice: r.min_price ?? null,
          maxPrice: r.max_price ?? null,
          priceRange: r.price || null,
          monthly: {},
        });
      }
      const item = series.get(key);
      item.monthly[month] = (item.monthly[month] || 0) + count;
    }
    monthly.push({ month, total, models: rows.length });
  }

  if (monthly.length === 0) throw new Error('懂车帝销量数据解析后为空');

  const records = [...series.values()].map((s) => ({
    ...s,
    months: Object.keys(s.monthly).length,
    latest: s.monthly[monthly[monthly.length - 1].month] ?? null,
    total: Object.values(s.monthly).reduce((a, b) => a + b, 0),
  }));

  await writeRawSnapshot(config.paths.raw, 'dcd-auto', {
    fetchedAt: new Date().toISOString(),
    months: monthly.length,
    series: records.length,
    monthly,
  });

  return {
    records,
    monthly,
    meta: {
      url: url({ month: monthly[monthly.length - 1].month, offset: 0 }),
      homepage,
      latencyMs: null,
      months: monthly.map((m) => m.month),
      firstMonth: monthly[0].month,
      lastMonth: monthly[monthly.length - 1].month,
      seriesCount: records.length,
      unit: '辆',
      note: '懂车帝销量榜（第三方终端销量口径），非中汽协批发口径；接口只回溯到有限月份，超出范围会自动回落到最新月',
    },
  };
}
