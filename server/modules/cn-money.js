import * as money from '../sources/eastmoney-money.js';
import * as pbc from '../sources/pbc-aggregate.js';
import { COLORS, fmt, nf, lineChart, barLineChart, diff } from './_helpers.js';

export const id = 'cn-money';
export const title = '货币供应量与社会融资规模';
export const subtitle = 'M0 / M1 / M2 与社会融资规模存量 · 人民银行月度发布';
export const tags = ['货币', '信用', '月度发布', '自动更新'];

export const sources = [
  { id: money.id, name: money.name, homepage: money.homepage, fetch: money.fetchData, required: true, primary: true },
  {
    id: pbc.id,
    name: pbc.name,
    homepage: pbc.homepage,
    fetch: pbc.fetchData,
    required: false,
    primary: false,
    cacheTtlMs: pbc.cacheTtlMs,
  },
];

export async function build(results) {
  const mny = results[money.id];
  const pb = results[pbc.id];
  if (!mny?.ok) throw new Error(`货币供应量数据源不可用：${mny?.error || '未知错误'}`);

  const rows = mny.data.records; // 亿元 + 同比
  const latest = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  const pbcRows = pb?.ok ? pb.data.records : [];
  const pbcLatest = pbcRows[pbcRows.length - 1] || null;
  const pbcPrev = pbcRows[pbcRows.length - 2] || null;

  // M1 与 M2 同比剪刀差：反映资金活化程度
  const scissors = latest.m1Yoy !== null && latest.m2Yoy !== null ? Number((latest.m1Yoy - latest.m2Yoy).toFixed(1)) : null;
  const prevScissors = prev?.m1Yoy !== null && prev?.m2Yoy !== null ? Number((prev.m1Yoy - prev.m2Yoy).toFixed(1)) : null;

  const cards = [
    {
      key: 'm2',
      label: `M2 余额（${latest.label}）`,
      value: latest.m2 !== null ? `${nf(latest.m2 / 10000, 2)} 万亿元` : '—',
      delta: latest.m2Yoy,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: `上月同比 ${fmt.pct(prev?.m2Yoy)}`,
      accent: 'blue',
    },
    {
      key: 'm1',
      label: `M1 余额（${latest.label}）`,
      value: latest.m1 !== null ? `${nf(latest.m1 / 10000, 2)} 万亿元` : '—',
      delta: latest.m1Yoy,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: `上月同比 ${fmt.pct(prev?.m1Yoy)}`,
      accent: 'violet',
    },
    {
      key: 'm0',
      label: `M0 余额（${latest.label}）`,
      value: latest.m0 !== null ? `${nf(latest.m0 / 10000, 2)} 万亿元` : '—',
      delta: latest.m0Yoy,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: '流通中现金，与消费活跃度相关',
      accent: 'green',
    },
    {
      key: 'scissors',
      label: 'M1 − M2 剪刀差',
      value: scissors === null ? '—' : `${nf(scissors, 1)} 个百分点`,
      delta: scissors !== null && prevScissors !== null ? Number((scissors - prevScissors).toFixed(1)) : null,
      deltaLabel: '较上月',
      deltaUnit: '个百分点',
      hint: '由负转正或收窄通常意味着资金活化、经济动能改善',
      accent: 'amber',
    },
    {
      key: 'tsf',
      label: `社融存量（${pbcLatest?.label || '—'}）`,
      value: pbcLatest?.tsfWanYi !== null && pbcLatest?.tsfWanYi !== undefined ? `${nf(pbcLatest.tsfWanYi, 1)} 万亿元` : '—',
      delta: pbcLatest?.tsfYoy ?? null,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: pbcPrev ? `上月同比 ${fmt.pct(pbcPrev.tsfYoy)}` : '人民银行月度报告',
      accent: 'cyan',
    },
    {
      key: 'm2-mom',
      label: 'M2 环比',
      value: fmt.pct(latest.m2Mom),
      delta: diff(latest.m2Mom, prev?.m2Mom),
      deltaLabel: '较上月',
      deltaUnit: '个百分点',
      hint: '余额环比变化（未季调）',
      accent: 'slate',
    },
  ];

  const charts = [
    lineChart({
      id: 'money-yoy',
      title: 'M0 / M1 / M2 同比增速',
      subtitle: '余额同比（%）；M1 与 M2 的背离反映资金活化程度',
      x: rows.map((r) => r.label),
      series: [
        { name: 'M2 同比', values: rows.map((r) => r.m2Yoy), color: COLORS.blue, width: 2.6 },
        { name: 'M1 同比', values: rows.map((r) => r.m1Yoy), color: COLORS.violet, width: 2.2 },
        { name: 'M0 同比', values: rows.map((r) => r.m0Yoy), color: COLORS.green, width: 1.8 },
      ],
      unit: '%',
      guides: [{ value: 0, label: '0%', color: COLORS.slate }],
    }),
    barLineChart({
      id: 'money-balance',
      title: 'M2 余额与同比',
      subtitle: '柱：M2 余额（万亿元，左轴）· 线：同比（%，右轴）',
      x: rows.map((r) => r.label),
      bars: { name: 'M2 余额', values: rows.map((r) => (r.m2 === null ? null : Number((r.m2 / 10000).toFixed(1)))), color: COLORS.cyan },
      line: { name: 'M2 同比', values: rows.map((r) => r.m2Yoy), color: COLORS.rose },
      leftUnit: '万亿元',
      rightUnit: '%',
      digits: 1,
      windowable: true,
      defaultWindow: 60,
    }),
  ];

  if (pbcRows.length > 0) {
    charts.push(
      lineChart({
        id: 'tsf-trend',
        title: '社会融资规模存量与同比',
        subtitle: '存量（万亿元）与同比（%）；社融反映实体经济获得的全部资金',
        x: pbcRows.map((r) => r.label),
        series: [
          { name: '社融存量（万亿元）', values: pbcRows.map((r) => r.tsfWanYi), color: COLORS.blue, width: 2.4 },
          { name: '同比（%）', values: pbcRows.map((r) => r.tsfYoy), color: COLORS.rose, width: 2, dash: '5 4' },
        ],
        unit: '',
        digits: 1,
      }),
    );
  }

  const tables = [
    {
      id: 'money-table',
      title: '货币供应量月度明细',
      subtitle: `最近 48 个月 · ${mny.data.meta.firstPeriod} → ${latest.label}（余额单位：万亿元）`,
      columns: [
        { key: 'label', label: '月份' },
        { key: 'm2WanYi', label: 'M2 余额（万亿）', align: 'right', format: 'number', digits: 2 },
        { key: 'm2Yoy', label: 'M2 同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'm1WanYi', label: 'M1 余额（万亿）', align: 'right', format: 'number', digits: 2 },
        { key: 'm1Yoy', label: 'M1 同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'm0WanYi', label: 'M0 余额（万亿）', align: 'right', format: 'number', digits: 2 },
        { key: 'm0Yoy', label: 'M0 同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
      ],
      rows: rows
        .slice(-48)
        .reverse()
        .map((r) => ({
          label: r.label,
          m2WanYi: r.m2 === null ? null : Number((r.m2 / 10000).toFixed(2)),
          m2Yoy: r.m2Yoy,
          m1WanYi: r.m1 === null ? null : Number((r.m1 / 10000).toFixed(2)),
          m1Yoy: r.m1Yoy,
          m0WanYi: r.m0 === null ? null : Number((r.m0 / 10000).toFixed(2)),
          m0Yoy: r.m0Yoy,
        })),
    },
  ];

  if (pbcRows.length > 0) {
    tables.push({
      id: 'tsf-table',
      title: '社会融资规模月度明细',
      subtitle: `最近 36 期 · ${pb.data.meta.firstPeriod} → ${pbcLatest.label}（人民银行口径）`,
      columns: [
        { key: 'label', label: '期间' },
        { key: 'tsfWanYi', label: '社融存量（万亿元）', align: 'right', format: 'number', digits: 2 },
        { key: 'tsfYoy', label: '存量同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'm2WanYi', label: 'M2（万亿元）', align: 'right', format: 'number', digits: 2 },
        { key: 'm2Yoy', label: 'M2 同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
      ],
      rows: pbcRows.slice(-36).reverse().map((r) => ({ ...r })),
    });
  }

  const sourceMeta = (r) => ({ ok: Boolean(r?.ok), error: r?.error || null, latencyMs: r?.latencyMs ?? null });
  const sourcesStatus = [
    {
      id: money.id,
      name: money.name,
      homepage: money.homepage,
      role: 'M0 / M1 / M2 余额与同比（主源）',
      ...sourceMeta(mny),
      coverage: `${mny.data.meta.firstPeriod} → ${latest.label}`,
    },
    {
      id: pbc.id,
      name: pbc.name,
      homepage: pbc.homepage,
      role: '社会融资规模存量与同比（爬取人行月度报告，缓存 24 小时）',
      ...sourceMeta(pb),
      coverage: pb?.ok ? `${pb.data.meta.firstPeriod} → ${pbcLatest.label}` : null,
      optional: true,
    },
  ];

  const notes = [
    `覆盖区间：货币供应量 ${mny.data.meta.firstPeriod} → ${latest.label}（${rows.length} 个月）；社会融资规模 ${pb?.ok ? `${pb.data.meta.firstPeriod} → ${pbcLatest.label}（${pbcRows.length} 期）` : '暂不可用'}。`,
    'M0=流通中现金，M1=M0+单位活期存款，M2=M1+单位定期存款+居民储蓄存款+其他存款。M1 更反映企业活期资金与交易活跃度，M2 反映广义流动性。',
    '「M1 − M2 剪刀差」为两者同比增速之差：剪刀差收窄或转正，通常对应资金活化、企业投资与消费意愿回升；持续为负则说明资金沉淀在定期存款中。',
    '社会融资规模存量＝实体经济从金融体系获得的全部资金余额（含人民币贷款、外币贷款、委托/信托贷款、未贴现票据、企业债券、股票融资、政府债券等），比 M2 更贴近实体融资需求。',
    '货币供应量数据来自东方财富转载的人民银行数据，社融直接解析人民银行月度《金融统计数据报告》原文，两套口径在月末时点与修订上可能略有差异。',
    '人民银行通常在次月 10-15 日发布上月金融统计数据。',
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
      coverageStart: mny.data.meta.firstPeriod,
      tsfPeriod: pbcLatest?.label || null,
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
    exportKeys: ['monthly', 'tsf'],
    dataset: {
      monthly: rows.map((r) => ({ ...r })),
      tsf: pbcRows.map((r) => ({ ...r })),
    },
    fingerprints: {
      latestPeriod: `${latest.label}:${latest.m2}:${latest.m2Yoy}:${latest.m1Yoy}`,
      previousPeriod: prev ? `${prev.label}:${prev.m2}` : null,
      latestTsf: pbcLatest ? `${pbcLatest.label}:${pbcLatest.tsfWanYi}:${pbcLatest.tsfYoy}` : null,
    },
  };
}
