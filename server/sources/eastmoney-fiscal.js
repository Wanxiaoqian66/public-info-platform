import { fetchReport, num, round, yearMonth, monthLabel } from './_eastmoney.js';

export const id = 'eastmoney-fiscal';
export const name = '东方财富 · 全国一般公共预算收入（转载财政部）';
export const homepage = 'https://data.eastmoney.com/cjsj/czsr.html';

/** 财政收入：当月值、当月同比/环比、累计值与累计同比（2008 年起） */
export async function fetchData() {
  const income = await fetchReport('RPT_ECONOMY_INCOME');

  const records = [];
  for (const r of income.rows) {
    const { year, month } = yearMonth(r.REPORT_DATE);
    if (!year || !month) continue;
    const monthly = num(r.BASE);
    records.push({
      year,
      month,
      date: String(r.REPORT_DATE).slice(0, 10),
      label: monthLabel(year, month),
      revenueMonthly: monthly,
      revenueMonthlyYoy: num(r.BASE_SAME),
      revenueMom: num(r.BASE_SEQUENTIAL),
      revenueCum: num(r.BASE_ACCUMULATE),
      revenueCumYoy: num(r.ACCUMULATE_SAME),
      derivedCum:
        monthly !== null && num(r.BASE_ACCUMULATE) !== null
          ? round(r.BASE_ACCUMULATE - monthly, 1)
          : null,
    });
  }
  records.sort((a, b) => a.year - b.year || a.month - b.month);

  if (records.length === 0) throw new Error('财政收入数据解析后为空');
  const latest = records[records.length - 1];

  return {
    records,
    meta: {
      url: income.meta.url,
      homepage,
      latencyMs: income.meta.latencyMs,
      count: records.length,
      firstPeriod: records[0].label,
      lastPeriod: latest.label,
      unit: '亿元',
      note: '全国一般公共预算收入；当月值为财政部公布的当月数，累计值为年初至当月累计数',
    },
  };
}
