import * as dcd from '../sources/dcd-auto.js';
import { COLORS, fmt, nf, lineChart, barLineChart, diff, yoyChange } from './_helpers.js';

export const id = 'cn-auto';
export const title = '汽车市场（整车销量）';
export const subtitle = '10 年整车销量下钻视图 · 当前数据源为第三方终端销量口径（待切换中汽协数据）';
export const tags = ['汽车', '月度发布', '自动更新'];

export const sources = [
  {
    id: dcd.id,
    name: dcd.name,
    homepage: dcd.homepage,
    fetch: dcd.fetchData,
    required: true,
    primary: true,
    cacheTtlMs: dcd.cacheTtlMs,
  },
];

const fmtMonth = (m) => `${String(m).slice(0, 4)}年${String(m).slice(4, 6)}月`;
const prevMonth = (m) => {
  const y = Number(String(m).slice(0, 4));
  const mo = Number(String(m).slice(4, 6));
  const d = new Date(y, mo - 2, 1);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const sameMonthLastYear = (m) => `${Number(String(m).slice(0, 4)) - 1}${String(m).slice(4, 6)}`;

export async function build(results) {
  const src = results[dcd.id];
  if (!src?.ok) throw new Error(`汽车销量数据源不可用：${src?.error || '未知错误'}`);

  const { records, monthly } = src.data;
  const months = monthly.map((m) => m.month);
  const latestMonth = months[months.length - 1];
  const prevM = prevMonth(latestMonth);
  const yoyM = sameMonthLastYear(latestMonth);
  const latest = monthly[monthly.length - 1];
  const prevRow = monthly.find((m) => m.month === prevM);
  const yoyRow = monthly.find((m) => m.month === yoyM);

  // 品牌 / 车型聚合
  const brandAgg = new Map();
  const modelRows = [];
  for (const r of records) {
    const v = r.monthly[latestMonth];
    if (!v) continue;
    const b = brandAgg.get(r.brandName) || { brand: r.brandName, sales: 0, models: 0, yoyBase: 0 };
    b.sales += v;
    b.models += 1;
    b.yoyBase += r.monthly[yoyM] || 0;
    brandAgg.set(r.brandName, b);
    modelRows.push({
      brand: r.brandName,
      series: r.seriesName,
      sales: v,
      share: latest.total ? (v / latest.total) * 100 : null,
      yoy: r.monthly[yoyM] ? yoyChange(v, r.monthly[yoyM]) : null,
      priceRange: r.priceRange,
      months: r.months,
      total: r.total,
    });
  }
  const brands = [...brandAgg.values()]
    .map((b) => ({
      ...b,
      share: latest.total ? (b.sales / latest.total) * 100 : null,
      yoy: b.yoyBase ? yoyChange(b.sales, b.yoyBase) : null,
    }))
    .sort((a, b) => b.sales - a.sales);
  const models = modelRows.sort((a, b) => b.sales - a.sales);

  const cards = [
    {
      key: 'total',
      label: `整车销量（${fmtMonth(latestMonth)}）`,
      value: `${nf(latest.total, 0)} 辆`,
      delta: yoyRow ? yoyChange(latest.total, yoyRow.total) : null,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: `${(latest.total / 10000).toFixed(1)} 万辆 · 覆盖 ${latest.models} 个车系`,
      accent: 'blue',
    },
    {
      key: 'mom',
      label: '环比上月',
      value: prevRow ? fmt.pct(yoyChange(latest.total, prevRow.total)) : '—',
      delta: null,
      hint: prevRow ? `上月 ${nf(prevRow.total, 0)} 辆` : '—',
      accent: 'cyan',
    },
    {
      key: 'brand-top',
      label: `品牌第一（${brands[0]?.brand || '—'}）`,
      value: brands[0] ? `${nf(brands[0].sales, 0)} 辆` : '—',
      delta: brands[0]?.yoy ?? null,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: brands[0]?.share ? `份额 ${fmt.pct(brands[0].share, 1)}` : '',
      accent: 'violet',
    },
    {
      key: 'model-top',
      label: `车型第一（${models[0]?.series || '—'}）`,
      value: models[0] ? `${nf(models[0].sales, 0)} 辆` : '—',
      delta: models[0]?.yoy ?? null,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: models[0] ? `${models[0].brand} · ${models[0].priceRange || '—'}` : '',
      accent: 'amber',
    },
    {
      key: 'brands',
      label: '在榜品牌数',
      value: `${brands.length} 个`,
      delta: null,
      hint: `车系数 ${records.length}，本月有销量 ${models.length}`,
      accent: 'green',
    },
    {
      key: 'coverage',
      label: '数据覆盖',
      value: `${monthly.length} 个月`,
      delta: null,
      hint: `${fmtMonth(months[0])} → ${fmtMonth(latestMonth)}（第三方接口可回溯范围）`,
      accent: 'slate',
    },
  ];

  const charts = [
    barLineChart({
      id: 'auto-monthly',
      title: '整车月度销量与同比',
      subtitle: '柱：月度销量（万辆，左轴）· 线：同比（%，右轴）· 第三方终端销量口径',
      x: monthly.map((m) => fmtMonth(m.month)),
      bars: { name: '月销量', values: monthly.map((m) => Number((m.total / 10000).toFixed(2))), color: COLORS.blue },
      line: {
        name: '同比',
        values: monthly.map((m) => {
          const y = monthly.find((x) => x.month === sameMonthLastYear(m.month));
          return y ? yoyChange(m.total, y.total) : null;
        }),
        color: COLORS.rose,
      },
      leftUnit: '万辆',
      rightUnit: '%',
      digits: 2,
      ignoreRange: true,
    }),
    lineChart({
      id: 'auto-trend',
      title: '月度销量规模走势',
      subtitle: '单位：万辆；年末冲量与春节月波动清晰可见',
      x: monthly.map((m) => fmtMonth(m.month)),
      series: [
        { name: '月销量（万辆）', values: monthly.map((m) => Number((m.total / 10000).toFixed(2))), color: COLORS.cyan, width: 2.4 },
      ],
      unit: '万辆',
      digits: 2,
      ignoreRange: true,
    }),
  ];

  const tables = [
    {
      id: 'auto-brand-table',
      title: '品牌销量榜',
      subtitle: `${fmtMonth(latestMonth)} · 按终端销量排序，含份额与同比`,
      ignoreRange: true,
      columns: [
        { key: 'brand', label: '品牌' },
        { key: 'sales', label: '销量（辆）', align: 'right', format: 'number', digits: 0 },
        { key: 'share', label: '份额（%）', align: 'right', format: 'number', digits: 2 },
        { key: 'yoy', label: '同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'models', label: '在榜车系', align: 'right', format: 'number', digits: 0 },
      ],
      rows: brands.map((b) => ({ ...b })),
    },
    {
      id: 'auto-model-table',
      title: '车型销量榜（车系级）',
      subtitle: `${fmtMonth(latestMonth)} · 品牌 → 车系 → 价格区间；完整明细可导出 CSV`,
      ignoreRange: true,
      columns: [
        { key: 'brand', label: '品牌' },
        { key: 'series', label: '车系 / 车型' },
        { key: 'sales', label: '销量（辆）', align: 'right', format: 'number', digits: 0 },
        { key: 'share', label: '份额（%）', align: 'right', format: 'number', digits: 2 },
        { key: 'yoy', label: '同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'priceRange', label: '价格区间' },
      ],
      rows: models.slice(0, 60),
    },
    {
      id: 'auto-monthly-table',
      title: '月度总量',
      subtitle: `覆盖 ${fmtMonth(months[0])} → ${fmtMonth(latestMonth)}，共 ${monthly.length} 个月`,
      ignoreRange: true,
      columns: [
        { key: 'label', label: '月份' },
        { key: 'total', label: '销量（辆）', align: 'right', format: 'number', digits: 0 },
        { key: 'wan', label: '销量（万辆）', align: 'right', format: 'number', digits: 2 },
        { key: 'yoy', label: '同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'models', label: '在榜车系', align: 'right', format: 'number', digits: 0 },
      ],
      rows: [...monthly]
        .reverse()
        .map((m) => {
          const y = monthly.find((x) => x.month === sameMonthLastYear(m.month));
          return {
            label: fmtMonth(m.month),
            total: m.total,
            wan: Number((m.total / 10000).toFixed(2)),
            yoy: y ? yoyChange(m.total, y.total) : null,
            models: m.models,
          };
        }),
    },
  ];

  const sourcesStatus = [
    {
      id: dcd.id,
      name: dcd.name,
      homepage: dcd.homepage,
      role: '月度车型/品牌销量榜（爬取，缓存 24 小时）',
      ok: true,
      error: null,
      latencyMs: src.latencyMs ?? null,
      coverage: `${fmtMonth(months[0])} → ${fmtMonth(latestMonth)}`,
    },
  ];

  const notes = [
    `覆盖区间：${fmtMonth(months[0])} → ${fmtMonth(latestMonth)}（${monthly.length} 个月、${records.length} 个车系）。`,
    '当前为 **B 方案（第三方终端销量口径）**：数据来自公开销量榜接口，口径是终端销量，不是中汽协的批发/出厂口径，两者存在差异（通常终端销量略高且节奏更平滑）。',
    '页面已按「品牌 → 车系（车型）→ 价格区间」组织，可直接下钻查看；完整车系 × 月份明细可通过「导出 CSV」拿到，便于在 Excel 做透视。',
    '**与需求的差距（待切换到中汽协数据后补齐）**：① 时间只回溯到 2023-08，第三方接口不提供更长历史；② 没有产量（产销指标只覆盖销量）；③ 没有出口 / 内销拆分；④ 只覆盖乘用车，不含商用车；⑤ 没有车型平台（架构）维度。',
    '切换到 A 方案（中汽协数据）后，这些维度会按同一套模块结构补齐，页面无需重做：只要替换数据源并保持字段命名一致即可。',
    '数据每 24 小时刷新一次（逐月分页抓取，约 90 秒完成）。',
  ];

  return {
    id,
    title,
    subtitle,
    tags,
    status: 'ok',
    asOf: { periodLabel: fmtMonth(latestMonth), coverageStart: fmtMonth(months[0]) },
    sourceUpdatedAt: latestMonth,
    rangePresets: [{ value: 'all', label: '全部（37 个月）' }],
    cards,
    charts,
    tables,
    sourcesStatus,
    notes,
    exportKeys: ['models', 'monthly'],
    dataset: {
      models: records.flatMap((r) =>
        Object.entries(r.monthly).map(([month, sales]) => ({
          month,
          brand: r.brandName,
          subBrand: r.subBrandName,
          series: r.seriesName,
          seriesId: r.seriesId,
          sales,
          priceRange: r.priceRange,
        })),
      ),
      monthly: monthly.map((m) => ({ month: m.month, total: m.total, models: m.models })),
    },
    fingerprints: {
      latestMonth: `${latestMonth}:${latest.total}:${latest.models}`,
      previousMonth: prevRow ? `${prevRow.month}:${prevRow.total}` : null,
    },
  };
}
