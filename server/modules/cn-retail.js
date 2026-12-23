import * as retail from '../sources/eastmoney-retail.js';
import { COLORS, fmt, nf, lineChart, barLineChart, movingAverage, yoyChange } from './_helpers.js';

export const id = 'cn-retail';
export const title = '社会消费品零售总额';
export const subtitle = '月度消费数据 · 当月规模、同比与累计口径';
export const tags = ['消费', '月度发布', '自动更新'];

export const sources = [
  { id: retail.id, name: retail.name, homepage: retail.homepage, fetch: retail.fetchData, required: true, primary: true },
];

export async function build(results) {
  const src = results[retail.id];
  if (!src?.ok) throw new Error(`社会消费品零售总额数据源不可用：${src?.error || '未知错误'}`);

  const records = src.data.records;
  const latest = records[records.length - 1];
  const prev = records[records.length - 2];
  const lastYearSame = records.find((r) => r.year === latest.year - 1 && r.month === latest.month);
  // 统计局自 2012 年起不单独发布 1 月数据（2 月为 1-2 月合并口径，当月值缺失）
  const totalOf = (r) => (r ? (r.total ?? (r.month === 2 ? r.cumTotal : null)) : null);

  // 滚动 12 个月 = 上年全年累计 − 上年同期累计 + 本年累计
  // （直接相减只会得到同比增量，不是 12 个月合计）
  const lastYearAnnualCum = records.find((r) => r.year === latest.year - 1 && r.month === 12)?.cumTotal ?? null;
  const ttm =
    latest.cumTotal !== null && lastYearSame?.cumTotal !== null && lastYearAnnualCum !== null
      ? Number((latest.cumTotal + (lastYearAnnualCum - lastYearSame.cumTotal)).toFixed(1))
      : null;

  // 年度汇总：以 12 月累计值为准（避免因 1 月缺失导致少算）
  const annual = records
    .filter((r) => r.month === 12 && r.cumTotal !== null)
    .map((r) => ({
      year: r.year,
      totalYi: r.cumTotal,
      totalWanYi: Number((r.cumTotal / 10000).toFixed(2)),
      yoy: r.cumYoy ?? null,
    }))
    .sort((a, b) => a.year - b.year);
  const latestAnnual = annual[annual.length - 1];

  const cards = [
    {
      key: 'total',
      label: `当月社零总额（${latest.label}）`,
      value: fmt.yi(latest.total, 0),
      delta: latest.yoy,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: `上年同月 ${fmt.yi(lastYearSame?.total, 0)}`,
      accent: 'blue',
    },
    {
      key: 'mom',
      label: '当月环比',
      value: fmt.pct(latest.mom),
      delta: null,
      hint: '环比反映短期消费动能',
      accent: 'cyan',
    },
    {
      key: 'cum',
      label: `累计社零（1-${latest.month} 月）`,
      value: fmt.yi(latest.cumTotal, 0),
      delta: latest.cumYoy,
      deltaLabel: '累计同比',
      deltaUnit: '%',
      hint: `${fmt.wanYi(latest.cumTotal)}`,
      accent: 'violet',
    },
    {
      key: 'annual',
      label: `最近完整年度（${latestAnnual?.year ?? '—'}）`,
      value: fmt.wanYi(latestAnnual?.totalYi),
      delta: latestAnnual?.yoy ?? null,
      deltaLabel: '全年同比',
      deltaUnit: '%',
      hint: '取 12 月累计值（统计局年度口径）',
      accent: 'green',
    },
    {
      key: 'sum12',
      label: '近 12 个月合计（滚动一年）',
      value: fmt.wanYi(ttm),
      delta: null,
      hint: `上年全年 − 上年同期 + 本年累计（截至 ${latest.label}）`,
      accent: 'amber',
    },
    {
      key: 'avg12',
      label: '近 12 个月月均',
      value: ttm === null ? '—' : fmt.yi(ttm / 12, 0),
      delta: null,
      hint: '消费规模的月度中枢',
      accent: 'slate',
    },
  ];

  const charts = [
    barLineChart({
      id: 'retail-monthly',
      title: '当月社零总额与同比',
      subtitle: '柱：当月社会消费品零售总额（亿元，左轴）· 线：同比（%，右轴）',
      x: records.map((r) => r.label),
      bars: { name: '当月总额（2 月为 1-2 月合计）', values: records.map(totalOf), color: COLORS.cyan },
      line: { name: '当月同比', values: records.map((r) => r.yoy), color: COLORS.rose },
      leftUnit: '亿元',
      rightUnit: '%',
      digits: 0,
      windowable: true,
      defaultWindow: 48,
    }),
    lineChart({
      id: 'retail-yoy',
      title: '消费增速走势',
      subtitle: '当月同比与累计同比（%）；0% 为分界线',
      x: records.map((r) => r.label),
      series: [
        { name: '当月同比', values: records.map((r) => r.yoy), color: COLORS.blue, width: 2 },
        { name: '累计同比', values: records.map((r) => r.cumYoy), color: COLORS.amber, width: 2.4 },
      ],
      unit: '%',
      guides: [{ value: 0, label: '0%', color: COLORS.slate }],
      markers: [{ x: '2020年02月', label: '疫情', color: COLORS.slate, dash: true }],
    }),
    barLineChart({
      id: 'retail-annual',
      title: '年度社零总额与增速',
      subtitle: '柱：年度合计（万亿元，左轴）· 线：全年同比（%，右轴）',
      x: annual.map((a) => String(a.year)),
      bars: { name: '年度社零', values: annual.map((a) => a.totalWanYi), color: COLORS.violet },
      line: { name: '同比', values: annual.map((a) => a.yoy), color: COLORS.rose },
      leftUnit: '万亿元',
      rightUnit: '%',
      digits: 2,
      ignoreRange: true,
    }),
  ];

  const tables = [
    {
      id: 'retail-monthly-table',
      title: '社零月度明细',
      subtitle: `最近 36 个月 · ${src.data.meta.firstPeriod} → ${latest.label}`,
      columns: [
        { key: 'label', label: '月份' },
        { key: 'total', label: '当月总额（亿元）', align: 'right', format: 'number', digits: 1 },
        { key: 'yoy', label: '当月同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'mom', label: '环比（%）', align: 'right', format: 'number', digits: 2, signed: true },
        { key: 'cumTotal', label: '累计总额（亿元）', align: 'right', format: 'number', digits: 1 },
        { key: 'cumYoy', label: '累计同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
      ],
      rows: records.slice(-36).reverse().map((r) => ({ ...r, total: totalOf(r) })),
    },
    {
      id: 'retail-annual-table',
      title: '社零年度汇总',
      subtitle: `${annual[0]?.year} → ${latestAnnual?.year} · 取各年 12 月累计值（统计局年度口径）`,
      ignoreRange: true,
      columns: [
        { key: 'year', label: '年份' },
        { key: 'totalWanYi', label: '社零总额（万亿元）', align: 'right', format: 'number', digits: 2 },
        { key: 'totalYi', label: '社零总额（亿元）', align: 'right', format: 'number', digits: 0 },
        { key: 'yoy', label: '全年同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
      ],
      rows: [...annual].reverse(),
    },
  ];

  const sourcesStatus = [
    {
      id: retail.id,
      name: retail.name,
      homepage: retail.homepage,
      role: '社会消费品零售总额当月值、累计值与同比（主源）',
      ok: true,
      error: null,
      latencyMs: src.latencyMs ?? null,
      coverage: `${src.data.meta.firstPeriod} → ${latest.label}`,
    },
  ];

  const notes = [
    `覆盖区间：月度 ${src.data.meta.firstPeriod} → ${latest.label}（${records.length} 期）；年度汇总自 ${annual[0]?.year} 年起（仅完整年度）。`,
    '社会消费品零售总额反映全社会实物商品消费与餐饮收入，是观察消费需求和内需的最主要月度指标；统计局通常在次月 15 日前后发布。',
    '统计局自 2012 年起不单独发布 1 月数据：2 月只给 1-2 月合并的累计值，因此图表中 2 月一根柱实际代表 1-2 月合计（已在图例标注），「年度汇总」直接取各年 12 月累计值以避免少算。',
    '「近 12 个月合计」用「本月累计 − 上年同月累计」的滚动口径计算，与逐月相加相比不受 1 月缺失影响。',
    '该指标只统计实物商品与餐饮，不含教育、医疗、旅游等服务消费，因此消费增速偏低时需结合服务消费数据一并判断。',
    '春节等节假日会造成 1-2 月数据剧烈波动，观察趋势建议使用累计同比而非当月同比。',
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
      annualYear: annual[annual.length - 1]?.year ?? null,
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
      annual,
    },
    fingerprints: {
      latestPeriod: `${latest.label}:${latest.total}:${latest.yoy}`,
      previousPeriod: prev ? `${prev.label}:${prev.total}` : null,
      latestAnnual: annual.length ? `${annual[annual.length - 1].year}:${annual[annual.length - 1].totalYi}` : null,
    },
  };
}
