import * as pmiSource from '../sources/eastmoney-pmi.js';
import { COLORS, fmt, nf, lineChart, barLineChart, streak, movingAverage, diff } from './_helpers.js';

export const id = 'cn-pmi';
export const title = '采购经理指数（PMI）';
export const subtitle = '制造业与非制造业景气度 · 50 为荣枯线 · 发布后自动更新';
export const tags = ['景气度', '月度发布', '自动更新'];

export const sources = [
  { id: pmiSource.id, name: pmiSource.name, homepage: pmiSource.homepage, fetch: pmiSource.fetchData, required: true, primary: true },
];

export async function build(results) {
  const src = results[pmiSource.id];
  if (!src?.ok) throw new Error(`PMI 数据源不可用：${src?.error || '未知错误'}`);

  const records = src.data.records;
  const latest = records[records.length - 1];
  const prev = records[records.length - 2];
  const ma12 = movingAverage(records, 'manufacturing', 12);
  const ma12Latest = ma12[ma12.length - 1];
  const streakInfo = streak(records, 'manufacturing', 50);
  const gap =
    latest.manufacturing !== null && latest.nonManufacturing !== null
      ? Number((latest.nonManufacturing - latest.manufacturing).toFixed(1))
      : null;

  const cards = [
    {
      key: 'mfg',
      label: `制造业 PMI（${latest.label}）`,
      value: fmt.index(latest.manufacturing),
      delta: latest.manufacturingMoM,
      deltaLabel: '较上月',
      deltaUnit: '个百分点',
      hint: `${latest.manufacturing >= 50 ? '位于荣枯线上方（扩张）' : '位于荣枯线下方（收缩）'} · 同比 ${fmt.pct(latest.manufacturingYoy)}`,
      accent: 'blue',
    },
    {
      key: 'non-mfg',
      label: `非制造业 PMI（${latest.label}）`,
      value: fmt.index(latest.nonManufacturing),
      delta: latest.nonManufacturingMoM,
      deltaLabel: '较上月',
      deltaUnit: '个百分点',
      hint: `${latest.nonManufacturing >= 50 ? '位于荣枯线上方（扩张）' : '位于荣枯线下方（收缩）'} · 同比 ${fmt.pct(latest.nonManufacturingYoy)}`,
      accent: 'violet',
    },
    {
      key: 'streak',
      label: '制造业荣枯线连续期数',
      value: `${streakInfo.months} 个月`,
      delta: null,
      hint: streakInfo.direction === 'above' ? '连续位于 50 上方（扩张区间）' : '连续位于 50 下方（收缩区间）',
      accent: streakInfo.direction === 'above' ? 'green' : 'rose',
    },
    {
      key: 'ma12',
      label: '制造业 PMI 12 个月均值',
      value: fmt.index(ma12Latest, 2),
      delta: null,
      hint: '平滑短期波动后的景气中枢',
      accent: 'amber',
    },
    {
      key: 'gap',
      label: '非制造业 − 制造业',
      value: gap === null ? '—' : `${nf(gap, 1)} 个百分点`,
      delta: null,
      hint: '反映服务业与制造业景气度差异',
      accent: 'cyan',
    },
    {
      key: 'prev-change',
      label: '上月制造业变化',
      value: prev?.manufacturingMoM === null || prev?.manufacturingMoM === undefined ? '—' : `${nf(prev.manufacturingMoM, 1)} 个百分点`,
      delta: null,
      hint: `${prev?.label || '—'} 制造业 PMI ${fmt.index(prev?.manufacturing)}`,
      accent: 'slate',
    },
  ];

  const x = records.map((r) => r.label);
  const charts = [
    lineChart({
      id: 'pmi-levels',
      title: '制造业与非制造业 PMI',
      subtitle: '扩散指数；高于 50 表示环比扩张，低于 50 表示环比收缩',
      x,
      series: [
        { name: '制造业 PMI', values: records.map((r) => r.manufacturing), color: COLORS.blue, width: 2.4 },
        { name: '非制造业 PMI', values: records.map((r) => r.nonManufacturing), color: COLORS.black, width: 2.4 },
      ],
      unit: '',
      digits: 1,
      guides: [{ value: 50, label: '荣枯线 50', color: COLORS.rose }],
    }),
    lineChart({
      id: 'pmi-ma',
      title: '制造业 PMI 与 12 个月均值',
      subtitle: '用于观察景气度的中期趋势',
      x,
      series: [
        { name: '制造业 PMI', values: records.map((r) => r.manufacturing), color: COLORS.blue, width: 1.6 },
        { name: '12 个月均值', values: ma12, color: COLORS.amber, width: 2.6 },
      ],
      unit: '',
      digits: 1,
      guides: [{ value: 50, label: '荣枯线 50', color: COLORS.rose }],
    }),
    barLineChart({
      id: 'pmi-mom',
      title: '制造业 PMI 月度变化',
      subtitle: '柱：较上月的变动（百分点）· 线：制造业 PMI 水平',
      x,
      bars: { name: '较上月变化', values: records.map((r) => r.manufacturingMoM), color: COLORS.teal },
      line: { name: '制造业 PMI', values: records.map((r) => r.manufacturing), color: COLORS.blue },
      leftUnit: '个百分点',
      rightUnit: '',
      digits: 1,
      guides: [{ value: 0, label: '0', color: COLORS.slate, axis: 'left' }],
    }),
  ];

  const recent = records.slice(-36).reverse();
  const tables = [
    {
      id: 'pmi-monthly-table',
      title: 'PMI 月度明细',
      subtitle: '最近 36 个月 · 制造业与非制造业指数及环比变化',
      columns: [
        { key: 'label', label: '月份' },
        { key: 'manufacturing', label: '制造业 PMI', align: 'right', format: 'number', digits: 1 },
        { key: 'manufacturingMoM', label: '较上月（pp）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'nonManufacturing', label: '非制造业 PMI', align: 'right', format: 'number', digits: 1 },
        { key: 'nonManufacturingMoM', label: '较上月（pp）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'manufacturingMa12', label: '制造业 12 月均值', align: 'right', format: 'number', digits: 2 },
      ],
      rows: records
        .slice(-36)
        .reverse()
        .map((r, i, arr) => {
          const idx = records.length - 1 - i;
          return { ...r, manufacturingMa12: ma12[idx] };
        }),
    },
  ];

  const sourcesStatus = [
    {
      id: pmiSource.id,
      name: pmiSource.name,
      homepage: pmiSource.homepage,
      role: '月度制造业与非制造业 PMI（主源）',
      ok: true,
      error: null,
      latencyMs: src.latencyMs ?? null,
      coverage: `${src.data.meta.firstPeriod} → ${src.data.meta.lastPeriod}`,
    },
  ];

  const notes = [
    `覆盖区间：月度 ${src.data.meta.firstPeriod} → ${latest.label}（${records.length} 期）。`,
    '制造业 PMI 由生产、新订单、原材料库存、从业人员、供应商配送时间五个分项加权而成；50 为荣枯线，高于 50 表示环比扩张。',
    '非制造业 PMI 覆盖服务业与建筑业，与制造业 PMI 同期发布。',
    '官方 PMI 自 2005 年起发布；本平台可获取的连续月度序列自 2008 年 1 月起。',
    '环比变化（百分点）由相邻月份指数相减得到；资料中的「同比」列为与上年同月的相对变化率，仅作参考。',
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
    exportKeys: ['monthly'],
    dataset: { monthly: records.map((r) => ({ ...r })) },
    fingerprints: {
      latestPeriod: `${latest.label}:${latest.manufacturing}:${latest.nonManufacturing}`,
      previousPeriod: prev ? `${prev.label}:${prev.manufacturing}` : null,
    },
  };
}
