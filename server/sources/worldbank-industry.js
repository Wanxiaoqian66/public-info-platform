import { config } from '../config.js';
import { fetchJson } from '../lib/fetch-json.js';
import { writeRawSnapshot } from '../lib/store.js';

export const id = 'worldbank-industry';
export const name = '世界银行开放数据 API · 分部门增加值';
export const homepage = 'https://data.worldbank.org/indicator/NV.IND.TOTL.CN?locations=CN';

/**
 * 分部门增加值（世界银行 WDI，整理自中国官方统计）：
 *  - 农业 = 第一产业；工业（含建筑业）= 第二产业；服务业 = 第三产业；制造业为工业子项
 *  - CN = 现价本币，KD = 不变价（2015 年不变价美元）
 */
const INDICATORS = {
  agriCur: 'NV.AGR.TOTL.CN',
  indCur: 'NV.IND.TOTL.CN',
  manuCur: 'NV.IND.MANF.CN',
  srvCur: 'NV.SRV.TOTL.CN',
  agriKd: 'NV.AGR.TOTL.KD',
  indKd: 'NV.IND.TOTL.KD',
  srvKd: 'NV.SRV.TOTL.KD',
  gdpCur: 'NY.GDP.MKTP.CN',
  gdpKd: 'NY.GDP.MKTP.KD',
  gdpGrowth: 'NY.GDP.MKTP.KD.ZG',
};

const DATE_RANGE = '1960:2025';
const round = (v, d = 2) => (v === null || v === undefined ? null : Number(v.toFixed(d)));

async function fetchIndicator(code) {
  const url =
    `https://api.worldbank.org/v2/country/CHN/indicator/${code}` +
    `?format=json&per_page=200&date=${DATE_RANGE}`;
  const { json, latencyMs } = await fetchJson(url, {
    timeoutMs: config.request.timeoutMs,
    retries: config.request.retries,
  });
  const rows = json?.[1];
  if (!Array.isArray(rows)) throw new Error(`世界银行 ${code} 返回结构变化`);
  const out = new Map();
  for (const row of rows) if (row.value !== null) out.set(Number(row.date), row.value);
  return { values: out, latencyMs, lastupdated: json[0]?.lastupdated || null };
}

export async function fetchData() {
  const entries = await Promise.all(
    Object.entries(INDICATORS).map(async ([key, code]) => [key, await fetchIndicator(code)]),
  );
  const byKey = Object.fromEntries(entries);

  const years = new Set();
  for (const { values } of Object.values(byKey)) for (const y of values.keys()) years.add(y);

  const records = [...years]
    .sort((a, b) => a - b)
    .map((year) => ({
      year,
      agriCur: byKey.agriCur.values.get(year) ?? null,
      indCur: byKey.indCur.values.get(year) ?? null,
      manuCur: byKey.manuCur.values.get(year) ?? null,
      srvCur: byKey.srvCur.values.get(year) ?? null,
      agriKd: byKey.agriKd.values.get(year) ?? null,
      indKd: byKey.indKd.values.get(year) ?? null,
      srvKd: byKey.srvKd.values.get(year) ?? null,
      gdpCur: byKey.gdpCur.values.get(year) ?? null,
      gdpKd: byKey.gdpKd.values.get(year) ?? null,
      gdpGrowth: byKey.gdpGrowth.values.get(year) ?? null,
    }))
    .filter((r) => r.agriCur !== null || r.indCur !== null || r.gdpCur !== null);

  if (records.length === 0) throw new Error('世界银行分部门数据解析后为空');

  const latencyMs = Math.max(...Object.values(byKey).map((b) => b.latencyMs));
  const withGdp = records.filter((r) => r.gdpCur !== null);
  const latest = withGdp[withGdp.length - 1];

  await writeRawSnapshot(config.paths.raw, 'worldbank-industry', {
    fetchedAt: new Date().toISOString(),
    count: records.length,
    records,
  });

  return {
    records,
    meta: {
      url: `https://api.worldbank.org/v2/country/CHN/indicator/${INDICATORS.indCur}?format=json`,
      homepage,
      latencyMs,
      count: records.length,
      firstYear: records[0].year,
      lastYear: latest?.year ?? null,
      apiLastUpdated: byKey.gdpCur.lastupdated,
      indicators: INDICATORS,
      unit: '现价本币（元）/ 2015 年不变价美元',
      manufacturingFrom: 2004,
      note: '农业=第一产业，工业含建筑业=第二产业，服务业=第三产业；制造业为工业子项，世界银行仅有 2004 年起的现价序列',
    },
    helper: { round },
  };
}

export { round };
