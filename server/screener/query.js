/** 股票筛选：条件过滤 / 排序 / 分页 / CSV 导出 */

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

export const SORTABLE = new Set([
  'code',
  'dividendYield',
  'payoutRatio',
  'fcfLatestYi',
  'fcfAvg3Yi',
  'dividendStreak',
  'dividendGrowthStreak',
  'marketCapYi',
  'pe',
  'pb',
  'roe',
  'price',
]);

export function parseFilters(searchParams) {
  const g = (k) => num(searchParams.get(k));
  return {
    yieldMin: g('yieldMin'),
    yieldMax: g('yieldMax'),
    payoutMin: g('payoutMin'),
    payoutMax: g('payoutMax'),
    fcfMin: g('fcfMin'),
    fcfAvgMin: g('fcfAvgMin'),
    divStreakMin: g('divStreakMin'),
    growthStreakMin: g('growthStreakMin'),
    marketCapMin: g('marketCapMin'),
    peMax: g('peMax'),
    roeMin: g('roeMin'),
    roeMax: g('roeMax'),
    board: searchParams.get('board') || '',
    industry: searchParams.get('industry') || '',
    keyword: (searchParams.get('q') || '').trim().toLowerCase(),
    excludeFinancial: searchParams.get('excludeFinancial') === '1',
    positiveFcf: searchParams.get('positiveFcf') === '1',
    excludeSt: searchParams.get('excludeSt') === '1',
    sort: SORTABLE.has(searchParams.get('sort') || '') ? searchParams.get('sort') : 'dividendYield',
    order: searchParams.get('order') === 'asc' ? 'asc' : 'desc',
    page: Math.max(1, Number(searchParams.get('page') || 1)),
    pageSize: Math.min(200, Math.max(10, Number(searchParams.get('pageSize') || 50))),
  };
}

const ge = (v, min) => min === null || (v !== null && v !== undefined && v >= min);
const le = (v, max) => max === null || (v !== null && v !== undefined && v <= max);

export function matches(stock, f) {
  if (f.excludeSt && /^[*]?ST|退/.test(stock.name)) return false;
  if (f.excludeFinancial && !stock.fcfApplicable) return false;
  if (f.positiveFcf && !(stock.fcfLatestYi > 0)) return false;

  if (!ge(stock.dividendYield, f.yieldMin) || !le(stock.dividendYield, f.yieldMax)) return false;
  if (!ge(stock.payoutRatio, f.payoutMin) || !le(stock.payoutRatio, f.payoutMax)) return false;
  if (!ge(stock.fcfLatestYi, f.fcfMin)) return false;
  if (!ge(stock.fcfAvg3Yi, f.fcfAvgMin)) return false;
  if (!ge(stock.dividendStreak, f.divStreakMin)) return false;
  if (!ge(stock.dividendGrowthStreak, f.growthStreakMin)) return false;
  if (!ge(stock.marketCapYi, f.marketCapMin)) return false;
  if (!le(stock.pe, f.peMax)) return false;
  if (!ge(stock.roe, f.roeMin) || !le(stock.roe, f.roeMax)) return false;
  if (f.board && stock.board !== f.board) return false;
  if (f.industry && stock.industry !== f.industry) return false;
  if (f.keyword && !(stock.code.includes(f.keyword) || stock.name.toLowerCase().includes(f.keyword))) return false;
  return true;
}

export function query(dataset, params) {
  const f = parseFilters(params);
  const matched = dataset.stocks.filter((s) => matches(s, f));

  // 排除金融行业时，统计「若包含金融行业还会多出多少只」，供前端提示
  let financialExcluded = 0;
  if (f.excludeFinancial) {
    const without = { ...f, excludeFinancial: false };
    financialExcluded = dataset.stocks.filter((s) => matches(s, without)).length - matched.length;
  }

  const dir = f.order === 'asc' ? 1 : -1;
  matched.sort((a, b) => {
    const va = a[f.sort];
    const vb = b[f.sort];
    if (typeof va === 'string' || typeof vb === 'string') {
      return dir * String(va ?? '').localeCompare(String(vb ?? ''), 'zh-CN');
    }
    const na = va === null || va === undefined ? -Infinity : va;
    const nb = vb === null || vb === undefined ? -Infinity : vb;
    if (na === nb) return a.code.localeCompare(b.code);
    return dir * (na - nb);
  });

  const total = matched.length;
  const start = (f.page - 1) * f.pageSize;
  const roeAuditRows = matched
    .filter((s) => s.roeMismatch || (s.roeAnnounced === null && s.roeCalc !== null))
    .map((s) => ({
      code: s.code,
      name: s.name,
      roeYear: s.roeYear,
      roeAnnounced: s.roeAnnounced,
      roeCalc: s.roeCalc,
      roeDiffPp: s.roeDiffPp,
      roeVerification: s.roeVerification,
      roeNetMarginPct: s.roeNetMarginPct,
      roeAssetTurnover: s.roeAssetTurnover,
      roeLeverage: s.roeLeverage,
    }));
  const roeAudit = {
    tolerancePp: 0.1,
    total: matched.length,
    officialCount: matched.filter((s) => s.roeAnnounced !== null).length,
    formulaCount: matched.filter((s) => s.roeCalc !== null).length,
    comparedCount: matched.filter((s) => s.roeAnnounced !== null && s.roeCalc !== null).length,
    mismatchCount: matched.filter((s) => s.roeMismatch).length,
    formulaOnlyCount: matched.filter((s) => s.roeAnnounced === null && s.roeCalc !== null).length,
    unableCount: matched.filter((s) => s.roeAnnounced === null && s.roeCalc === null).length,
    rows: roeAuditRows,
  };

  const industries = new Map();
  for (const s of dataset.stocks) industries.set(s.industry, (industries.get(s.industry) || 0) + 1);

  return {
    total,
    roeAudit,
    financialExcluded,
    page: f.page,
    pageSize: f.pageSize,
    pages: Math.max(1, Math.ceil(total / f.pageSize)),
    filters: f,
    rows: matched.slice(start, start + f.pageSize),
    allMatched: matched,
    industries: [...industries.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count })),
  };
}

const CSV_COLUMNS = [
  ['code', '代码'],
  ['name', '名称'],
  ['industry', '行业'],
  ['board', '板块'],
  ['price', '最新价'],
  ['dividendYield', '股息率%'],
  ['payoutRatio', '派息率%'],
  ['latestDps', '每股分红(元)'],
  ['fcfLatestYi', '自由现金流(亿元)'],
  ['fcfAvg3Yi', '自由现金流近3年均值(亿元)'],
  ['dividendStreak', '连续分红年数'],
  ['dividendGrowthStreak', '连续增长年数'],
  ['marketCapYi', '总市值(亿元)'],
  ['pe', 'PE'],
  ['pb', 'PB'],
  ['roe', 'ROE%'],
  ['roeYear', 'ROE年度'],
  ['roeKind', 'ROE口径'],
  ['roeAnnounced', '公告ROE%'],
  ['roeCalc', '验算ROE%'],
  ['roeDiffPp', 'ROE差异(百分点)'],
  ['roeVerification', 'ROE验算状态'],
  ['roeNetMarginPct', '归母净利率%'],
  ['roeAssetTurnover', '总资产周转率'],
  ['roeLeverage', '杠杆乘数'],
  ['fcfApplicable', '自由现金流适用'],
];

export function toCsv(rows) {
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [
    CSV_COLUMNS.map(([, label]) => label).join(','),
    ...rows.map((r) => CSV_COLUMNS.map(([key]) => cell(r[key])).join(',')),
  ].join('\r\n');
}
