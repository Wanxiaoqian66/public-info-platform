import * as mofSource from '../sources/mof-fiscal.js';
import * as revSource from '../sources/eastmoney-fiscal.js';
import { COLORS, fmt, nf, lineChart, barLineChart, movingAverage } from './_helpers.js';

export const id = 'cn-fiscal';
export const title = '财政收支';
export const subtitle = '全国一般公共预算收入与支出 · 财政部月度发布 · 慢源自动缓存';
export const tags = ['财政', '月度发布', '自动更新'];

export const sources = [
  { id: mofSource.id, name: mofSource.name, homepage: mofSource.homepage, fetch: mofSource.fetchData, required: true, primary: true, cacheTtlMs: mofSource.cacheTtlMs },
  { id: revSource.id, name: revSource.name, homepage: revSource.homepage, fetch: revSource.fetchData, required: false, primary: false },
];

export async function build(results) {
  const mof = results[mofSource.id];
  if (!mof?.ok) throw new Error(`财政部财政收支数据不可用：${mof?.error || '未知错误'}`);
  const rev = results[revSource.id];

  const records = mof.data.records;
  const latest = records[records.length - 1];
  const prev = records[records.length - 2];
  const lastYearSame = records.find((r) => r.year === latest.year - 1 && r.month === latest.month);
  const balanceMa12 = movingAverage(records, 'balancePeriod', 12);

  // 与东方财富（财政部数据转载）逐期核对收入累计值，用于口径校验
  let checkTotal = 0;
  let checkMatch = 0;
  if (rev?.ok) {
    const revByKey = new Map(rev.data.records.map((r) => [`${r.year}-${r.month}`, r]));
    for (const r of records) {
      const ref = revByKey.get(`${r.year}-${r.month}`);
      if (!ref || ref.revenueCum === null || r.revenueCum === null) continue;
      checkTotal += 1;
      if (Math.abs(ref.revenueCum - r.revenueCum) / ref.revenueCum < 0.005) checkMatch += 1;
    }
  }
  const checkRate = checkTotal ? (checkMatch / checkTotal) * 100 : null;

  const cards = [
    {
      key: 'revenue',
      label: `累计财政收入（${latest.label}）`,
      value: fmt.yi(latest.revenueCum),
      delta: latest.revenueCumYoy,
      deltaLabel: '累计同比',
      deltaUnit: '%',
      hint: `本期收入 ${fmt.yi(latest.revenuePeriod)}`,
      accent: 'blue',
    },
    {
      key: 'expenditure',
      label: `累计财政支出（${latest.label}）`,
      value: fmt.yi(latest.expenditureCum),
      delta: latest.expenditureCumYoy,
      deltaLabel: '累计同比',
      deltaUnit: '%',
      hint: `本期支出 ${fmt.yi(latest.expenditurePeriod)}`,
      accent: 'violet',
    },
    {
      key: 'balance',
      label: '累计收支差额',
      value: fmt.yi(latest.balanceCum),
      delta: null,
      hint: latest.balanceCum < 0 ? '收不抵支（累计赤字）' : '累计盈余',
      accent: latest.balanceCum < 0 ? 'rose' : 'green',
    },
    {
      key: 'tax',
      label: '累计税收收入',
      value: fmt.yi(latest.taxCum),
      delta: latest.taxCumYoy,
      deltaLabel: '累计同比',
      deltaUnit: '%',
      hint: latest.revenueCum && latest.taxCum ? `占财政收入 ${nf((latest.taxCum / latest.revenueCum) * 100, 1)}%` : '',
      accent: 'cyan',
    },
    {
      key: 'non-tax',
      label: '累计非税收入',
      value: fmt.yi(latest.nonTaxCum),
      delta: latest.nonTaxCumYoy,
      deltaLabel: '累计同比',
      deltaUnit: '%',
      hint: latest.revenueCum && latest.nonTaxCum ? `占财政收入 ${nf((latest.nonTaxCum / latest.revenueCum) * 100, 1)}%` : '',
      accent: 'amber',
    },
    {
      key: 'period-balance',
      label: '本期收支差额',
      value: fmt.yi(latest.balancePeriod),
      delta: latest.balancePeriod !== null && lastYearSame?.balancePeriod !== null && lastYearSame?.balancePeriod !== undefined
        ? Number((latest.balancePeriod - lastYearSame.balancePeriod).toFixed(1))
        : null,
      deltaLabel: '较上年同期',
      deltaUnit: '亿元',
      hint: `${prev?.label || '—'} 为 ${fmt.yi(prev?.balancePeriod)}`,
      accent: 'slate',
    },
  ];

  const x = records.map((r) => r.label);
  const charts = [
    lineChart({
      id: 'fiscal-yoy',
      title: '财政收支累计同比',
      subtitle: '年初至当月累计同比（%）；数据来自财政部《财政收支情况》',
      x,
      series: [
        { name: '累计收入同比', values: records.map((r) => r.revenueCumYoy), color: COLORS.blue, width: 2.2 },
        { name: '累计支出同比', values: records.map((r) => r.expenditureCumYoy), color: COLORS.violet, width: 2.2 },
      ],
      unit: '%',
      guides: [{ value: 0, label: '0%', color: COLORS.slate }],
    }),
    lineChart({
      id: 'fiscal-cum',
      title: '累计财政收入与支出',
      subtitle: '年初至当月累计值（亿元）；每年年初重新起算',
      x,
      series: [
        { name: '累计收入', values: records.map((r) => r.revenueCum), color: COLORS.blue, width: 2.2 },
        { name: '累计支出', values: records.map((r) => r.expenditureCum), color: COLORS.violet, width: 2.2 },
      ],
      unit: '亿元',
      digits: 0,
    }),
    barLineChart({
      id: 'fiscal-balance',
      title: '财政收支差额',
      subtitle: '柱：本期收支差额（亿元，绿色为盈余、红色为赤字）· 线：12 期移动平均 · 可拖动',
      x,
      bars: {
        name: '本期差额',
        values: records.map((r) => r.balancePeriod),
        color: COLORS.green,
        negativeColor: COLORS.rose,
      },
      line: { name: '12 期均值', values: balanceMa12, color: COLORS.amber },
      leftUnit: '亿元',
      rightUnit: '亿元',
      digits: 0,
      guides: [{ value: 0, label: '0', color: COLORS.slate, axis: 'left' }],
      windowable: true,
      defaultWindow: 36,
    }),
  ];

  if (rev?.ok) {
    const revRecords = rev.data.records;
    charts.push(
      barLineChart({
        id: 'fiscal-revenue-long',
        title: '财政收入长序列（2008 年起）',
        subtitle: '柱：当月全国一般公共预算收入（亿元）· 线：当月同比（%，右轴）',
        x: revRecords.map((r) => r.label),
        bars: { name: '当月收入', values: revRecords.map((r) => r.revenueMonthly), color: COLORS.cyan },
        line: { name: '当月同比', values: revRecords.map((r) => r.revenueMonthlyYoy), color: COLORS.rose },
        leftUnit: '亿元',
        rightUnit: '%',
        digits: 0,
        ignoreRange: true,
        windowable: true,
        defaultWindow: 48,
      }),
    );
  }

  // 年度汇总：收入取 12 月累计（东方财富长序列），支出取 12 月累计（财政部）
  const yearMap = new Map();
  if (rev?.ok) {
    for (const r of rev.data.records) {
      if (r.month !== 12) continue;
      yearMap.set(r.year, { year: r.year, revenue: r.revenueCum, revenueYoy: r.revenueCumYoy });
    }
  }
  for (const r of records) {
    if (r.month !== 12) continue;
    const row = yearMap.get(r.year) || { year: r.year };
    row.revenue = r.revenueCum ?? row.revenue;
    row.revenueYoy = r.revenueCumYoy ?? row.revenueYoy;
    row.expenditure = r.expenditureCum;
    row.expenditureYoy = r.expenditureCumYoy;
    yearMap.set(r.year, row);
  }
  const annual = [...yearMap.values()]
    .map((r) => ({
      ...r,
      balance: r.revenue !== undefined && r.expenditure !== undefined ? Number((r.revenue - r.expenditure).toFixed(1)) : null,
    }))
    .sort((a, b) => a.year - b.year);

  const tables = [
    {
      id: 'fiscal-monthly-table',
      title: '财政收支月度明细',
      subtitle: `最近 36 期 · ${records.length} 期累计数据来自财政部《财政收支情况》`,
      columns: [
        { key: 'label', label: '期间' },
        { key: 'revenueCum', label: '累计收入（亿元）', align: 'right', format: 'number', digits: 0 },
        { key: 'revenueCumYoy', label: '收入同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'expenditureCum', label: '累计支出（亿元）', align: 'right', format: 'number', digits: 0 },
        { key: 'expenditureCumYoy', label: '支出同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'balanceCum', label: '累计差额（亿元）', align: 'right', format: 'number', digits: 0, signed: true },
        { key: 'balancePeriod', label: '本期差额（亿元）', align: 'right', format: 'number', digits: 0, signed: true },
      ],
      rows: records.slice(-36).reverse().map((r) => ({ ...r })),
    },
    {
      id: 'fiscal-annual-table',
      title: '财政收支年度汇总',
      subtitle: '收入取全年累计（东方财富长序列），支出取财政部 12 月累计值',
      ignoreRange: true,
      columns: [
        { key: 'year', label: '年份' },
        { key: 'revenue', label: '财政收入（亿元）', align: 'right', format: 'number', digits: 0 },
        { key: 'revenueYoy', label: '收入同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'expenditure', label: '财政支出（亿元）', align: 'right', format: 'number', digits: 0 },
        { key: 'expenditureYoy', label: '支出同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'balance', label: '收支差额（亿元）', align: 'right', format: 'number', digits: 0, signed: true },
      ],
      rows: [...annual].reverse(),
    },
  ];

  const sourceMeta = (r) => ({ ok: Boolean(r?.ok), error: r?.error || null, latencyMs: r?.latencyMs ?? null });

  const sourcesStatus = [
    {
      id: mofSource.id,
      name: mofSource.name,
      homepage: mofSource.homepage,
      role: '月度财政收支（收入与支出，主源）· 抓取结果缓存 12 小时',
      ...sourceMeta(mof),
      coverage: `${mof.data.meta.firstPeriod} → ${mof.data.meta.lastPeriod}`,
      note: mof.data.meta.note,
    },
    {
      id: revSource.id,
      name: revSource.name,
      homepage: revSource.homepage,
      role: '财政收入长序列（2008 年起）与逐期核对',
      ...sourceMeta(rev),
      coverage: rev?.ok ? `${rev.data.meta.firstPeriod} → ${rev.data.meta.lastPeriod}` : null,
      optional: true,
    },
  ];

  const notes = [
    `覆盖区间：${mof.data.meta.firstPeriod} → ${latest.label}（${records.length} 期）；财政支出数据自 2015 年起，财政收入长序列自 2008 年起。`,
    '数据来自财政部国库司月度《财政收支情况》：收入为全国一般公共预算收入，支出为全国一般公共预算支出，均为年初至当月累计值。',
    `口径校验：财政部文章解析出的累计收入与东方财富转载值逐期比对，一致率 ${checkRate === null ? '—' : checkRate.toFixed(1) + '%'}（${checkMatch}/${checkTotal} 期，允许 0.5% 以内差异）。`,
    '「本期」收支由同一年内相邻两期的累计值相减得到；每年第一期（1-2 月合刊）的本期值包含 1 月与 2 月。',
    '2022 年多期数据同时给出「按自然口径计算」与「扣除留抵退税因素后」两种增速，平台取自然口径值；2015 年部分期次存在同口径差异，以财政部原文为准。',
    '财政部通常每月中下旬发布上月数据；该数据源为慢速站点，平台抓取后缓存 12 小时，避免频繁请求。',
  ];

  return {
    id,
    title,
    subtitle,
    tags,
    status: 'ok',
    asOf: {
      periodLabel: latest.label,
      periodDate: latest.url,
      coverageStart: mof.data.meta.firstPeriod,
    },
    sourceUpdatedAt: latest.label,
    rangePresets: [
      { value: new Date().getFullYear() - 4, label: '近 5 年' },
      { value: new Date().getFullYear() - 9, label: '近 10 年' },
      { value: 'all', label: '全部历史' },
    ],
    cards,
    charts,
    tables,
    sourcesStatus,
    notes,
    exportKeys: ['monthly', 'annual'],
    dataset: { monthly: records.map((r) => ({ ...r })), annual },
    fingerprints: {
      latestPeriod: `${latest.label}:${latest.revenueCum}:${latest.expenditureCum}`,
      previousPeriod: prev ? `${prev.label}:${prev.revenueCum}` : null,
      latestAnnual: annual.length ? `${annual[annual.length - 1].year}:${annual[annual.length - 1].revenue}` : null,
    },
  };
}
