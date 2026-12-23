import { fetchReport, num, round, yearMonth, monthLabel } from './_eastmoney.js';

export const id = 'eastmoney-pmi';
export const name = '东方财富 · 采购经理指数（转载国家统计局与中国物流与采购联合会）';
export const homepage = 'https://data.eastmoney.com/cjsj/pmi.html';

/** 制造业与非制造业 PMI（月度），并按相邻月份计算环比变化（百分点） */
export async function fetchData() {
  const pmi = await fetchReport('RPT_ECONOMY_PMI');

  const records = [];
  for (const r of pmi.rows) {
    const { year, month } = yearMonth(r.REPORT_DATE);
    if (!year || !month) continue;
    records.push({
      year,
      month,
      date: String(r.REPORT_DATE).slice(0, 10),
      label: monthLabel(year, month),
      manufacturing: num(r.MAKE_INDEX),
      nonManufacturing: num(r.NMAKE_INDEX),
      manufacturingYoy: num(r.MAKE_SAME),
      nonManufacturingYoy: num(r.NMAKE_SAME),
    });
  }
  records.sort((a, b) => a.year - b.year || a.month - b.month);

  for (let i = 0; i < records.length; i += 1) {
    const prev = records[i - 1];
    const cur = records[i];
    const isConsecutive =
      prev && ((cur.year === prev.year && cur.month === prev.month + 1) || (cur.year === prev.year + 1 && cur.month === 1 && prev.month === 12));
    cur.manufacturingMoM =
      isConsecutive && cur.manufacturing !== null && prev.manufacturing !== null
        ? round(cur.manufacturing - prev.manufacturing, 1)
        : null;
    cur.nonManufacturingMoM =
      isConsecutive && cur.nonManufacturing !== null && prev.nonManufacturing !== null
        ? round(cur.nonManufacturing - prev.nonManufacturing, 1)
        : null;
  }

  // 12 个月移动平均（制造业）
  for (let i = 0; i < records.length; i += 1) {
    const win = records.slice(Math.max(0, i - 11), i + 1).map((r) => r.manufacturing).filter((v) => v !== null);
    records[i].manufacturingMa12 = win.length === 12 ? round(win.reduce((a, b) => a + b, 0) / 12, 2) : null;
  }

  if (records.length === 0) throw new Error('PMI 数据解析后为空');
  const latest = records[records.length - 1];

  return {
    records,
    meta: {
      url: pmi.meta.url,
      homepage,
      latencyMs: pmi.meta.latencyMs,
      count: records.length,
      firstPeriod: records[0].label,
      lastPeriod: latest.label,
      unit: '指数点（50 = 荣枯线）',
      note: 'PMI 为扩散指数，高于 50 表示经济活动扩张；官方 PMI 自 2005 年起发布',
    },
  };
}
