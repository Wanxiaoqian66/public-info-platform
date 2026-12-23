import { fetchReport, num, yearMonth, monthLabel } from './_eastmoney.js';

export const id = 'eastmoney-industry';
export const name = '东方财富 · 工业增加值（转载国家统计局）';
export const homepage = 'https://data.eastmoney.com/cjsj/gyzjz.html';

/** 规模以上工业增加值：当月同比、累计同比（国家统计局只发布增速，不发布绝对值） */
export async function fetchData() {
  const report = await fetchReport('RPT_ECONOMY_INDUS_GROW');

  const records = [];
  for (const r of report.rows) {
    const { year, month } = yearMonth(r.REPORT_DATE);
    if (!year || !month) continue;
    records.push({
      year,
      month,
      date: String(r.REPORT_DATE).slice(0, 10),
      label: monthLabel(year, month),
      yoy: num(r.BASE_SAME), // 当月同比
      cumYoy: num(r.BASE_ACCUMULATE), // 累计同比
    });
  }
  records.sort((a, b) => a.year - b.year || a.month - b.month);
  if (records.length === 0) throw new Error('工业增加值数据解析后为空');

  return {
    records,
    meta: {
      url: report.meta.url,
      homepage,
      latencyMs: report.meta.latencyMs,
      count: records.length,
      firstPeriod: records[0].label,
      lastPeriod: records[records.length - 1].label,
      unit: '%',
      note: '规模以上工业增加值同比增速（统计局按可比价计算，仅发布增速）',
    },
  };
}
