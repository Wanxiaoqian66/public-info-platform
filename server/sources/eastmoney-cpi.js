import { fetchReport, num, round, yearMonth, monthLabel } from './_eastmoney.js';

export const id = 'eastmoney-cpi';
export const name = '东方财富 · 价格指数（转载国家统计局）';
export const homepage = 'https://data.eastmoney.com/cjsj/cpi.html';

/** 居民消费价格指数（CPI）+ 工业生产者出厂价格指数（PPI），均为月度同比/环比 */
export async function fetchData() {
  const [cpi, ppi] = await Promise.all([fetchReport('RPT_ECONOMY_CPI'), fetchReport('RPT_ECONOMY_PPI')]);

  const cpiByKey = new Map();
  for (const r of cpi.rows) {
    const { year, month } = yearMonth(r.REPORT_DATE);
    if (!year || !month) continue;
    cpiByKey.set(`${year}-${month}`, {
      year,
      month,
      date: String(r.REPORT_DATE).slice(0, 10),
      label: monthLabel(year, month),
      yoy: num(r.NATIONAL_SAME),
      mom: num(r.NATIONAL_SEQUENTIAL),
      cumYoy: r.NATIONAL_ACCUMULATE === null || r.NATIONAL_ACCUMULATE === undefined ? null : round(r.NATIONAL_ACCUMULATE - 100),
      cityYoy: num(r.CITY_SAME),
      cityMom: num(r.CITY_SEQUENTIAL),
      ruralYoy: num(r.RURAL_SAME),
      ruralMom: num(r.RURAL_SEQUENTIAL),
    });
  }

  const ppiByKey = new Map();
  for (const r of ppi.rows) {
    const { year, month } = yearMonth(r.REPORT_DATE);
    if (!year || !month) continue;
    ppiByKey.set(`${year}-${month}`, {
      ppiYoy: num(r.BASE_SAME),
      ppiCumYoy:
        r.BASE_ACCUMULATE === null || r.BASE_ACCUMULATE === undefined ? null : round(r.BASE_ACCUMULATE - 100),
    });
  }

  const records = [...cpiByKey.entries()]
    .map(([key, cpiRow]) => ({ ...cpiRow, ...(ppiByKey.get(key) || { ppiYoy: null, ppiCumYoy: null }) }))
    .sort((a, b) => a.year - b.year || a.month - b.month);

  if (records.length === 0) throw new Error('CPI 数据解析后为空');
  const latest = records[records.length - 1];

  return {
    records,
    meta: {
      url: cpi.meta.url,
      homepage,
      latencyMs: Math.max(cpi.meta.latencyMs, ppi.meta.latencyMs),
      count: records.length,
      firstPeriod: records[0].label,
      lastPeriod: latest.label,
      ppiUrl: ppi.meta.url,
      unit: '%',
      note: 'CPI 为全国居民消费价格指数，同比/环比单位为 %；累计同比由累计指数换算',
    },
  };
}
