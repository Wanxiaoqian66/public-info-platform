import { config } from '../config.js';
import { fetchJson } from '../lib/fetch-json.js';
import { writeRawSnapshot } from '../lib/store.js';

export const id = 'worldbank-cpi';
export const name = '世界银行开放数据 API · 通胀长序列';
export const homepage = 'https://data.worldbank.org/indicator/FP.CPI.TOTL.ZG';

const INDICATOR = 'FP.CPI.TOTL.ZG'; // 消费者价格指数衡量的年通胀率（%）
const DATE_RANGE = '1960:2025';

export async function fetchData() {
  const url =
    `https://api.worldbank.org/v2/country/CHN/indicator/${INDICATOR}` +
    `?format=json&per_page=200&date=${DATE_RANGE}`;
  const { json, latencyMs } = await fetchJson(url, {
    timeoutMs: config.request.timeoutMs,
    retries: config.request.retries,
  });
  const rows = json?.[1];
  if (!Array.isArray(rows)) throw new Error('世界银行 CPI 返回结构变化');

  const records = rows
    .map((r) => ({ year: Number(r.date), inflationPct: r.value === null ? null : Number(r.value.toFixed(2)) }))
    .filter((r) => r.inflationPct !== null)
    .sort((a, b) => a.year - b.year);

  if (records.length === 0) throw new Error('世界银行 CPI 数据为空');

  await writeRawSnapshot(config.paths.raw, 'worldbank-cpi', {
    fetchedAt: new Date().toISOString(),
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
      firstYear: records[0].year,
      lastYear: records[records.length - 1].year,
      apiLastUpdated: json[0]?.lastupdated || null,
      unit: '%',
      note: '年度消费者价格通胀率，用于补充 2008 年以前的长期走势',
    },
  };
}
