import { config } from '../config.js';
import { fetchJson } from '../lib/fetch-json.js';
import { writeRawSnapshot } from '../lib/store.js';

export const id = 'worldbank-gdp';
export const name = '世界银行开放数据 API';
export const homepage = 'https://data.worldbank.org/country/china';

const INDICATORS = {
  gdpUsd: 'NY.GDP.MKTP.CD',
  gdpLcu: 'NY.GDP.MKTP.CN',
  growthPct: 'NY.GDP.MKTP.KD.ZG',
  gdpPerCapitaUsd: 'NY.GDP.PCAP.CD',
  gdpPerCapitaLcu: 'NY.GDP.PCAP.CN',
  deflatorPct: 'NY.GDP.DEFL.KD.ZG',
};

const DATE_RANGE = '1960:2025';

function apiUrl(code) {
  return (
    `https://api.worldbank.org/v2/country/CHN/indicator/${code}` +
    `?format=json&per_page=200&date=${DATE_RANGE}`
  );
}

const round = (v, d = 2) => (v === null || v === undefined ? null : Number(v.toFixed(d)));

async function fetchIndicator(code) {
  const { json, latencyMs } = await fetchJson(apiUrl(code), {
    timeoutMs: config.request.timeoutMs,
    retries: config.request.retries,
  });
  const rows = json?.[1];
  if (!Array.isArray(rows)) throw new Error(`世界银行 ${code} 返回结构变化`);
  const out = new Map();
  for (const row of rows) out.set(Number(row.date), row.value);
  return { values: out, latencyMs, meta: json[0] };
}

/** 抓取世界银行年度序列，合并为逐年对象 */
export async function fetchData() {
  const entries = await Promise.all(
    Object.entries(INDICATORS).map(async ([key, code]) => {
      const res = await fetchIndicator(code);
      return [key, res];
    }),
  );

  const byKey = Object.fromEntries(entries);
  const years = new Set();
  for (const { values } of Object.values(byKey)) for (const y of values.keys()) years.add(y);

  const records = [...years]
    .sort((a, b) => a - b)
    .map((year) => ({
      year,
      gdpUsd: byKey.gdpUsd.values.get(year) ?? null,
      gdpLcu: byKey.gdpLcu.values.get(year) ?? null,
      growthPct: byKey.growthPct.values.get(year) ?? null,
      gdpPerCapitaUsd: byKey.gdpPerCapitaUsd.values.get(year) ?? null,
      gdpPerCapitaLcu: byKey.gdpPerCapitaLcu.values.get(year) ?? null,
      deflatorPct: byKey.deflatorPct.values.get(year) ?? null,
    }))
    .filter((r) => r.gdpUsd !== null || r.growthPct !== null);

  if (records.length === 0) throw new Error('世界银行数据解析后为空');

  const latencyMs = Math.max(...Object.values(byKey).map((b) => b.latencyMs));

  await writeRawSnapshot(config.paths.raw, 'worldbank-gdp', {
    fetchedAt: new Date().toISOString(),
    count: records.length,
    records,
  });

  const withGdp = records.filter((r) => r.gdpUsd !== null);
  const latest = withGdp[withGdp.length - 1];

  return {
    records,
    meta: {
      url: apiUrl(INDICATORS.gdpUsd),
      homepage,
      latencyMs,
      count: records.length,
      firstYear: records[0].year,
      lastYear: latest?.year ?? null,
      apiLastUpdated: byKey.gdpUsd.meta?.lastupdated || null,
      indicators: INDICATORS,
      unit: '现价美元 / 百分比',
      note: '年度数据，口径为日历年；含 GDP 现价美元、实际增速、人均 GDP、GDP 平减指数',
    },
  };
}

export { round };
