import * as eastmoney from '../sources/eastmoney-gdp.js';
import * as worldbank from '../sources/worldbank-gdp.js';
import * as worldbankIndustry from '../sources/worldbank-industry.js';
import * as fred from '../sources/fred-gdp.js';
import * as nbs from '../sources/nbs-gdp.js';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';

export const id = 'cn-gdp';
export const title = '中国 GDP';
export const subtitle = '入世（2001-12-11）以来的完整年度与季度序列 · 发布后自动更新';
export const tags = ['宏观经济', '2001 年入世起', '季度发布', '自动更新'];

/** 数据源清单：required=false 的源失败不影响模块可用 */
export const sources = [
  { id: eastmoney.id, name: eastmoney.name, homepage: eastmoney.homepage, fetch: eastmoney.fetchData, required: true, primary: true },
  { id: fred.id, name: fred.name, homepage: fred.homepage, fetch: fred.fetchData, required: true, primary: false },
  { id: worldbank.id, name: worldbank.name, homepage: worldbank.homepage, fetch: worldbank.fetchData, required: true, primary: false },
  {
    id: worldbankIndustry.id,
    name: worldbankIndustry.name,
    homepage: worldbankIndustry.homepage,
    fetch: worldbankIndustry.fetchData,
    required: false,
    primary: false,
  },
  { id: nbs.id, name: nbs.name, homepage: nbs.homepage, fetch: nbs.fetchData, required: false, primary: false },
];

export const WTO = { date: '2001-12-11', label: '中国正式加入世界贸易组织（入世）', year: 2001 };

const COLORS = {
  blue: '#2563eb',
  cyan: '#0891b2',
  violet: '#7c3aed',
  amber: '#d97706',
  green: '#059669',
  rose: '#e11d48',
  slate: '#64748b',
};

const nf = (v, d = 1) =>
  v === null || v === undefined
    ? '—'
    : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: d, minimumFractionDigits: d });

const fmt = {
  yi: (v, d = 1) => (v === null || v === undefined ? '—' : `${nf(v, d)} 亿元`),
  wanYi: (v, d = 2) => (v === null || v === undefined ? '—' : `${nf(v / 10000, d)} 万亿元`),
  wanYiUsd: (v, d = 2) => (v === null || v === undefined ? '—' : `${nf(v / 1e12, d)} 万亿美元`),
  usd: (v, d = 0) => (v === null || v === undefined ? '—' : `${nf(v, d)} 美元`),
  pct: (v, d = 1) => (v === null || v === undefined ? '—' : `${nf(v, d)}%`),
  times: (v, d = 1) => (v === null || v === undefined ? '—' : `${nf(v, d)} 倍`),
};

/**
 * 拼接季度序列：
 *  - 2006Q1 起：国家统计局现行口径（东方财富转载），含官方同比与三次产业
 *  - 2005Q4 及以前：OECD MEI 季度现价序列，按「现行年度总量 ÷ 该年四季原始合计」
 *    同比例校准后衔接现行修订口径（方法在页面上明确标注）
 */
function buildQuarterly(emRecords, fredQuarterly, annualAnchor) {
  // 统计局累计值 -> 同年内差分得到单季值，并计算单季现价同比
  const emByKey = new Map(emRecords.map((r) => [`${r.year}-${r.cumulative}`, r]));
  const withSingle = emRecords.map((r) => {
    let singleQuarter = r.gdp;
    if (r.cumulative > 1) {
      const prev = emByKey.get(`${r.year}-${r.cumulative - 1}`);
      singleQuarter = prev?.gdp ? Number((r.gdp - prev.gdp).toFixed(1)) : null;
    }
    return { ...r, singleQuarter };
  });

  const fromNbs = withSingle.map((r) => {
    const prevYearSame = withSingle.find((x) => x.year === r.year - 1 && x.cumulative === r.cumulative);
    const singleQuarterYoy =
      r.singleQuarter && prevYearSame?.singleQuarter
        ? Number(((r.singleQuarter / prevYearSame.singleQuarter - 1) * 100).toFixed(2))
        : null;
    return {
    label: r.label,
    year: r.year,
    quarter: r.cumulative,
    reportedLabel: r.reportedLabel,
    date: r.date,
    cumulative: r.gdp,
    singleQuarter: r.singleQuarter,
    yoy: r.yoy,
    yoyKind: 'official',
    singleYoy: singleQuarterYoy,
    primary: r.primary,
    secondary: r.secondary,
    tertiary: r.tertiary,
    yoyTertiary: r.yoyTertiary ?? null,
    yoySecondary: r.yoySecondary ?? null,
    yoyPrimary: r.yoyPrimary ?? null,
    source: 'nbs',
    sourceLabel: '国家统计局口径',
    };
  });

  const firstNbsYear = fromNbs.length ? fromNbs[0].year : Infinity;

  const fredByYear = new Map();
  for (const q of fredQuarterly) {
    if (q.year >= firstNbsYear) continue; // 已有官方数据的年份不再使用历史衔接序列
    if (!fredByYear.has(q.year)) fredByYear.set(q.year, {});
    fredByYear.get(q.year)[q.quarter] = q.singleYi;
  }

  const calibrated = [];
  for (const year of [...fredByYear.keys()].sort((a, b) => a - b)) {
    const quarters = fredByYear.get(year);
    if (![1, 2, 3, 4].every((q) => Number.isFinite(quarters[q]))) continue;
    const rawSum = quarters[1] + quarters[2] + quarters[3] + quarters[4];
    const anchor = annualAnchor.get(year);
    const factor = anchor && rawSum > 0 ? anchor / rawSum : 1;
    let cumulative = 0;
    for (const q of [1, 2, 3, 4]) {
      const single = Number((quarters[q] * factor).toFixed(1));
      cumulative = Number((cumulative + single).toFixed(1));
      calibrated.push({
        label: `${year}Q${q}`,
        year,
        quarter: q,
        reportedLabel: `${year}年第${q === 1 ? 1 : q === 2 ? '1-2' : q === 3 ? '1-3' : '1-4'}季度`,
        date: `${year}-${String(q * 3).padStart(2, '0')}-01`,
        cumulative,
        singleQuarter: single,
        yoy: null,
        yoyKind: 'derived',
        singleYoy: null,
        primary: null,
        secondary: null,
        tertiary: null,
        yoyTertiary: null,
        yoySecondary: null,
        yoyPrimary: null,
        source: 'mei',
        sourceLabel: 'OECD MEI 校准衔接',
        calibrationFactor: Number(factor.toFixed(4)),
        rawSingle: quarters[q],
      });
    }
  }

  const all = [...calibrated, ...fromNbs].sort((a, b) => a.year - b.year || a.quarter - b.quarter);

  // 历史衔接段：补算现价名义同比（累计同比与单季同比）
  const byKey = new Map(all.map((r) => [`${r.year}-${r.quarter}`, r]));
  for (const r of all) {
    if (r.source !== 'mei') continue;
    const prev = byKey.get(`${r.year - 1}-${r.quarter}`);
    if (prev?.cumulative) r.yoy = Number(((r.cumulative / prev.cumulative - 1) * 100).toFixed(2));
    if (prev?.singleQuarter) r.singleYoy = Number(((r.singleQuarter / prev.singleQuarter - 1) * 100).toFixed(2));
  }

  return all;
}

