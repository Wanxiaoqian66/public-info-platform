/** 模块通用构建工具：颜色、数字格式化与图表结构（前端按 kind 通用渲染） */

export const COLORS = {
  blue: '#2563eb',
  cyan: '#0891b2',
  violet: '#7c3aed',
  amber: '#d97706',
  green: '#059669',
  rose: '#e11d48',
  slate: '#64748b',
  teal: '#0d9488',
  indigo: '#4f46e5',
  black: '#000000',
};

export const nf = (v, d = 1) =>
  v === null || v === undefined || Number.isNaN(v)
    ? '—'
    : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: d, minimumFractionDigits: d });

export const fmt = {
  pct: (v, d = 1) => (v === null || v === undefined ? '—' : `${nf(v, d)}%`),
  pp: (v, d = 1) => (v === null || v === undefined ? '—' : `${nf(v, d)} 个百分点`),
  index: (v, d = 1) => (v === null || v === undefined ? '—' : `${nf(v, d)}`),
  yi: (v, d = 0) => (v === null || v === undefined ? '—' : `${nf(v, d)} 亿元`),
  wanYi: (v, d = 2) => (v === null || v === undefined ? '—' : `${nf(v / 10000, d)} 万亿元`),
  yiUsd: (v, d = 1) => (v === null || v === undefined ? '—' : `${nf(v, d)} 亿美元`),
  wanYiUsd: (v, d = 2) => (v === null || v === undefined ? '—' : `${nf(v / 10000, d)} 万亿美元`),
};

export const lastValue = (rows, key) => {
  for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i]?.[key] !== null && rows[i]?.[key] !== undefined) return rows[i][key];
  return null;
};

export const prevValue = (rows, key, offset = 1) => {
  const idx = rows.findLastIndex?.((r) => r?.[key] !== null && r?.[key] !== undefined) ?? -1;
  return idx >= offset ? rows[idx - offset][key] : null;
};

export function lineChart({
  id,
  title,
  subtitle,
  x,
  series,
  unit,
  digits = 1,
  markers = [],
  guides = [],
  span = 2,
  ignoreRange = false,
  windowable = false,
  defaultWindow,
  seriesSelector = false,
}) {
  return {
    id,
    kind: 'line',
    title,
    subtitle,
    x,
    series,
    unit,
    digits,
    markers,
    guides,
    span,
    ignoreRange,
    windowable,
    defaultWindow,
    seriesSelector,
  };
}

export function barLineChart({
  id,
  title,
  subtitle,
  x,
  bars,
  line,
  leftUnit,
  rightUnit,
  digits = 1,
  markers = [],
  guides = [],
  span = 2,
  ignoreRange = false,
  windowable = false,
  defaultWindow,
  labelAll = false,
  rotateLabels = false,
  labelSpace = 0,
  wrapLabels = false,
  minBandWidth = 0,
}) {
  return {
    id,
    kind: 'bar-line',
    title,
    subtitle,
    x,
    bars: { ...bars, type: 'bar', axis: 'left', unit: leftUnit, digits },
    line: { ...line, type: 'line', axis: 'right', unit: rightUnit, digits },
    leftUnit,
    rightUnit,
    digits,
    markers,
    guides,
    span,
    ignoreRange,
    windowable,
    defaultWindow,
    labelAll,
    rotateLabels,
    labelSpace,
    wrapLabels,
    minBandWidth,
  };
}

export function donutChart({ id, title, subtitle, parts, unit, digits = 1, span = 1 }) {
  return { id, kind: 'donut', title, subtitle, parts, unit, digits, span };
}

/** 计算「连续位于阈值之上/之下」的期数 */
export function streak(rows, key, threshold) {
  let count = 0;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const v = rows[i]?.[key];
    if (v === null || v === undefined) break;
    if (v >= threshold) count += 1;
    else break;
  }
  const above = count > 0;
  if (above) return { months: count, direction: 'above' };
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const v = rows[i]?.[key];
    if (v === null || v === undefined) break;
    if (v < threshold) count += 1;
    else break;
  }
  return { months: Math.abs(count), direction: 'below' };
}

export const sum = (values) => values.filter((v) => v !== null && v !== undefined).reduce((a, b) => a + b, 0);

export function movingAverage(rows, key, window = 12) {
  return rows.map((row, i) => {
    const win = rows.slice(Math.max(0, i - window + 1), i + 1).map((r) => r[key]).filter((v) => v !== null && v !== undefined);
    return win.length === window ? Number((win.reduce((a, b) => a + b, 0) / window).toFixed(2)) : null;
  });
}

export const yoyChange = (current, previous) =>
  current === null || previous === null || previous === 0 || current === undefined || previous === undefined
    ? null
    : Number((((current - previous) / Math.abs(previous)) * 100).toFixed(1));

export const diff = (current, previous) =>
  current === null || previous === null || current === undefined || previous === undefined
    ? null
    : Number((current - previous).toFixed(2));
