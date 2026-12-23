/** A 股行情（不含创业板）：条件过滤、排序、分页与 CSV 导出 */

export const SORTABLE = new Set([
  'code',
  'name',
  'price',
  'changePct',
  'change',
  'amount',
  'volume',
  'turnover',
  'amplitude',
  'peTtm',
  'pb',
  'marketCapYi',
  'floatCapYi',
  'ytdChangePct',
]);

const numParam = (params, key) => {
  const raw = params.get(key);
  if (raw === null || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};

export function parseQuery(params) {
  const pageRaw = Number(params.get('page') || 1);
  const pageSizeRaw = Number(params.get('pageSize') || 50);
  return {
    q: String(params.get('q') || '').trim().toLowerCase(),
    board: params.get('board') || '',
    industry: params.get('industry') || '',
    change: params.get('change') || '',
    minPrice: numParam(params, 'minPrice'),
    maxPrice: numParam(params, 'maxPrice'),
    minTurnover: numParam(params, 'minTurnover'),
    maxPe: numParam(params, 'maxPe'),
    excludeSt: params.get('excludeSt') === '1',
    sort: SORTABLE.has(params.get('sort') || '') ? params.get('sort') : 'amount',
    order: params.get('order') === 'asc' ? 'asc' : 'desc',
    page: Number.isFinite(pageRaw) ? Math.max(1, Math.floor(pageRaw)) : 1,
    pageSize: Number.isFinite(pageSizeRaw) ? Math.min(200, Math.max(1, Math.floor(pageSizeRaw))) : 50,
  };
}

export function filterRows(rows, filters) {
  return rows.filter((row) => {
    if (filters.excludeSt && /^[*]?ST|\u9000/.test(row.name)) return false;
    if (filters.board && row.board !== filters.board) return false;
    if (filters.industry && row.industry !== filters.industry) return false;
    if (filters.q && !row.code.includes(filters.q) && !String(row.name).toLowerCase().includes(filters.q)) {
      return false;
    }
    if (filters.change === 'up' && !(row.changePct > 0)) return false;
    if (filters.change === 'down' && !(row.changePct < 0)) return false;
    if (filters.change === 'flat' && !(row.changePct === 0)) return false;
    if (filters.change === 'active' && row.status === 'suspended') return false;
    if (filters.minPrice !== null && !(row.price >= filters.minPrice)) return false;
    if (filters.maxPrice !== null && !(row.price <= filters.maxPrice)) return false;
    if (filters.minTurnover !== null && !(row.turnover >= filters.minTurnover)) return false;
    if (filters.maxPe !== null && !(row.peTtm !== null && row.peTtm > 0 && row.peTtm <= filters.maxPe)) {
      return false;
    }
    return true;
  });
}

export function sortRows(rows, filters) {
  const direction = filters.order === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = a[filters.sort];
    const vb = b[filters.sort];
    if (typeof va === 'string' || typeof vb === 'string') {
      const cmp = String(va ?? '').localeCompare(String(vb ?? ''), 'zh-CN');
      return cmp === 0 ? a.code.localeCompare(b.code) : direction * cmp;
    }
    const na = va === null || va === undefined ? -Infinity : va;
    const nb = vb === null || vb === undefined ? -Infinity : vb;
    if (na === nb) return a.code.localeCompare(b.code);
    return direction * (na - nb);
  });
}

function countBy(rows, key) {
  const map = new Map();
  for (const row of rows) map.set(row[key] || '未分类', (map.get(row[key] || '未分类') || 0) + 1);
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ name, count }));
}

export function summarize(rows) {
  let advancers = 0;
  let decliners = 0;
  let unchanged = 0;
  let suspended = 0;
  let amount = 0;
  let amountCount = 0;
  for (const row of rows) {
    if (row.status === 'suspended') suspended += 1;
    if (row.changePct > 0) advancers += 1;
    else if (row.changePct < 0) decliners += 1;
    else if (row.changePct === 0) unchanged += 1;
    if (row.amount !== null) {
      amount += row.amount;
      amountCount += 1;
    }
  }
  return {
    total: rows.length,
    advancers,
    decliners,
    unchanged,
    suspended,
    totalAmountYi: amountCount ? Number((amount / 1e8).toFixed(2)) : null,
    realtimeCoverage: rows.filter((row) => row.intraday).length,
  };
}

export function queryMarket(rows, params) {
  const filters = parseQuery(params);
  const matched = sortRows(filterRows(rows, filters), filters);
  const start = (filters.page - 1) * filters.pageSize;
  return {
    filters,
    matched,
    total: matched.length,
    pages: Math.max(1, Math.ceil(matched.length / filters.pageSize)),
    rows: matched.slice(start, start + filters.pageSize),
    boards: countBy(rows, 'board'),
    industries: countBy(rows, 'industry'),
    summary: summarize(matched),
  };
}

const CSV_COLUMNS = [
  ['code', '代码'],
  ['name', '名称'],
  ['market', '市场'],
  ['board', '板块'],
  ['industry', '行业'],
  ['price', '最新价'],
  ['changePct', '涨跌幅%'],
  ['change', '涨跌额'],
  ['open', '今开'],
  ['high', '最高'],
  ['low', '最低'],
  ['prevClose', '昨收'],
  ['volumeShares', '成交量(股)'],
  ['amount', '成交额(元)'],
  ['turnover', '换手率%'],
  ['amplitude', '振幅%'],
  ['volumeRatio', '量比'],
  ['peTtm', 'PE(TTM)'],
  ['pb', 'PB'],
  ['marketCapYi', '总市值(亿元)'],
  ['floatCapYi', '流通市值(亿元)'],
  ['ytdChangePct', '年初至今%'],
  ['tradeTime', '行情时间'],
  ['status', '交易状态'],
];

const cell = (value) => {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function marketCsv(rows) {
  return [
    CSV_COLUMNS.map(([, label]) => label).join(','),
    ...rows.map((row) => CSV_COLUMNS.map(([key]) => cell(row[key])).join(',')),
  ].join('\r\n');
}

export function klineCsv(value) {
  const columns = [
    ['date', '日期'],
    ['open', '开盘'],
    ['close', '收盘'],
    ['high', '最高'],
    ['low', '最低'],
    ['volumeShares', '成交量(股)'],
    ['amount', '成交额(元)'],
    ['amplitude', '振幅%'],
    ['changePct', '涨跌幅%'],
    ['change', '涨跌额'],
    ['turnover', '换手率%'],
  ];
  return [
    columns.map(([, label]) => label).join(','),
    ...value.rows.map((row) => columns.map(([key]) => cell(row[key])).join(',')),
  ].join('\r\n');
}