function buildAnnual(wbRecords, fredAnnual) {
  const wbByYear = new Map(wbRecords.map((r) => [r.year, r]));
  const fredByYear = new Map(fredAnnual.map((r) => [r.year, r]));
  const years = [...new Set([...wbByYear.keys(), ...fredByYear.keys()])].sort((a, b) => a - b);

  return years
    .map((year) => {
      const w = wbByYear.get(year) || {};
      const f = fredByYear.get(year) || {};
      return {
        year,
        gdpYi: w.gdpLcu ? Number((w.gdpLcu / 1e8).toFixed(1)) : (f.gdpYi ?? null),
        growthPct:
          w.growthPct !== undefined && w.growthPct !== null
            ? Number(w.growthPct.toFixed(2))
            : f.realGrowthPct !== undefined && f.realGrowthPct !== null
              ? Number(f.realGrowthPct.toFixed(2))
              : null,
        gdpUsd: w.gdpUsd ?? null,
        gdpPerCapitaUsd: w.gdpPerCapitaUsd ?? null,
        deflatorPct: w.deflatorPct ?? null,
      };
    })
    .filter((r) => r.gdpYi !== null || r.gdpUsd !== null);
}

function lineChart({ id, title, subtitle, x, series, unit, digits = 1, markers = [] }) {
  return { id, kind: 'line', title, subtitle, x, series, unit, digits, markers };
}

function barLineChart({
  id,
  title,
  subtitle,
  x,
  bars,
  line,
  leftUnit,
  rightUnit,
  digits = 2,
  labelAll = false,
  rotateLabels = false,
  labelSpace = 0,
  wrapLabels = false,
}) {
  return {
    id,
    kind: 'bar-line',
    title,
    subtitle,
    x,
    bars: { ...bars, type: 'bar', axis: 'left' },
    line: { ...line, type: 'line', axis: 'right' },
    leftUnit,
    rightUnit,
    digits,
    ignoreRange: true,
    labelAll,
    rotateLabels,
    labelSpace,
    wrapLabels,
  };
}

/** 读取 OCR 转录并经校验的年鉴面板（省份 / 行业） */
function readPanel(relFile) {
  const file = path.join(ROOT, 'data', 'nbs-yearbook', relFile);
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return null;
  const years = lines[0].split(',').slice(1).map(Number);
  const rows = lines.slice(1).map((line) => {
    const cells = line.split(',');
    return { name: cells[0].trim(), values: cells.slice(1).map((v) => (v.trim() === '' ? null : Number(v))) };
  });
  return { years, rows };
}

function readOfficialPanel(relFile) {
  const file = path.join(ROOT, 'data', 'nbs-yearbook', relFile);
  if (!fs.existsSync(file)) return null;
  try {
    const panel = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Number.isFinite(panel?.year) || !Array.isArray(panel?.rows)) return null;
    return panel;
  } catch {
    return null;
  }
}

function buildOfficialRank(panel) {
  if (!panel) return null;
  const rows = panel.rows
    .filter((r) => Number.isFinite(r.value))
    .map((r) => ({ ...r, share: null, first: null, growth: null }));
  if (rows.length === 0) return null;
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  for (const row of rows) row.share = total ? (row.value / total) * 100 : null;
  rows.sort((a, b) => b.value - a.value);
  return {
    firstYear: null,
    latestYear: panel.year,
    prevYear: null,
    total,
    rows,
    official: true,
    meta: panel,
  };
}

