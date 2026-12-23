import * as valueAdded from '../sources/eastmoney-industry.js';
import * as profit from '../sources/nbs-profit.js';
import { COLORS, fmt, nf, lineChart, barLineChart, movingAverage, diff } from './_helpers.js';

export const id = 'cn-industry';
export const title = '工业增加值与工业企业利润';
export const subtitle = '规模以上工业月度增速与利润 · 含门类、所有制与主要行业结构';
export const tags = ['工业', '月度发布', '自动更新'];

export const sources = [
  { id: valueAdded.id, name: valueAdded.name, homepage: valueAdded.homepage, fetch: valueAdded.fetchData, required: true, primary: true },
  {
    id: profit.id,
    name: profit.name,
    homepage: profit.homepage,
    fetch: profit.fetchData,
    required: false,
    primary: false,
    cacheTtlMs: profit.cacheTtlMs,
  },
];

const SECTOR_LABEL = { mining: '采矿业', manufacturing: '制造业', utilities: '电力、热力、燃气及水生产和供应业' };
const OWNER_LABEL = { state: '国有控股', share: '股份制', foreign: '外商及港澳台投资', private: '私营' };

export async function build(results) {
  const va = results[valueAdded.id];
  const pf = results[profit.id];
  if (!va?.ok) throw new Error(`工业增加值数据源不可用：${va?.error || '未知错误'}`);

  const vaRows = va.data.records;
  const vaLatest = vaRows[vaRows.length - 1];
  const vaPrev = vaRows[vaRows.length - 2];
  const pfRows = pf?.ok ? pf.data.records : [];
  const pfLatest = pfRows[pfRows.length - 1] || null;
  const pfPrev = pfRows[pfRows.length - 2] || null;

  const cards = [
    {
      key: 'va-yoy',
      label: `工业增加值当月同比（${vaLatest.label}）`,
      value: fmt.pct(vaLatest.yoy),
      delta: diff(vaLatest.yoy, vaPrev?.yoy),
      deltaLabel: '较上月',
      deltaUnit: '个百分点',
      hint: '规模以上工业，按不变价计算',
      accent: 'blue',
    },
    {
      key: 'va-cum',
      label: `工业增加值累计同比（1-${vaLatest.month} 月）`,
      value: fmt.pct(vaLatest.cumYoy),
      delta: diff(vaLatest.cumYoy, vaPrev?.cumYoy),
      deltaLabel: '较上月',
      deltaUnit: '个百分点',
      hint: '统计局只发布增速，不发布绝对值',
      accent: 'cyan',
    },
    {
      key: 'profit-cum',
      label: `工业企业利润累计（${pfLatest?.label || '—'}）`,
      value: pfLatest ? fmt.yi(pfLatest.profitCum, 0) : '—',
      delta: pfLatest?.profitCumYoy ?? null,
      deltaLabel: '累计同比',
      deltaUnit: '%',
      hint: '规模以上工业企业，利润总额',
      accent: 'violet',
    },
    {
      key: 'profit-month',
      label: '当月利润（累计值差分推算）',
      value: pfLatest ? fmt.yi(pfLatest.profitMonthly, 0) : '—',
      delta: pfPrev?.profitMonthly && pfLatest?.profitMonthly
        ? Number((((pfLatest.profitMonthly - pfPrev.profitMonthly) / pfPrev.profitMonthly) * 100).toFixed(1))
        : null,
      deltaLabel: '较上期',
      deltaUnit: '%',
      hint: pfLatest ? `上期 ${fmt.yi(pfPrev?.profitMonthly, 0)}` : '—',
      accent: 'amber',
    },
    {
      key: 'manufacturing',
      label: '制造业利润累计',
      value: pfLatest?.sectors?.manufacturing ? fmt.yi(pfLatest.sectors.manufacturing.value, 0) : '—',
      delta: pfLatest?.sectors?.manufacturing?.yoy ?? null,
      deltaLabel: '累计同比',
      deltaUnit: '%',
      hint: pfLatest?.sectors?.mining
        ? `采矿业 ${fmt.pct(pfLatest.sectors.mining.yoy)} · 电力热力燃气水 ${fmt.pct(pfLatest.sectors.utilities?.yoy)}`
        : '',
      accent: 'green',
    },
    {
      key: 'margin',
      label: '营业收入利润率',
      value: pfLatest?.revenueMargin !== null && pfLatest?.revenueMargin !== undefined ? fmt.pct(pfLatest.revenueMargin, 2) : '—',
      delta: pfLatest?.marginChangePp ?? null,
      deltaLabel: '同比',
      deltaUnit: '个百分点',
      hint: pfLatest?.revenueCumWanYi ? `营业收入 ${nf(pfLatest.revenueCumWanYi, 2)} 万亿元` : '',
      accent: 'slate',
    },
  ];

  const charts = [
    lineChart({
      id: 'va-trend',
      title: '工业增加值增速',
      subtitle: '规模以上工业增加值同比（%）；当月同比与累计同比',
      x: vaRows.map((r) => r.label),
      series: [
        { name: '当月同比', values: vaRows.map((r) => r.yoy), color: COLORS.blue, width: 2 },
        { name: '累计同比', values: vaRows.map((r) => r.cumYoy), color: COLORS.amber, width: 2.4 },
      ],
      unit: '%',
      guides: [{ value: 0, label: '0%', color: COLORS.slate }],
      markers: [{ x: '2020年02月', label: '疫情', color: COLORS.slate, dash: true }],
    }),
  ];

  if (pfRows.length > 0) {
    charts.push(
      barLineChart({
        id: 'profit-trend',
        title: '工业企业利润与累计同比',
        subtitle: '当月利润（亿元）与累计同比（%）；当月值由累计值差分推算',
        x: pfRows.map((r) => r.label),
        bars: { name: '当月利润', values: pfRows.map((r) => r.profitMonthly), color: COLORS.violet },
        line: { name: '累计同比', values: pfRows.map((r) => r.profitCumYoy), color: COLORS.rose },
        leftUnit: '亿元',
        rightUnit: '%',
        digits: 0,
        guides: [{ value: 0, label: '0', color: COLORS.slate, axis: 'right' }],
      }),
      lineChart({
        id: 'profit-sectors',
        title: '三大门类利润累计同比',
        subtitle: '采矿业 / 制造业 / 电力热力燃气及水生产和供应业（%）',
        x: pfRows.map((r) => r.label),
        series: [
          { name: '采矿业', values: pfRows.map((r) => r.sectors?.mining?.yoy ?? null), color: COLORS.amber, width: 2 },
          { name: '制造业', values: pfRows.map((r) => r.sectors?.manufacturing?.yoy ?? null), color: COLORS.blue, width: 2.6 },
          {
            name: '电力热力燃气水',
            values: pfRows.map((r) => r.sectors?.utilities?.yoy ?? null),
            color: COLORS.green,
            width: 2,
          },
        ],
        unit: '%',
        guides: [{ value: 0, label: '0%', color: COLORS.slate }],
      }),
    );
  }

  const tables = [
    {
      id: 'va-table',
      title: '工业增加值月度明细',
      subtitle: `最近 36 个月 · ${va.data.meta.firstPeriod} → ${vaLatest.label}`,
      columns: [
        { key: 'label', label: '月份' },
        { key: 'yoy', label: '当月同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'cumYoy', label: '累计同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
      ],
      rows: vaRows.slice(-36).reverse().map((r) => ({ ...r })),
    },
  ];

  if (pfRows.length > 0) {
    tables.push({
      id: 'profit-table',
      title: '工业企业利润月度明细',
      subtitle: `最近 36 期 · ${pf.data.meta.firstPeriod} → ${pfLatest.label}（公告为累计值）`,
      columns: [
        { key: 'label', label: '期间' },
        { key: 'profitCum', label: '累计利润（亿元）', align: 'right', format: 'number', digits: 0 },
        { key: 'profitCumYoy', label: '累计同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'profitMonthly', label: '当月利润（亿元）', align: 'right', format: 'number', digits: 0, signed: true },
        { key: 'revenueCumWanYi', label: '营业收入（万亿元）', align: 'right', format: 'number', digits: 2 },
        { key: 'revenueCumYoy', label: '营收同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'revenueMargin', label: '利润率（%）', align: 'right', format: 'number', digits: 2 },
      ],
      rows: pfRows.slice(-36).reverse().map((r) => ({ ...r })),
    });

    const industryRows = [];
    for (const r of pfRows.slice(-3)) {
      for (const ind of r.industries || []) {
        industryRows.push({
          period: r.label,
          name: ind.name,
          yoy: ind.yoy,
          note: ind.yoy === null ? ind.note || '—' : '',
        });
      }
    }
    tables.push({
      id: 'profit-industry-table',
      title: '主要行业利润增速',
      subtitle: '最近 3 期公告中披露的主要行业利润同比（%，统计局按可比口径计算）',
      columns: [
        { key: 'period', label: '期间' },
        { key: 'name', label: '行业' },
        { key: 'yoy', label: '利润同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'note', label: '备注' },
      ],
      rows: industryRows.reverse(),
    });
  }

  const sourceMeta = (r) => ({ ok: Boolean(r?.ok), error: r?.error || null, latencyMs: r?.latencyMs ?? null });
  const sourcesStatus = [
    {
      id: valueAdded.id,
      name: valueAdded.name,
      homepage: valueAdded.homepage,
      role: '规模以上工业增加值当月/累计同比（主源）',
      ...sourceMeta(va),
      coverage: `${va.data.meta.firstPeriod} → ${vaLatest.label}`,
    },
    {
      id: profit.id,
      name: profit.name,
      homepage: profit.homepage,
      role: '工业企业利润月度公告（爬取解析，缓存 24 小时）',
      ...sourceMeta(pf),
      coverage: pf?.ok ? `${pf.data.meta.firstPeriod} → ${pfLatest.label}` : null,
      optional: true,
    },
  ];

  const notes = [
    `覆盖区间：工业增加值 ${va.data.meta.firstPeriod} → ${vaLatest.label}（${vaRows.length} 个月）；工业企业利润 ${pf?.ok ? `${pf.data.meta.firstPeriod} → ${pfLatest.label}（${pfRows.length} 期公告）` : '暂不可用'}。`,
    '工业增加值为「规模以上工业」口径（年主营业务收入 2000 万元及以上），按不变价计算，统计局只发布增速不发布绝对值。该指标与 GDP 增速高度相关，常被视为月度经济景气的核心指标。',
    '工业企业利润来自国家统计局月度公告，公告给出的是年初至当月累计值与累计同比；表中「当月利润」由同年内相邻两期累计值差分推算，仅供参考。',
    '公告同时披露分门类（采矿业 / 制造业 / 电力热力燃气及水生产和供应业）、分所有制（国有控股 / 股份制 / 外商及港澳台投资 / 私营）与主要行业利润增速，已全部结构化保存。',
    '2025 年起统计局利润公告采用「按可比口径计算」，与历史年份的绝对水平不完全可比；主要行业增速为可比口径同比。',
    '国家统计局发布页只保留约 5 年（60 页）的历史公告，因此利润序列起点为 2021 年，更早月份需回溯站点存档。',
  ];

  return {
    id,
    title,
    subtitle,
    tags,
    status: 'ok',
    asOf: {
      periodLabel: `${vaLatest.label}（工业增加值）`,
      periodDate: vaLatest.date,
      coverageStart: va.data.meta.firstPeriod,
      profitPeriod: pfLatest?.label || null,
    },
    sourceUpdatedAt: vaLatest.date,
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
    exportKeys: ['monthly', 'profit', 'industries'],
    dataset: {
      monthly: vaRows.map((r) => ({ ...r })),
      profit: pfRows.map((r) => ({
        year: r.year,
        month: r.month,
        label: r.label,
        profitCum: r.profitCum,
        profitCumYoy: r.profitCumYoy,
        profitMonthly: r.profitMonthly,
        revenueCumWanYi: r.revenueCumWanYi,
        revenueCumYoy: r.revenueCumYoy,
        revenueMargin: r.revenueMargin,
        marginChangePp: r.marginChangePp,
        miningCum: r.sectors?.mining?.value ?? null,
        miningYoy: r.sectors?.mining?.yoy ?? null,
        manufacturingCum: r.sectors?.manufacturing?.value ?? null,
        manufacturingYoy: r.sectors?.manufacturing?.yoy ?? null,
        utilitiesCum: r.sectors?.utilities?.value ?? null,
        utilitiesYoy: r.sectors?.utilities?.yoy ?? null,
      })),
      industries: pfRows.flatMap((r) =>
        (r.industries || []).map((i) => ({ period: r.label, industry: i.name, yoy: i.yoy, note: i.note || null })),
      ),
    },
    fingerprints: {
      latestValueAdded: `${vaLatest.label}:${vaLatest.yoy}:${vaLatest.cumYoy}`,
      latestProfit: pfLatest ? `${pfLatest.label}:${pfLatest.profitCum}:${pfLatest.profitCumYoy}` : null,
      previousProfit: pfPrev ? `${pfPrev.label}:${pfPrev.profitCum}` : null,
    },
  };
}
