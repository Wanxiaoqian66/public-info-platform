import * as tradeSource from '../sources/eastmoney-trade.js';
import * as categorySource from '../sources/comtrade-trade-categories.js';
import { COLORS, fmt, nf, lineChart, barLineChart, movingAverage, yoyChange } from './_helpers.js';

export const id = 'cn-trade';
export const title = '进出口贸易';
export const subtitle = '海关月度总额 · HS 商品章节进出口品类 · 发布后自动更新';
export const tags = ['外贸', '月度发布', '商品品类'];

export const sources = [
  { id: tradeSource.id, name: tradeSource.name, homepage: tradeSource.homepage, fetch: tradeSource.fetchData, required: true, primary: true },
  {
    id: categorySource.id,
    name: categorySource.name,
    homepage: categorySource.homepage,
    fetch: categorySource.fetchData,
    required: false,
    cacheTtlMs: 24 * 60 * 60 * 1000,
  },
];

export async function build(results) {
  const src = results[tradeSource.id];
  if (!src?.ok) throw new Error(`进出口数据源不可用：${src?.error || '未知错误'}`);

  const records = src.data.records;
  const latest = records[records.length - 1];
  const prev = records[records.length - 2];
  const lastYearSame = records.find((r) => r.year === latest.year - 1 && r.month === latest.month);
  const balanceMa12 = movingAverage(records, 'balance', 12);
  const last12 = records.slice(-12);
  const balance12 = last12.reduce((a, r) => a + (r.balance || 0), 0);
  const categoryResult = results[categorySource.id];
  const categoryData = categoryResult?.ok ? categoryResult.data : null;
  const exportCategories = categoryData
    ? [...categoryData.categories].filter((c) => c.exports > 0).sort((a, b) => b.exports - a.exports)
    : [];
  const importCategories = categoryData
    ? [...categoryData.categories].filter((c) => c.imports > 0).sort((a, b) => b.imports - a.imports)
    : [];
  const totalCategories = categoryData
    ? [...categoryData.categories].filter((c) => c.total > 0).sort((a, b) => b.total - a.total)
    : [];

  // 年度汇总（仅保留完整年度）
  const byYear = new Map();
  for (const r of records) {
    if (!byYear.has(r.year)) byYear.set(r.year, { year: r.year, months: 0, exports: 0, imports: 0 });
    const acc = byYear.get(r.year);
    acc.months += 1;
    acc.exports += r.exports || 0;
    acc.imports += r.imports || 0;
    acc.exportsCumYoy = r.exportsCumYoy ?? acc.exportsCumYoy;
    acc.importsCumYoy = r.importsCumYoy ?? acc.importsCumYoy;
  }
  const annual = [...byYear.values()]
    .filter((a) => a.months === 12)
    .map((a) => ({
      year: a.year,
      exports: Number(a.exports.toFixed(1)),
      imports: Number(a.imports.toFixed(1)),
      balance: Number((a.exports - a.imports).toFixed(1)),
      exportsYoy: a.exportsCumYoy ?? null,
      importsYoy: a.importsCumYoy ?? null,
    }))
    .sort((a, b) => a.year - b.year);

  const cards = [
    {
      key: 'exports',
      label: `当月出口（${latest.label}）`,
      value: fmt.yiUsd(latest.exports),
      delta: latest.exportsYoy,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: `环比 ${fmt.pct(latest.exportsMom)} · 上年同月 ${fmt.yiUsd(lastYearSame?.exports)}`,
      accent: 'blue',
    },
    {
      key: 'imports',
      label: `当月进口（${latest.label}）`,
      value: fmt.yiUsd(latest.imports),
      delta: latest.importsYoy,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: `环比 ${fmt.pct(latest.importsMom)} · 上年同月 ${fmt.yiUsd(lastYearSame?.imports)}`,
      accent: 'violet',
    },
    {
      key: 'balance',
      label: '当月贸易差额',
      value: fmt.yiUsd(latest.balance),
      delta: yoyChange(latest.balance, lastYearSame?.balance),
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: latest.balance >= 0 ? '顺差' : '逆差',
      accent: 'green',
    },
    {
      key: 'exports-cum',
      label: `累计出口（1-${latest.month} 月）`,
      value: fmt.yiUsd(latest.exportsCum, 0),
      delta: latest.exportsCumYoy,
      deltaLabel: '累计同比',
      deltaUnit: '%',
      hint: '海关口径，美元计价',
      accent: 'cyan',
    },
    {
      key: 'imports-cum',
      label: `累计进口（1-${latest.month} 月）`,
      value: fmt.yiUsd(latest.importsCum, 0),
      delta: latest.importsCumYoy,
      deltaLabel: '累计同比',
      deltaUnit: '%',
      hint: '海关口径，美元计价',
      accent: 'amber',
    },
    {
      key: 'balance-12',
      label: '近 12 个月贸易顺差合计',
      value: fmt.wanYiUsd(balance12),
      delta: null,
      hint: `${last12[0]?.label || '—'} → ${latest.label}`,
      accent: 'slate',
    },
  ];

  const x = records.map((r) => r.label);
  const charts = [
    lineChart({
      id: 'trade-levels',
      title: '月度出口与进口规模',
      subtitle: '海关口径当月值（亿美元）',
      x,
      series: [
        { name: '出口', values: records.map((r) => r.exports), color: COLORS.blue, width: 2.2 },
        { name: '进口', values: records.map((r) => r.imports), color: COLORS.violet, width: 2.2 },
      ],
      unit: '亿美元',
      digits: 0,
    }),
    lineChart({
      id: 'trade-yoy',
      title: '进出口同比增速',
      subtitle: '当月同比（%）；0% 为分界线',
      x,
      series: [
        { name: '出口同比', values: records.map((r) => r.exportsYoy), color: COLORS.blue, width: 2 },
        { name: '进口同比', values: records.map((r) => r.importsYoy), color: COLORS.violet, width: 2 },
      ],
      unit: '%',
      guides: [{ value: 0, label: '0%', color: COLORS.slate }],
    }),
    barLineChart({
      id: 'trade-balance',
      title: '贸易差额',
      subtitle: '柱：当月贸易差额（亿美元）· 线：12 个月移动平均',
      x,
      bars: { name: '当月差额', values: records.map((r) => r.balance), color: COLORS.green },
      line: { name: '12 个月均值', values: balanceMa12, color: COLORS.rose },
      leftUnit: '亿美元',
      rightUnit: '亿美元',
      digits: 0,
      guides: [{ value: 0, label: '0', color: COLORS.slate, axis: 'left' }],
      windowable: true,
      defaultWindow: 36,
    }),
    barLineChart({
      id: 'trade-annual',
      title: '年度出口规模与增速',
      subtitle: '柱：年度出口（万亿美元，左轴）· 线：出口同比（%，右轴）',
      x: annual.map((a) => String(a.year)),
      bars: { name: '年度出口', values: annual.map((a) => Number((a.exports / 10000).toFixed(2))), color: COLORS.cyan },
      line: { name: '出口同比', values: annual.map((a) => a.exportsYoy), color: COLORS.rose },
      leftUnit: '万亿美元',
      rightUnit: '%',
      digits: 2,
      ignoreRange: true,
    }),
  ];

  if (categoryData && exportCategories.length && importCategories.length) {
    charts.push(
      barLineChart({
        id: 'trade-category-exports',
        title: `${categoryData.latestYear} 年出口商品类别（HS 章节汇总）`,
        subtitle: '柱：出口额（亿美元，左轴）· 线：同比（%，右轴）· 按出口额排序 · 图表可左右滑动',
        x: exportCategories.map((c) => c.name),
        bars: {
          name: '出口额',
          values: exportCategories.map((c) => c.exports),
          color: COLORS.blue,
        },
        line: {
          name: '出口同比',
          values: exportCategories.map((c) => c.exportsYoy),
          color: COLORS.rose,
        },
        leftUnit: '亿美元',
        rightUnit: '%',
        digits: 2,
        guides: [{ value: 0, label: '0', color: COLORS.slate, axis: 'left' }],
        ignoreRange: true,
        labelAll: true,
        wrapLabels: true,
        labelSpace: 150,
        minBandWidth: 62,
        span: 2,
      }),
      barLineChart({
        id: 'trade-category-imports',
        title: `${categoryData.latestYear} 年进口商品类别（HS 章节汇总）`,
        subtitle: '柱：进口额（亿美元，左轴）· 线：同比（%，右轴）· 按进口额排序 · 图表可左右滑动',
        x: importCategories.map((c) => c.name),
        bars: {
          name: '进口额',
          values: importCategories.map((c) => c.imports),
          color: COLORS.violet,
        },
        line: {
          name: '进口同比',
          values: importCategories.map((c) => c.importsYoy),
          color: COLORS.rose,
        },
        leftUnit: '亿美元',
        rightUnit: '%',
        digits: 2,
        guides: [{ value: 0, label: '0', color: COLORS.slate, axis: 'left' }],
        ignoreRange: true,
        labelAll: true,
        wrapLabels: true,
        labelSpace: 150,
        minBandWidth: 62,
        span: 2,
      }),
    );
  }

  const tables = [
    {
      id: 'trade-monthly-table',
      title: '进出口月度明细',
      subtitle: '最近 36 个月 · 当月值与累计值（亿美元）',
      columns: [
        { key: 'label', label: '月份' },
        { key: 'exports', label: '出口（亿美元）', align: 'right', format: 'number', digits: 2 },
        { key: 'exportsYoy', label: '出口同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'imports', label: '进口（亿美元）', align: 'right', format: 'number', digits: 2 },
        { key: 'importsYoy', label: '进口同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'balance', label: '贸易差额（亿美元）', align: 'right', format: 'number', digits: 2, signed: true },
        { key: 'exportsCumYoy', label: '累计出口同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
      ],
      rows: records.slice(-36).reverse().map((r) => ({ ...r })),
    },
    {
      id: 'trade-annual-table',
      title: '进出口年度明细',
      subtitle: `完整年度 ${annual[0]?.year} → ${annual[annual.length - 1]?.year} · 由 12 个月当月值汇总`,
      ignoreRange: true,
      columns: [
        { key: 'year', label: '年份' },
        { key: 'exports', label: '出口（亿美元）', align: 'right', format: 'number', digits: 0 },
        { key: 'exportsYoy', label: '出口同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'imports', label: '进口（亿美元）', align: 'right', format: 'number', digits: 0 },
        { key: 'importsYoy', label: '进口同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'balance', label: '贸易差额（亿美元）', align: 'right', format: 'number', digits: 0, signed: true },
      ],
      rows: [...annual].reverse().map((a) => ({ ...a })),
    },
  ];

  if (categoryData && totalCategories.length) {
    tables.push({
      id: 'trade-category-table',
      exportKey: 'categories',
      title: `${categoryData.latestYear} 年商品类别进出口明细`,
      subtitle: 'UN Comtrade HS 两分位章节汇总 · 美元计价 · 同比对应上一年度',
      ignoreRange: true,
      columns: [
        { key: 'name', label: '商品类别' },
        { key: 'chapters', label: 'HS 章节' },
        { key: 'exports', label: '出口（亿美元）', align: 'right', format: 'number', digits: 2 },
        { key: 'exportShare', label: '出口占比（%）', align: 'right', format: 'number', digits: 2 },
        { key: 'exportsYoy', label: '出口同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'imports', label: '进口（亿美元）', align: 'right', format: 'number', digits: 2 },
        { key: 'importShare', label: '进口占比（%）', align: 'right', format: 'number', digits: 2 },
        { key: 'importsYoy', label: '进口同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'balance', label: '贸易差额（亿美元）', align: 'right', format: 'number', digits: 2, signed: true },
      ],
      rows: totalCategories.map((c) => ({ ...c })),
    });
  }

  const sourcesStatus = [
    {
      id: tradeSource.id,
      name: tradeSource.name,
      homepage: tradeSource.homepage,
      role: '月度进出口当月值、累计值与同比（主源）',
      ok: true,
      error: null,
      latencyMs: src.latencyMs ?? null,
      coverage: `${src.data.meta.firstPeriod} → ${src.data.meta.lastPeriod}`,
    },
    {
      id: categorySource.id,
      name: categorySource.name,
      homepage: categorySource.homepage,
      role: '中国 HS 商品章节出口、进口与同比（年度品类明细）',
      ok: Boolean(categoryData),
      error: categoryResult?.error || null,
      latencyMs: categoryResult?.latencyMs ?? null,
      optional: true,
      coverage: categoryData ? `${categoryData.latestYear} 年（同比 ${categoryData.previousYear}）` : null,
    },
  ];

  const notes = [
    `覆盖区间：月度 ${src.data.meta.firstPeriod} → ${latest.label}（${records.length} 期）；年度汇总自 ${annual[0]?.year} 年起。`,
    '数据为海关总署口径、美元计价的月度进出口值，原始单位为千美元，平台换算为亿美元展示。',
    '校验：2023 年平台汇总出口 3.38 万亿美元、进口 2.56 万亿美元，与海关总署公布的年度数据一致。',
    '当月值为海关公布的当月数，累计值为年初至当月累计值；年度汇总由 12 个月当月值相加得到。',
    '海关总署通常在每月中旬发布上月数据；平台每 5 分钟巡检数据源，发布后自动更新。',
    categoryData
      ? `商品品类采用 UN Comtrade 中国 HS 两分位章节数据，最新完整年度为 ${categoryData.latestYear} 年；按 19 个类别汇总，覆盖 ${categoryData.meta.chapterCount} 个 HS 章节。`
      : '商品品类数据源本次不可用，总额模块仍正常展示；系统会在下一次巡检时重试。',
    categoryData
      ? `品类合计：出口 ${fmt.wanYiUsd(categoryData.totals.exports)}、进口 ${fmt.wanYiUsd(categoryData.totals.imports)}。UN Comtrade 与海关月度总额因统计来源和到岸/离岸估值时点不同，存在小幅差异。`
      : null,
  ];
  const visibleNotes = notes.filter(Boolean);

  return {
    id,
    title,
    subtitle,
    tags,
    status: 'ok',
    asOf: {
      periodLabel: latest.label,
      periodDate: latest.date,
      coverageStart: src.data.meta.firstPeriod,
    },
    sourceUpdatedAt: latest.date,
    rangePresets: [
      { value: new Date().getFullYear() - 4, label: '近 5 年' },
      { value: new Date().getFullYear() - 9, label: '近 10 年' },
      { value: 'all', label: '全部历史' },
    ],
    cards,
    charts,
    tables,
    sourcesStatus,
    notes: visibleNotes,
    exportKeys: ['monthly', 'annual', ...(categoryData ? ['categories'] : [])],
    dataset: {
      monthly: records.map((r) => ({ ...r })),
      annual,
      ...(categoryData ? { categories: totalCategories.map((c) => ({ ...c })) } : {}),
    },
    fingerprints: {
      latestPeriod: `${latest.label}:${latest.exports}:${latest.imports}`,
      previousPeriod: prev ? `${prev.label}:${prev.exports}` : null,
      latestAnnual: annual.length ? `${annual[annual.length - 1].year}:${annual[annual.length - 1].exports}` : null,
      latestCategories: categoryData
        ? `${categoryData.latestYear}:${categoryData.totals.exports}:${categoryData.totals.imports}`
        : null,
    },
  };
}
