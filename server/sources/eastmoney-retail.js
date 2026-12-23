import { fetchReport, num, round, yearMonth, monthLabel } from './_eastmoney.js';

export const id = 'eastmoney-retail';
export const name = '东方财富 · 社会消费品零售总额（转载国家统计局）';
export const homepage = 'https://data.eastmoney.com/cjsj/xfp.html';

/** 社会消费品零售总额：当月值、同比、环比、累计与累计同比 */
export async function fetchData() {
  const report = await fetchReport('RPT_ECONOMY_TOTAL_RETAIL');

  const records = [];
  for (const r of report.rows) {
    const { year, month } = yearMonth(r.REPORT_DATE);
    if (!year || !month) continue;
    records.push({
      year,
      month,
      date: String(r.REPORT_DATE).slice(0, 10),
      label: monthLabel(year, month),
      total: num(r.RETAIL_TOTAL),
      yoy: num(r.RETAIL_TOTAL_SAME),
      mom: num(r.RETAIL_TOTAL_SEQUENTIAL),
      cumTotal: num(r.RETAIL_TOTAL_ACCUMULATE),
      cumYoy: num(r.RETAIL_ACCUMULATE_SAME),
    });
  }
  records.sort((a, b) => a.year - b.year || a.month - b.month);
  if (records.length === 0) throw new Error('社会消费品零售总额数据解析后为空');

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
      note: '当月值为统计口径下的社会消费品零售总额，累计值为年初至当月累计；2020 年及以前部分月份为修订前口径',
    },
    helper: { round },
  };
}
