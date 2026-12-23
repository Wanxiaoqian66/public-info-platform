import { fetchReport, num, round, yearMonth, monthLabel } from './_eastmoney.js';

export const id = 'eastmoney-trade';
export const name = '东方财富 · 海关进出口（转载海关总署）';
export const homepage = 'https://data.eastmoney.com/cjsj/hgjck.html';

const TO_YI_USD = 1e5; // 原始单位为千美元，1 亿美元 = 1e5 千美元

/** 海关月度进出口：当月值、同比、环比、累计值与累计同比 */
export async function fetchData() {
  const customs = await fetchReport('RPT_ECONOMY_CUSTOMS');

  const records = [];
  for (const r of customs.rows) {
    const { year, month } = yearMonth(r.REPORT_DATE);
    if (!year || !month) continue;
    const exportYi = num(r.EXIT_BASE);
    const importYi = num(r.IMPORT_BASE);
    records.push({
      year,
      month,
      date: String(r.REPORT_DATE).slice(0, 10),
      label: monthLabel(year, month),
      exports: exportYi === null ? null : round(exportYi / TO_YI_USD, 1),
      imports: importYi === null ? null : round(importYi / TO_YI_USD, 1),
      balance: exportYi === null || importYi === null ? null : round((exportYi - importYi) / TO_YI_USD, 1),
      exportsYoy: num(r.EXIT_BASE_SAME),
      importsYoy: num(r.IMPORT_BASE_SAME),
      exportsMom: num(r.EXIT_BASE_SEQUENTIAL),
      importsMom: num(r.IMPORT_BASE_SEQUENTIAL),
      exportsCum: num(r.EXIT_ACCUMULATE) === null ? null : round(r.EXIT_ACCUMULATE / TO_YI_USD, 1),
      importsCum: num(r.IMPORT_ACCUMULATE) === null ? null : round(r.IMPORT_ACCUMULATE / TO_YI_USD, 1),
      exportsCumYoy: num(r.EXIT_ACCUMULATE_SAME),
      importsCumYoy: num(r.IMPORT_ACCUMULATE_SAME),
    });
  }
  records.sort((a, b) => a.year - b.year || a.month - b.month);

  if (records.length === 0) throw new Error('进出口数据解析后为空');
  const latest = records[records.length - 1];

  return {
    records,
    meta: {
      url: customs.meta.url,
      homepage,
      latencyMs: customs.meta.latencyMs,
      count: records.length,
      firstPeriod: records[0].label,
      lastPeriod: latest.label,
      unit: '亿美元',
      note: '美元计价、海关口径；当月值由原始千美元换算为亿美元',
    },
  };
}