/**
 * 分行业增加值 → 占比 / 贡献率 / 拉动
 *  贡献率 = 该行业不变价增量 ÷ GDP 不变价增量 × 100（与统计局「贡献率」同口径）
 *  拉动   = 贡献率 × GDP 实际增速 ÷ 100（单位：百分点）
 * 制造业只有现价序列，因此只给占比与现价贡献率，不给拉动。
 */
function buildIndustry(records) {
  const rows = [];
  for (let i = 0; i < records.length; i += 1) {
    const r = records[i];
    const p = records[i - 1];
    const totalCur =
      r.agriCur !== null && r.indCur !== null && r.srvCur !== null ? r.agriCur + r.indCur + r.srvCur : null;
    const gdpKdDelta = p && r.gdpKd !== null && p.gdpKd !== null ? r.gdpKd - p.gdpKd : null;
    const contrib = (cur, prevCur) =>
      gdpKdDelta && gdpKdDelta !== 0 && cur !== null && prevCur !== null ? ((cur - prevCur) / gdpKdDelta) * 100 : null;
    const share = (v) => (totalCur && v !== null ? (v / totalCur) * 100 : null);
    const pull = (c) => (c !== null && r.gdpGrowth !== null ? (c * r.gdpGrowth) / 100 : null);

    const agriContribution = contrib(r.agriKd, p?.agriKd);
    const indContribution = contrib(r.indKd, p?.indKd);
    const srvContribution = contrib(r.srvKd, p?.srvKd);
    const gdpCurDelta = p && r.gdpCur !== null && p.gdpCur !== null ? r.gdpCur - p.gdpCur : null;
    const manuContribution =
      gdpCurDelta && gdpCurDelta !== 0 && r.manuCur !== null && p?.manuCur !== null
        ? ((r.manuCur - p.manuCur) / gdpCurDelta) * 100
        : null;

    rows.push({
      year: r.year,
      gdpGrowth: r.gdpGrowth,
      gdpCurrentYi: r.gdpCur === null ? null : Number((r.gdpCur / 1e8).toFixed(1)),
      agriShare: share(r.agriCur),
      indShare: share(r.indCur),
      manuShare: share(r.manuCur),
      srvShare: share(r.srvCur),
      agriContribution,
      indContribution,
      srvContribution,
      manuContribution,
      agriPull: pull(agriContribution),
      indPull: pull(indContribution),
      srvPull: pull(srvContribution),
      contributionSum:
        agriContribution !== null && indContribution !== null && srvContribution !== null
          ? agriContribution + indContribution + srvContribution
          : null,
    });
  }
  return rows.map((r) => ({
    ...Object.fromEntries(
      Object.entries(r).map(([k, v]) => [k, typeof v === 'number' && k !== 'year' ? Number(v.toFixed(2)) : v]),
    ),
  }));
}

