import { fetchReport, num, round, yearMonth, monthLabel } from './_eastmoney.js';

export const id = 'eastmoney-money';
export const name = '东方财富 · 货币供应量（转载中国人民银行）';
export const homepage = 'https://data.eastmoney.com/cjsj/hbgyl.html';

/** M2（货币和准货币）、M1（狭义货币）、M0（流通中现金）：余额与同比 */
export async function fetchData() {
  const report = await fetchReport('RPT_ECONOMY_CURRENCY_SUPPLY');

  const records = [];
  for (const r of report.rows) {
    const { year, month } = yearMonth(r.REPORT_DATE);
    if (!year || !month) continue;
    records.push({
      year,
      month,
      date: String(r.REPORT_DATE).slice(0, 10),
      label: monthLabel(year, month),
      m2: num(r.BASIC_CURRENCY),
      m2Yoy: num(r.BASIC_CURRENCY_SAME),
      m2Mom: num(r.BASIC_CURRENCY_SEQUENTIAL),
      m1: num(r.CURRENCY),
      m1Yoy: num(r.CURRENCY_SAME),
      m1Mom: num(r.CURRENCY_SEQUENTIAL),
      m0: num(r.FREE_CASH),
      m0Yoy: num(r.FREE_CASH_SAME),
      m0Mom: num(r.FREE_CASH_SEQUENTIAL),
    });
  }
  records.sort((a, b) => a.year - b.year || a.month - b.month);
  if (records.length === 0) throw new Error('货币供应量数据解析后为空');

  const latest = records[records.length - 1];
  return {
    records,
    meta: {
      url: report.meta.url,
      homepage,
      latencyMs: report.meta.latencyMs,
      count: records.length,
      firstPeriod: records[0].label,
      lastPeriod: latest.label,
      unit: '亿元',
      note: 'M2=货币和准货币，M1=狭义货币，M0=流通中现金；余额单位为亿元，同比为 %',
    },
    helper: { round },
  };
}
