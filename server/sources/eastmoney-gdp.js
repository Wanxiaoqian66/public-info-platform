import { config } from '../config.js';
import { fetchJson } from '../lib/fetch-json.js';
import { writeRawSnapshot } from '../lib/store.js';

export const id = 'eastmoney-gdp';
export const name = '东方财富 · 国家宏观经济数据中心';
export const homepage = 'https://data.eastmoney.com/cjsj/gdp.html';

const API =
  'https://datacenter-web.eastmoney.com/api/data/v1/get' +
  '?reportName=RPT_ECONOMY_GDP&columns=ALL&pageSize=500&pageNumber=1' +
  '&sortColumns=REPORT_DATE&sortTypes=-1&source=WEB&client=WEB';

const QUARTER_BY_MONTH = { 3: 1, 6: 2, 9: 3, 12: 4 };

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, d = 4) => (v === null ? null : Number(v.toFixed(d)));

function parsePeriod(reportDate, time) {
  const [y, m] = String(reportDate || '').slice(0, 10).split('-').map(Number);
  const quarter = QUARTER_BY_MONTH[m] || null;
  // "2026年第1-2季度" -> 前两季度累计
  const cumulative = (String(time || '').match(/第1-(\d)季度/) || [])[1];
  const cum = cumulative ? Number(cumulative) : quarter;
  return { year: y, quarter, cumulative: cum, label: `${y}Q${cum}` };
}

/** 抓取并规范化中国季度 GDP（累计值口径） */
export async function fetchData() {
  const { json, latencyMs, url } = await fetchJson(API, {
    headers: { referer: homepage },
    timeoutMs: config.request.timeoutMs,
    retries: config.request.retries,
  });

  const rows = json?.result?.data;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('东方财富返回结果为空或结构变化');
  }

  const records = rows
    .map((r) => {
      const p = parsePeriod(r.REPORT_DATE, r.TIME);
      if (!p.year || !p.cumulative) return null;
      return {
        ...p,
        date: String(r.REPORT_DATE).slice(0, 10),
        reportedLabel: r.TIME || null,
        isAnnual: p.cumulative === 4,
        gdp: num(r.DOMESTICL_PRODUCT_BASE),
        primary: num(r.FIRST_PRODUCT_BASE),
        secondary: num(r.SECOND_PRODUCT_BASE),
        tertiary: num(r.THIRD_PRODUCT_BASE),
        yoy: num(r.SUM_SAME),
        yoyPrimary: num(r.FIRST_SAME),
        yoySecondary: num(r.SECOND_SAME),
        yoyTertiary: num(r.THIRD_SAME),
      };
    })
    .filter((r) => r && r.gdp !== null)
    .sort((a, b) => (a.year - b.year) || (a.cumulative - b.cumulative));

  if (records.length === 0) throw new Error('东方财富数据解析后为空');

  await writeRawSnapshot(config.paths.raw, 'eastmoney-gdp', {
    fetchedAt: new Date().toISOString(),
    url,
    count: records.length,
    records,
  });

  return {
    records,
    meta: {
      url,
      homepage,
      latencyMs,
      count: records.length,
      firstPeriod: records[0].label,
      lastPeriod: records[records.length - 1].label,
      firstDate: records[0].date,
      lastDate: records[records.length - 1].date,
      unit: '亿元',
      note: '季度累计值（现价），同比为可比价增速',
    },
  };
}

export const round4 = round;
