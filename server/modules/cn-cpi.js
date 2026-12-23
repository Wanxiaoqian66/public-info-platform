import * as cpiSource from '../sources/eastmoney-cpi.js';
import * as wbSource from '../sources/worldbank-cpi.js';
import {
  COLORS,
  fmt,
  nf,
  lineChart,
  barLineChart,
  lastValue,
  prevValue,
  movingAverage,
  diff,
} from './_helpers.js';

export const id = 'cn-cpi';
export const title = '居民消费价格指数（CPI）';
export const subtitle = '月度同比与环比 · 与工业生产者出厂价格（PPI）对照 · 发布后自动更新';
export const tags = ['价格', '月度发布', '自动更新'];

export const sources = [
  { id: cpiSource.id, name: cpiSource.name, homepage: cpiSource.homepage, fetch: cpiSource.fetchData, required: true, primary: true },
  { id: wbSource.id, name: wbSource.name, homepage: wbSource.homepage, fetch: wbSource.fetchData, required: false, primary: false },
];

export async function build(results) {
  const src = results[cpiSource.id];
  if (!src?.ok) throw new Error(`CPI 数据源不可用：${src?.error || '未知错误'}`);
  const wb = results[wbSource.id];

  const records = src.data.records;
  const latest = records[records.length - 1];
  const prev = records[records.length - 2];
  const yoy12 = records.slice(-12).map((r) => r.yoy).filter((v) => v !== null);
  const yoy12Avg = yoy12.length ? yoy12.reduce((a, b) => a + b, 0) / yoy12.length : null;
  const scissors = latest.yoy !== null && latest.ppiYoy !== null ? Number((latest.yoy - latest.ppiYoy).toFixed(1)) : null;
  const momAvg12 = movingAverage(records, 'yoy', 12);

  const cards = [
    {
      key: 'cpi-yoy',
      label: `最新月度 CPI 同比（${latest.label}）`,
      value: fmt.pct(latest.yoy),
      delta: diff(latest.yoy, prev?.yoy),
      deltaLabel: '较上月',
      deltaUnit: '个百分点',
      hint: `城市 ${fmt.pct(latest.cityYoy)} · 农村 ${fmt.pct(latest.ruralYoy)}`,
      accent: 'blue',
    },
    {
      key: 'cpi-mom',
      label: '最新月度环比',
      value: fmt.pct(latest.mom),
      delta: diff(latest.mom, prev?.mom),
      deltaLabel: '较上月',
      deltaUnit: '个百分点',
      hint: '环比反映短期价格动能',
      accent: 'cyan',
    },
    {
      key: 'cpi-cum',
      label: `年初以来累计同比（1-${latest.month} 月）`,
      value: fmt.pct(latest.cumYoy),
      delta: null,
      hint: '由国家统计局累计指数换算',
      accent: 'green',
    },
    {
      key: 'ppi',
      label: `PPI 同比（${latest.label}）`,
      value: fmt.pct(latest.ppiYoy),
      delta: diff(latest.ppiYoy, prev?.ppiYoy),
      deltaLabel: '较上月',
      deltaUnit: '个百分点',
      hint: '工业生产者出厂价格指数',
      accent: 'violet',
    },
    {
      key: 'scissors',
      label: 'CPI 与 PPI 剪刀差',
      value: scissors === null ? '—' : `${nf(scissors, 1)} 个百分点`,
      delta: null,
      hint: 'CPI 同比 − PPI 同比；为负表示工业品价格强于消费品价格',
      accent: 'amber',
    },
    {
      key: 'avg12',
      label: '近 12 个月 CPI 同比均值',
      value: fmt.pct(yoy12Avg),
      delta: null,
      hint: `${records[records.length - 12]?.label || '—'} → ${latest.label}`,
      accent: 'slate',
    },
  ];

  const x = records.map((r) => r.label);
  const charts = [
    lineChart({
      id: 'cpi-ppi',
      title: 'CPI 与 PPI 同比走势',
      subtitle: '月度同比（%）；PPI 为工业生产者出厂价格指数',
      x,
      series: [
        { name: 'CPI 同比', values: records.map((r) => r.yoy), color: COLORS.blue, width: 2.4 },
        { name: 'PPI 同比', values: records.map((r) => r.ppiYoy), color: COLORS.black, width: 2.4 },
      ],
      unit: '%',
      guides: [{ value: 0, label: '0%', color: COLORS.slate }],
    }),
    lineChart({
      id: 'cpi-city-rural',
      title: '城市与农村 CPI 同比',
      subtitle: '月度同比（%）；城乡价格走势差异',
      x,
      series: [
        { name: '城市', values: records.map((r) => r.cityYoy), color: COLORS.cyan, width: 2 },
        { name: '农村', values: records.map((r) => r.ruralYoy), color: COLORS.green, width: 2 },
        { name: '全国', values: records.map((r) => r.yoy), color: COLORS.slate, width: 1.6, dash: '4 3' },
      ],
      unit: '%',
      guides: [{ value: 0, label: '0%', color: COLORS.slate }],
    }),
    barLineChart({
      id: 'cpi-trend',
      title: 'CPI 同比与 12 个月移动平均',
      subtitle: '柱：当月同比（%）· 线：12 个月移动平均（%）',
      x,
      bars: { name: '当月同比', values: records.map((r) => r.yoy), color: COLORS.blue },
      line: { name: '12 个月均值', values: momAvg12, color: COLORS.rose },
      leftUnit: '%',
      rightUnit: '%',
      digits: 2,
      windowable: true,
      defaultWindow: 48,
    }),
  ];

  if (wb?.ok) {
    charts.push(
      lineChart({
        id: 'cpi-annual',
        title: '年度通胀长序列（世界银行）',
        subtitle: `消费者价格年通胀率（%）· ${wb.data.meta.firstYear} → ${wb.data.meta.lastYear}`,
        x: wb.data.records.map((r) => String(r.year)),
        series: [{ name: '年度 CPI 通胀', values: wb.data.records.map((r) => r.inflationPct), color: COLORS.amber, width: 2 }],
        unit: '%',
        span: 1,
        ignoreRange: true,
      }),
    );
  }

  const recent = records.slice(-36).reverse();
  const tables = [
    {
      id: 'cpi-monthly-table',
      title: '月度价格指数明细',
      subtitle: '最近 36 个月 · 同比 / 环比 / 累计同比，并附 PPI 同比',
      columns: [
        { key: 'label', label: '月份' },
        { key: 'yoy', label: 'CPI 同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'mom', label: 'CPI 环比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'cumYoy', label: '累计同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'cityYoy', label: '城市同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'ruralYoy', label: '农村同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'ppiYoy', label: 'PPI 同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
      ],
      rows: recent.map((r) => ({ ...r })),
    },
  ];

  if (wb?.ok) {
    const annualRows = wb.data.records
      .slice(-40)
      .reverse()
      .map((r, i, arr) => ({
        year: r.year,
        inflationPct: r.inflationPct,
        change: i + 1 < arr.length ? diff(r.inflationPct, arr[i + 1].inflationPct) : null,
      }));
    tables.push({
      id: 'cpi-annual-table',
      title: '年度通胀（世界银行）',
      subtitle: `最近 ${annualRows.length} 个年度 · 用于补充 2008 年以前的长期走势`,
      ignoreRange: true,
      columns: [
        { key: 'year', label: '年份' },
        { key: 'inflationPct', label: 'CPI 通胀（%）', align: 'right', format: 'number', digits: 2, signed: true },
        { key: 'change', label: '较上年变化（pp）', align: 'right', format: 'number', digits: 2, signed: true },
      ],
      rows: annualRows,
    });
  }

  const sourceMeta = (r) => ({ ok: Boolean(r?.ok), error: r?.error || null, latencyMs: r?.latencyMs ?? null });

  const sourcesStatus = [
    {
      id: cpiSource.id,
      name: cpiSource.name,
      homepage: cpiSource.homepage,
      role: '月度 CPI / PPI（主源）',
      ...sourceMeta(src),
      coverage: `${src.data.meta.firstPeriod} → ${src.data.meta.lastPeriod}`,
    },
    {
      id: wbSource.id,
      name: wbSource.name,
      homepage: wbSource.homepage,
      role: '年度通胀长序列（补充 2008 年以前的走势）',
      ...sourceMeta(wb),
      coverage: wb?.ok ? `${wb.data.meta.firstYear} → ${wb.data.meta.lastYear}` : null,
      optional: true,
    },
  ];

  const notes = [
    `覆盖区间：月度 ${src.data.meta.firstPeriod} → ${latest.label}（${records.length} 期）；年度长序列来自世界银行（${wb?.ok ? `${wb.data.meta.firstYear} 年起` : '补充历史'}）。`,
    'CPI 数据为东方财富转载的国家统计局月度发布值；同比、环比单位均为 %，累计同比由累计指数减 100 换算。',
    'PPI（工业生产者出厂价格指数）与 CPI 同为月度发布，两者走势差异常用于观察工业品与消费品的价格传导。',
    '国家统计局通常在次月 9–10 日发布上月 CPI/PPI；平台每 5 分钟巡检数据源，发布后自动更新。',
    '价格指数为同比口径，季节性因素已通过「同比」而非「环比」部分抵消。',
  ];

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
      annualYear: wb?.ok ? wb.data.meta.lastYear : null,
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
    notes,
    exportKeys: ['monthly', 'annual'],
    dataset: {
      monthly: records.map((r) => ({ ...r })),
      annual: wb?.ok ? wb.data.records.map((r) => ({ ...r })) : [],
    },
    fingerprints: {
      latestPeriod: `${latest.label}:${latest.yoy}:${latest.mom}:${latest.ppiYoy}`,
      previousPeriod: prev ? `${prev.label}:${prev.yoy}` : null,
      worldbankYear: wb?.ok ? String(wb.data.meta.lastYear) : null,
    },
  };
}