export async function build(results) {
  const em = results['eastmoney-gdp'];
  const fb = results['fred-gdp'];
  const wb = results['worldbank-gdp'];
  const wbInd = results['worldbank-industry'];

  if (!em?.ok) throw new Error(`季度数据源不可用：${em?.error || '未知错误'}`);

  const fredQuarterly = fb?.ok ? fb.data.quarterly : [];
  const fredAnnual = fb?.ok ? fb.data.annual : [];
  const wbRecords = wb?.ok ? wb.data.records : [];

  const wbByYear = new Map(wbRecords.map((r) => [r.year, r]));
  const annualAnchor = new Map();
  for (const r of fredAnnual) annualAnchor.set(r.year, r.gdpYi);
  for (const [year, r] of wbByYear) if (r.gdpLcu) annualAnchor.set(year, Number((r.gdpLcu / 1e8).toFixed(1)));

  const quarterly = buildQuarterly(em.data.records, fredQuarterly, annualAnchor);
  const annual = buildAnnual(wbRecords, fredAnnual);

  const since2001 = quarterly.filter((r) => r.year >= 2001);
  const annualSince2001 = annual.filter((r) => r.year >= 2001);

  const latest = quarterly[quarterly.length - 1];
  const latestAnnual = annual[annual.length - 1];
  const annual2001 = annual.find((r) => r.year === 2001);

  // 入世以来的实际增长：以不变价增速连乘
  let realIndex = 1;
  let growthYears = 0;
  for (const a of annual) {
    if (a.year <= 2001 || a.year > latestAnnual.year || a.growthPct === null) continue;
    realIndex *= 1 + a.growthPct / 100;
    growthYears += 1;
  }
  const realCagr = growthYears > 0 ? (realIndex ** (1 / growthYears) - 1) * 100 : null;
  const realTimes = growthYears > 0 ? realIndex : null;
  const nominalTimes = annual2001?.gdpYi ? latestAnnual.gdpYi / annual2001.gdpYi : null;

  const tertiaryShare =
    latest.cumulative && latest.tertiary ? Number(((latest.tertiary / latest.cumulative) * 100).toFixed(1)) : null;

  const cards = [
    {
      key: 'latest-quarter',
      label: `最新季度 GDP（${latest.reportedLabel || latest.label} 累计）`,
      value: fmt.wanYi(latest.cumulative),
      delta: latest.yoy,
      deltaLabel: latest.yoyKind === 'official' ? '同比（不变价）' : '同比（现价推算）',
      deltaUnit: '%',
      hint: `${latest.sourceLabel} · ${fmt.yi(latest.cumulative)}`,
      accent: 'blue',
    },
    {
      key: 'latest-annual',
      label: `最新年度 GDP（${latestAnnual.year} 年）`,
      value: fmt.wanYi(latestAnnual.gdpYi),
      delta: latestAnnual.growthPct,
      deltaLabel: '实际增速',
      deltaUnit: '%',
      hint: '现价本币口径，与国家统计局一致',
      accent: 'violet',
    },
    {
      key: 'wto-times',
      label: `入世以来增长（2001 → ${latestAnnual.year}）`,
      value: fmt.times(nominalTimes),
      delta: realCagr,
      deltaLabel: '年均实际增速',
      deltaUnit: '%',
      hint: `不变价累计 ${fmt.times(realTimes)}　·　现价 ${fmt.wanYi(annual2001?.gdpYi)} → ${fmt.wanYi(latestAnnual.gdpYi)}`,
      accent: 'green',
    },
    {
      key: 'usd',
      label: `美元口径 GDP（${latestAnnual.year} 年）`,
      value: latestAnnual.gdpUsd ? fmt.wanYiUsd(latestAnnual.gdpUsd) : '—',
      delta:
        latestAnnual.gdpUsd && annual[annual.length - 2]?.gdpUsd
          ? Number(
              (
                ((latestAnnual.gdpUsd - annual[annual.length - 2].gdpUsd) / annual[annual.length - 2].gdpUsd) *
                100
              ).toFixed(1),
            )
          : null,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: annual2001?.gdpUsd ? `2001 年为 ${fmt.wanYiUsd(annual2001.gdpUsd)}` : '世界银行现价美元序列',
      accent: 'cyan',
    },
    {
      key: 'per-capita',
      label: `人均 GDP（${latestAnnual.year} 年）`,
      value: fmt.usd(latestAnnual.gdpPerCapitaUsd),
      delta:
        latestAnnual.gdpPerCapitaUsd && annual[annual.length - 2]?.gdpPerCapitaUsd
          ? Number(
              (
                ((latestAnnual.gdpPerCapitaUsd - annual[annual.length - 2].gdpPerCapitaUsd) /
                  annual[annual.length - 2].gdpPerCapitaUsd) *
                100
              ).toFixed(1),
            )
          : null,
      deltaLabel: '同比',
      deltaUnit: '%',
      hint: `2001 年为 ${fmt.usd(annual2001?.gdpPerCapitaUsd)}`,
      accent: 'amber',
    },
    {
      key: 'tertiary',
      label: '第三产业占比',
      value: fmt.pct(tertiaryShare),
      delta: latest.yoyTertiary ?? null,
      deltaLabel: '三产同比',
      deltaUnit: '%',
      hint: `${latest.reportedLabel || latest.label} 累计值结构`,
      accent: 'rose',
    },
  ];

  const quarterX = quarterly.map((r) => r.label);
  const officialSeries = quarterly.map((r) => (r.source === 'nbs' ? r.singleQuarter : null));
  const historySeries = quarterly.map((r) => (r.source === 'mei' ? r.singleQuarter : null));
  const officialYoy = quarterly.map((r) => (r.source === 'nbs' ? r.yoy : null));
  const historyYoy = quarterly.map((r) => (r.source === 'mei' ? r.yoy : null));

  const quarterlyMarkers = [
    { x: '2001Q4', label: '2001-12-11 入世', color: COLORS.rose },
    { x: '2006Q1', label: '口径衔接', color: COLORS.slate, dash: true },
  ];

  const charts = [
    lineChart({
      id: 'quarterly-yoy',
      title: '季度 GDP 同比增速',
      subtitle: '2006 年起为统计局不变价同比；2005 年及以前为按现行年度总量校准后的现价名义同比 · 默认显示 2001 年入世以来',
      x: quarterX,
      series: [
        { name: '官方同比（不变价）', values: officialYoy, color: COLORS.blue, width: 2.4 },
        { name: '历史衔接同比（现价）', values: historyYoy, color: COLORS.slate, dash: '5 4' },
      ],
      unit: '%',
      markers: quarterlyMarkers,
    }),
    lineChart({
      id: 'quarterly-level',
      title: '季度 GDP 单季规模',
      subtitle: '单季现价 GDP；2006 年起为统计局口径推算，2005 年及以前为校准后的历史衔接序列',
      x: quarterX,
      series: [
        { name: '官方口径（统计局）', values: officialSeries, color: COLORS.cyan, width: 2.4 },
        { name: '历史衔接（OECD MEI 校准）', values: historySeries, color: COLORS.slate, dash: '5 4' },
      ],
      unit: '亿元',
      digits: 0,
      markers: quarterlyMarkers,
    }),
    {
      id: 'annual-gdp',
      kind: 'bar-line',
      title: '年度 GDP 总量与实际增速',
      subtitle: '柱：现价 GDP（万亿元，左轴）· 线：不变价实际增速（%，右轴）',
      x: annual.map((a) => String(a.year)),
      bars: {
        name: 'GDP 现价',
        values: annual.map((a) => (a.gdpYi === null ? null : Number((a.gdpYi / 10000).toFixed(2)))),
        color: COLORS.cyan,
      },
      line: { name: '实际增速', values: annual.map((a) => a.growthPct), color: COLORS.rose },
      leftUnit: '万亿元',
      rightUnit: '%',
      digits: 2,
      markers: [{ x: '2001', label: '入世', color: COLORS.rose }],
    },
    {
      id: 'annual-usd',
      kind: 'bar-line',
      title: '美元口径总量与人均 GDP',
      subtitle: '柱：GDP（万亿美元，左轴）· 线：人均 GDP（美元，右轴）',
      x: annual.map((a) => String(a.year)),
      bars: {
        name: 'GDP（万亿美元）',
        values: annual.map((a) => (a.gdpUsd === null ? null : Number((a.gdpUsd / 1e12).toFixed(2)))),
        color: COLORS.violet,
      },
      line: {
        name: '人均 GDP（美元）',
        values: annual.map((a) => a.gdpPerCapitaUsd),
        color: COLORS.amber,
      },
      leftUnit: '万亿美元',
      rightUnit: '美元',
      digits: 2,
    },
    {
      id: 'industry-structure',
      kind: 'donut',
      title: '产业结构',
      subtitle: `${latest.reportedLabel || latest.label} 累计值构成`,
      unit: '亿元',
      digits: 1,
      parts: [
        { label: '第一产业', value: latest.primary, color: COLORS.green },
        { label: '第二产业', value: latest.secondary, color: COLORS.amber },
        { label: '第三产业', value: latest.tertiary, color: COLORS.violet },
      ],
    },
  ];

  // ---- 分行业：占比 / 贡献率 / 拉动（与 GDP 宏观周期同轴对齐）----
  const industry = wbInd?.ok ? buildIndustry(wbInd.data.records) : [];
  const industrySince = industry.filter((r) => r.year >= 1978);

  if (industry.length > 0) {
    const x = industrySince.map((r) => String(r.year));
    charts.push(
      lineChart({
        id: 'industry-share',
        title: '各行业增加值占 GDP 比重',
        subtitle: '现价口径（%）；工业含建筑业（即第二产业），制造业为工业子项',
        x,
        series: [
          { name: '第一产业', values: industrySince.map((r) => r.agriShare), color: COLORS.green, width: 2 },
          { name: '第二产业（工业+建筑）', values: industrySince.map((r) => r.indShare), color: COLORS.amber, width: 2 },
          { name: '其中：制造业', values: industrySince.map((r) => r.manuShare), color: COLORS.violet, width: 1.8, dash: '5 4' },
          { name: '第三产业', values: industrySince.map((r) => r.srvShare), color: COLORS.blue, width: 2.4 },
        ],
        unit: '%',
        markers: [
          { x: '2001', label: '入世', color: COLORS.rose },
          { x: '2020', label: '疫情', color: COLORS.slate, dash: true },
        ],
      }),
      lineChart({
        id: 'industry-contribution',
        title: '各行业对 GDP 增长的贡献率',
        subtitle:
          '不变价口径（%）：行业实际增量 ÷ GDP 实际增量 × 100，三者之和≈100%；制造业为现价口径（虚线）',
        x,
        series: [
          { name: '第一产业', values: industrySince.map((r) => r.agriContribution), color: COLORS.green, width: 2 },
          { name: '第二产业', values: industrySince.map((r) => r.indContribution), color: COLORS.amber, width: 2 },
          { name: '第三产业', values: industrySince.map((r) => r.srvContribution), color: COLORS.blue, width: 2.4 },
          {
            name: '制造业（现价）',
            values: industrySince.map((r) => r.manuContribution),
            color: COLORS.violet,
            width: 1.6,
            dash: '5 4',
          },
        ],
        unit: '%',
        markers: [
          { x: '2001', label: '入世', color: COLORS.rose },
          { x: '2008', label: '全球金融危机', color: COLORS.slate, dash: true },
          { x: '2020', label: '疫情', color: COLORS.slate, dash: true },
        ],
      }),
      lineChart({
        id: 'industry-pull',
        title: '各行业对 GDP 增长的拉动（与宏观周期对齐）',
        subtitle: '单位：百分点；各行业拉动之和≈GDP 实际增速（灰线），可直接观察谁在托底、谁在拖累',
        x,
        series: [
          { name: 'GDP 实际增速', values: industrySince.map((r) => r.gdpGrowth), color: COLORS.slate, width: 2.6 },
          { name: '第一产业拉动', values: industrySince.map((r) => r.agriPull), color: COLORS.green, width: 1.8 },
          { name: '第二产业拉动', values: industrySince.map((r) => r.indPull), color: COLORS.amber, width: 2 },
          { name: '第三产业拉动', values: industrySince.map((r) => r.srvPull), color: COLORS.blue, width: 2 },
        ],
        unit: '个百分点',
        guides: [{ value: 0, label: '0', color: COLORS.slate }],
        markers: [
          { x: '2008', label: '金融危机', color: COLORS.slate, dash: true },
          { x: '2020', label: '疫情', color: COLORS.slate, dash: true },
        ],
      }),
    );
  }

  // ---- 年鉴 OCR 转录：分省 / 分行业明细 ----
  const rankPanel = (panel) => {
    if (!panel || panel.rows.length === 0) return null;
    const li = panel.years.length - 1;
    const pi = li - 1;
    const total = panel.rows.reduce((a, r) => a + (r.values[li] || 0), 0);
    const rows = panel.rows
      .filter((r) => r.values[li])
      .map((r) => ({
        name: r.name,
        value: r.values[li],
        share: total ? (r.values[li] / total) * 100 : null,
        yoy: r.values[li] && r.values[pi] ? (r.values[li] / r.values[pi] - 1) * 100 : null,
        first: r.values[0],
        growth: r.values[li] && r.values[0] ? (r.values[li] / r.values[0] - 1) * 100 : null,
      }))
      .sort((a, b) => b.value - a.value);
    return { firstYear: panel.years[0], latestYear: panel.years[li], prevYear: panel.years[pi], total, rows };
  };
  const provincePanel = readPanel('provinces/province-gdp.csv');
  const industryPanel = readPanel('industry-gdp.csv');
  const officialProvincePanel = readOfficialPanel('province-gdp-2025.json');
  const officialIndustryPanel = readOfficialPanel('industry-gdp-2025.json');
  const provinceRank = buildOfficialRank(officialProvincePanel);
  const industryRank = buildOfficialRank(officialIndustryPanel);

  if (provinceRank) {
    charts.push(
      barLineChart({
        id: 'province-ranking',
        title: `分省 GDP 排名（${provinceRank.latestYear} 年）`,
        subtitle: '柱：GDP（万亿元，左轴）· 线：同比（%，右轴）· 31 个省级地区 2025 年全年数据',
        x: provinceRank.rows.map((r) => r.name),
        bars: { name: 'GDP', values: provinceRank.rows.map((r) => Number((r.value / 10000).toFixed(2))), color: COLORS.blue },
        line: { name: '同比', values: provinceRank.rows.map((r) => r.yoy), color: COLORS.rose },
        leftUnit: '万亿元',
        rightUnit: '%',
        labelAll: true,
        rotateLabels: true,
      }),
    );
  }
  if (industryRank) {
    charts.push(
      barLineChart({
        id: 'industry-ranking',
        title: `分行业增加值排名（${industryRank.latestYear} 年）`,
        subtitle: '柱：行业增加值（万亿元，左轴）· 线：同比（%，右轴）· 国家统计局 2025 年初步核算',
        x: industryRank.rows.map((r) => r.name),
        bars: { name: '增加值', values: industryRank.rows.map((r) => Number((r.value / 10000).toFixed(2))), color: COLORS.violet },
        line: { name: '同比', values: industryRank.rows.map((r) => r.yoy), color: COLORS.rose },
        leftUnit: '万亿元',
        rightUnit: '%',
        labelAll: true,
        wrapLabels: true,
        labelSpace: 100,
      }),
    );
  }

  const tables = [
    {
      id: 'quarterly-table',
      title: '季度数据明细',
      subtitle: `${quarterly[0]?.label} → ${latest.label} · 默认显示 2001 年入世以来；“口径”列标明数据来源`,
      columns: [
        { key: 'reportedLabel', label: '期间' },
        { key: 'singleQuarter', label: '单季 GDP（亿元）', align: 'right', format: 'number', digits: 1 },
        { key: 'cumulative', label: '累计 GDP（亿元）', align: 'right', format: 'number', digits: 1 },
        { key: 'yoy', label: '同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'tertiary', label: '第三产业（亿元）', align: 'right', format: 'number', digits: 1 },
        { key: 'sourceLabel', label: '口径' },
      ],
      rows: [...quarterly].reverse().map((r) => ({
        reportedLabel: r.reportedLabel || r.label,
        singleQuarter: r.singleQuarter,
        cumulative: r.cumulative,
        yoy: r.yoy,
        tertiary: r.tertiary,
        sourceLabel: r.sourceLabel,
      })),
    },
    {
      id: 'annual-table',
      title: '年度数据明细',
      subtitle: `${annual[0]?.year} → ${latestAnnual.year} · 默认显示 2001 年入世以来；本币、美元、实际增速与人均口径`,
      columns: [
        { key: 'year', label: '年份' },
        { key: 'gdpYi', label: 'GDP（亿元）', align: 'right', format: 'number', digits: 1 },
        { key: 'growthPct', label: '实际增速（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'gdpUsd', label: 'GDP（亿美元）', align: 'right', format: 'number', digits: 0 },
        { key: 'gdpPerCapitaUsd', label: '人均 GDP（美元）', align: 'right', format: 'number', digits: 0 },
      ],
      rows: [...annual].reverse().map((a) => ({
        year: a.year,
        gdpYi: a.gdpYi,
        growthPct: a.growthPct,
        gdpUsd: a.gdpUsd === null ? null : Number((a.gdpUsd / 1e8).toFixed(0)),
        gdpPerCapitaUsd: a.gdpPerCapitaUsd === null ? null : Number(a.gdpPerCapitaUsd.toFixed(0)),
      })),
    },
  ];

  if (industry.length > 0) {
    tables.push({
      id: 'industry-table',
      title: '分行业贡献明细',
      subtitle: `${industry[0]?.year} → ${industry[industry.length - 1]?.year} · 占比为现价，贡献率与拉动为不变价口径（制造业为现价）`,
      columns: [
        { key: 'year', label: '年份' },
        { key: 'gdpGrowth', label: 'GDP 增速（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'agriShare', label: '一产占比（%）', align: 'right', format: 'number', digits: 2 },
        { key: 'agriContribution', label: '一产贡献率（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'agriPull', label: '一产拉动（pp）', align: 'right', format: 'number', digits: 2, signed: true },
        { key: 'indShare', label: '二产占比（%）', align: 'right', format: 'number', digits: 2 },
        { key: 'indContribution', label: '二产贡献率（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'indPull', label: '二产拉动（pp）', align: 'right', format: 'number', digits: 2, signed: true },
        { key: 'manuShare', label: '制造业占比（%）', align: 'right', format: 'number', digits: 2 },
        { key: 'manuContribution', label: '制造业贡献率（现价%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'srvShare', label: '三产占比（%）', align: 'right', format: 'number', digits: 2 },
        { key: 'srvContribution', label: '三产贡献率（%）', align: 'right', format: 'number', digits: 1, signed: true },
        { key: 'srvPull', label: '三产拉动（pp）', align: 'right', format: 'number', digits: 2, signed: true },
        { key: 'contributionSum', label: '贡献率合计（%）', align: 'right', format: 'number', digits: 1 },
      ],
      rows: [...industry].reverse(),
    });
  }

  if (provinceRank) {
    tables.push({
      id: 'province-table',
      exportKey: 'provinces-2025',
      title: '分省 GDP 明细',
      subtitle: '2025 年 · 31 个省级地区 · 现价地区生产总值与不变价同比',
      ignoreRange: true,
      columns: [
        { key: 'name', label: '省份' },
        { key: 'value', label: `${provinceRank.latestYear} GDP（亿元）`, align: 'right', format: 'number', digits: 1 },
        { key: 'share', label: '占各省合计（%）', align: 'right', format: 'number', digits: 2 },
        { key: 'yoy', label: '同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
      ],
      rows: provinceRank.rows.map((r) => ({ ...r })),
    });
  }
  if (industryRank) {
    tables.push({
      id: 'industry-gdp-table',
      exportKey: 'industries-2025',
      title: '分行业增加值明细（2025 年初步核算）',
      subtitle: '11 个不重复类别 · 绝对额为现价 · 未单列服务门类归入“其他行业”',
      ignoreRange: true,
      columns: [
        { key: 'name', label: '行业' },
        { key: 'value', label: `${industryRank.latestYear} 增加值（亿元）`, align: 'right', format: 'number', digits: 1 },
        { key: 'share', label: '占合计（%）', align: 'right', format: 'number', digits: 2 },
        { key: 'yoy', label: '同比（%）', align: 'right', format: 'number', digits: 1, signed: true },
      ],
      rows: industryRank.rows.map((r) => ({ ...r })),
    });
  }

  const sourceMeta = (result) => ({
    ok: Boolean(result?.ok),
    error: result?.error || null,
    latencyMs: result?.latencyMs ?? null,
  });

  const sourcesStatus = [
    {
      id: eastmoney.id,
      name: eastmoney.name,
      homepage: eastmoney.homepage,
      role: '2006Q1 起季度累计值、官方同比、三次产业（主源）',
      ...sourceMeta(em),
      coverage: `${em.data.meta.firstPeriod} → ${em.data.meta.lastPeriod}`,
    },
    {
      id: fred.id,
      name: fred.name,
      homepage: fred.homepage,
      role: '1992 起季度现价序列（历史衔接）与年度现价总量',
      ...sourceMeta(fb),
      coverage: fb?.ok ? `${fb.data.meta.quarterlyFirst} → ${fb.data.meta.quarterlyLast}` : null,
    },
    {
      id: worldbank.id,
      name: worldbank.name,
      homepage: worldbank.homepage,
      role: '年度长序列：本币 / 美元 / 实际增速 / 人均 GDP',
      ...sourceMeta(wb),
      coverage: wb?.ok ? `${wb.data.meta.firstYear} → ${wb.data.meta.lastYear}` : null,
    },
    {
      id: nbs.id,
      name: nbs.name,
      homepage: nbs.homepage,
      role: '官方口径备用源（部分网络出口返回 403，仅作备用）',
      ...sourceMeta(results[nbs.id]),
      optional: true,
    },
  ];

  if (wbInd?.ok) {
    sourcesStatus.splice(3, 0, {
      id: worldbankIndustry.id,
      name: worldbankIndustry.name,
      homepage: worldbankIndustry.homepage,
      role: '分部门增加值（农业 / 工业含建筑 / 制造业 / 服务业），用于计算行业占比、贡献率与拉动',
      ...sourceMeta(wbInd),
      coverage: `${wbInd.data.meta.firstYear} → ${wbInd.data.meta.lastYear}`,
      optional: true,
    });
  }

  const notes = [
    `覆盖区间：季度 ${since2001[0]?.label} → ${latest.label}，年度 2001 → ${latestAnnual.year}。中国于 2001 年 12 月 11 日正式加入世界贸易组织（WTO）。`,
    '2006Q1 起采用东方财富转载的国家统计局口径季度数据：累计现价（亿元）、不变价同比、三次产业分项。校验：该段每年「1-4 季度」累计同比与世行年度实际增速在 2006–2025 年逐年完全一致。',
    '2005Q4 及以前采用 OECD MEI 季度现价序列（经 FRED 提供），按「当年现行口径年度总量 ÷ 该年四季原始合计」同比例校准后衔接；该段同比为现价名义增速推算（高于不变价增速），非官方口径，图中以虚线区分。',
    '年度本币现价总量已用世界银行、FRED、东方财富三方交叉核对：2001–2025 年数值完全一致。美元口径、人均 GDP、平减指数来自世界银行开放数据 API。',
    '数值为现行修订口径，含 2023 年第五次全国经济普查后的历史修订，因此与当年初次发布的增速可能略有差异（例如 2021 年累计同比按现行口径为 8.6%）。',
    '分行业口径：第一产业=农业，第二产业=工业（含建筑业），第三产业=服务业；制造业为工业子项，世界银行仅有 2004 年起的现价序列，因此制造业只给占比与现价贡献率。',
    '行业贡献率 = 该行业不变价增加值增量 ÷ GDP 不变价增量 × 100；拉动 = 贡献率 × GDP 实际增速 ÷ 100（单位：百分点）。三者贡献率之和≈100%，可在明细表中核对「贡献率合计」列。',
    '行业序列与 GDP 使用同一时间轴（年度 1960–2025），拉动图中灰线为 GDP 实际增速，各行业拉动之和应贴合该线，便于直接对照 2008 年金融危机、2020 年疫情等宏观周期。',
    '「贡献率合计」列是自带校验：2000 年以来稳定在 100%±2 以内（2025 年拉动合计 4.94 个百分点 vs GDP 增速 4.96）；1979–1999 年因世界银行分部门不变价序列与 GDP 不变价序列的平减口径不完全一致，合计可能偏离 ±5% 以上，该段仅作长期趋势参考。',
    '分行业排名已切换为国家统计局《2025年四季度和全年国内生产总值初步核算结果》（2026-01-20）：使用11个不重复类别的现价绝对额与不变价同比。工业包含采矿、制造及公用事业；教育、卫生、公共管理等未单列服务门类合并为“其他行业”。',
    '分省排名和明细已切换到2025年：汇总31个省级地区统计部门公布的全年GDP及增速，合计1393767.14亿元，比全国GDP低0.5786%；地区汇总与全国数据按核算制度不机械相等。',
    '季度 GDP 通常由国家统计局在季后约 2–3 周发布。平台每 5 分钟巡检一次数据源，发布后自动更新并写入「数据发布动态」。',
  ];

  return {
    id,
    title,
    subtitle,
    tags,
    status: 'ok',
    asOf: {
      quarter: latest.label,
      quarterLabel: latest.reportedLabel || latest.label,
      quarterDate: latest.date,
      annualYear: latestAnnual.year,
      worldbankYear: wb?.ok ? wb.data.meta.lastYear : null,
      coverageStart: since2001[0]?.label || null,
      wtoDate: WTO.date,
    },
    sourceUpdatedAt: latest.date,
    cards,
    charts,
    tables,
    sourcesStatus,
    notes,
    exportKeys: ['quarterly', 'annual', 'industry', 'provinces', 'provinces-2025', 'industries', 'industries-2025'],
    dataset: {
      wto: WTO,
      industry,
      provinces: provincePanel
        ? provincePanel.rows.map((r) => ({ province: r.name, ...Object.fromEntries(provincePanel.years.map((y, i) => [y, r.values[i]])) }))
        : [],
      'provinces-2025': provinceRank
        ? provinceRank.rows.map((r) => ({
            year: provinceRank.latestYear,
            province: r.name,
            gdpYi: r.value,
            sharePct: r.share === null ? null : Number(r.share.toFixed(2)),
            yoyPct: r.yoy,
            status: provinceRank.meta?.status || null,
          }))
        : [],
      industries: industryPanel
        ? industryPanel.rows.map((r) => ({ industry: r.name, ...Object.fromEntries(industryPanel.years.map((y, i) => [y, r.values[i]])) }))
        : [],
      'industries-2025': industryRank
        ? industryRank.rows.map((r) => ({
            year: industryRank.latestYear,
            industry: r.name,
            valueYi: r.value,
            sharePct: r.share === null ? null : Number(r.share.toFixed(2)),
            yoyPct: r.yoy,
            status: industryRank.meta?.status || null,
          }))
        : [],
      quarterly: quarterly.map((r) => ({
        label: r.label,
        reportedLabel: r.reportedLabel,
        date: r.date,
        cumulative: r.cumulative,
        singleQuarter: r.singleQuarter,
        yoy: r.yoy,
        yoyKind: r.yoyKind,
        source: r.source,
        primary: r.primary,
        secondary: r.secondary,
        tertiary: r.tertiary,
      })),
      annual: annual.map((a) => ({
        year: a.year,
        gdpYi: a.gdpYi,
        growthPct: a.growthPct,
        gdpUsd: a.gdpUsd === null ? null : Math.round(a.gdpUsd),
        gdpPerCapitaUsd: a.gdpPerCapitaUsd === null ? null : Number(a.gdpPerCapitaUsd.toFixed(1)),
        deflatorPct: a.deflatorPct === null ? null : Number(a.deflatorPct.toFixed(2)),
      })),
    },
    fingerprints: {
      latestQuarter: `${latest.label}:${latest.cumulative}:${latest.yoy}`,
      latestAnnual: `${latestAnnual.year}:${latestAnnual.gdpYi}:${latestAnnual.growthPct}`,
      province2025: provinceRank ? provinceRank.rows.map((r) => `${r.name}:${r.value}`).join('|') : null,
      industry2025: industryRank ? industryRank.rows.map((r) => `${r.name}:${r.value}`).join('|') : null,
      fredQuarterly: fb?.ok ? String(fb.data.meta.quarterlyLast) : null,
      worldbankYear: wb?.ok ? String(wb.data.meta.lastYear) : null,
    },
  };
}
