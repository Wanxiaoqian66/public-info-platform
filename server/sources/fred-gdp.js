import { config } from '../config.js';
import { fetchText } from '../lib/fetch-json.js';
import { writeRawSnapshot } from '../lib/store.js';

export const id = 'fred-gdp';
export const name = 'FRED（圣路易斯联储）· OECD MEI / IMF 转载';
export const homepage = 'https://fred.stlouisfed.org/series/CHNGDPNQDSMEI';

/**
 * 三个序列（均为中国官方数据的国际组织转载）：
 *  - 季度现价 GDP：1992Q1 – 2023Q3，单位「元」，为单季值（非累计）
 *  - 年度现价 GDP：1992 – 2025，单位「百万人民币」，与现行修订口径一致
 *  - 年度不变价增速：1992 – 2025，单位 %
 */
const SERIES = {
  quarterlyNominal: { code: 'CHNGDPNQDSMEI', title: '季度现价 GDP（单季，元）' },
  annualNominal: { code: 'NGDPXDCCNA', title: '年度现价 GDP（百万人民币）' },
  annualRealGrowth: { code: 'CHNGDPRAPSMEI', title: '年度不变价增速（%）' },
};

function csvUrl(code) {
  return `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${code}`;
}

async function fetchSeries(code) {
  const { text, latencyMs } = await fetchText(csvUrl(code), {
    accept: 'text/csv,text/plain,*/*',
    timeoutMs: Math.max(config.request.timeoutMs, 25000),
    retries: config.request.retries,
  });
  const lines = text.trim().split(/\r?\n/).slice(1);
  const rows = [];
  for (const line of lines) {
    const [date, raw] = line.split(',');
    const value = Number(raw);
    if (!date || !Number.isFinite(value)) continue;
    rows.push({ date, value });
  }
  if (rows.length === 0) throw new Error(`FRED ${code} 无有效数据`);
  return { rows, latencyMs };
}

export async function fetchData() {
  const [quarterlyRes, annualRes, growthRes] = await Promise.all([
    fetchSeries(SERIES.quarterlyNominal.code),
    fetchSeries(SERIES.annualNominal.code),
    fetchSeries(SERIES.annualRealGrowth.code),
  ]);

  // 季度：元 -> 亿元
  const quarterly = quarterlyRes.rows.map(({ date, value }) => {
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    const quarter = Math.floor((month - 1) / 3) + 1;
    return { year, quarter, label: `${year}Q${quarter}`, singleYi: Number((value / 1e8).toFixed(2)) };
  });

  const growthByYear = new Map(growthRes.rows.map(({ date, value }) => [Number(date.slice(0, 4)), value]));

  // 年度：百万人民币 -> 亿元
  const annual = annualRes.rows.map(({ date, value }) => {
    const year = Number(date.slice(0, 4));
    return {
      year,
      gdpYi: Number((value / 100).toFixed(1)),
      realGrowthPct: growthByYear.get(year) ?? null,
    };
  });

  const latencyMs = Math.max(quarterlyRes.latencyMs, annualRes.latencyMs, growthRes.latencyMs);

  await writeRawSnapshot(config.paths.raw, 'fred-gdp', {
    fetchedAt: new Date().toISOString(),
    quarterlyCount: quarterly.length,
    annualCount: annual.length,
    quarterly,
    annual,
  });

  return {
    quarterly,
    annual,
    meta: {
      url: csvUrl(SERIES.quarterlyNominal.code),
      homepage,
      latencyMs,
      series: SERIES,
      quarterlyCount: quarterly.length,
      quarterlyFirst: quarterly[0]?.label ?? null,
      quarterlyLast: quarterly.at(-1)?.label ?? null,
      annualFirst: annual[0]?.year ?? null,
      annualLast: annual.at(-1)?.year ?? null,
      note: 'OECD MEI 季度现价序列为较早修订口径，本平台按现行年度总量做同比例校准后用于 2005 年及以前的历史衔接。',
    },
  };
}
