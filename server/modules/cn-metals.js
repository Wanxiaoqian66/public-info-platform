import * as metals from '../sources/sina-metals.js';
import { COLORS, fmt, nf, lineChart } from './_helpers.js';

export const id = 'cn-metals';
export const title = '贵金属最新期货价格';
export const subtitle = '上期所（人民币）与伦敦市场（美元）· 实时报价、交易日日线与月线';
export const tags = ['贵金属', '期货', '日线行情'];

export const sources = [
  {
    id: metals.id,
    name: metals.name,
    homepage: metals.homepage,
    fetch: metals.fetchData,
    required: true,
    primary: true,
  },
];

const pick = (quotes, market, name) => quotes.find((q) => q.market.includes(market) && q.name === name);

const METALS = [
  { name: '黄金', key: 'gold', color: COLORS.amber },
  { name: '白银', key: 'silver', color: COLORS.slate },
  { name: '铜', key: 'copper', color: COLORS.cyan },
  { name: '铝', key: 'aluminum', color: COLORS.green },
  { name: '锌', key: 'zinc', color: COLORS.violet },
  { name: '铅', key: 'lead', color: COLORS.rose },
  { name: '镍', key: 'nickel', color: COLORS.blue },
  { name: '锡', key: 'tin', color: COLORS.indigo },
];

function priceUnit(metal, currency) {
  if (metal.name === '黄金' || metal.name === '白银') {
    return currency === 'CNY' ? (metal.name === '黄金' ? '元/克' : '元/千克') : '美元/盎司';
  }
  return currency === 'CNY' ? '元/吨' : '美元/吨';
}

function buildDailyView({ marketData, currency, prefix, title }) {
  if (!marketData) return null;
  const days = [...new Set(METALS.flatMap((m) => Object.keys(marketData[m.name] || {})))].sort();
  if (days.length === 0) return null;

  const series = METALS.map((metal) => {
    const prices = marketData[metal.name] || {};
    const first = days.map((day) => prices[day]).find((value) => Number.isFinite(value));
    return {
      name: `${metal.name}（${currency}）`,
      selectorName: metal.name,
      values: days.map((day) => (Number.isFinite(prices[day]) ? prices[day] : null)),
      normalizationBase: first,
      normalizeWhenMultiple: true,
      priceUnit: priceUnit(metal, currency),
      color: metal.color,
      width: 1.45,
    };
  });

  return lineChart({
    id: `metals-daily-${prefix}`,
    title,
    subtitle: `按交易日收盘价绘制。全部金属以首日为 100 归一化；单一金属显示真实价格和单位。默认最近 252 个交易日 · ${days[0]} 至 ${days.at(-1)}`,
    x: days,
    series,
    unit: '',
    digits: 1,
    ignoreRange: true,
    windowable: true,
    defaultWindow: 252,
    seriesSelector: true,
  });
}

function buildMonthlyView({ marketData, currency, prefix, title, tableTitle }) {
  if (!marketData) return null;
  const months = [...new Set(METALS.flatMap((m) => Object.keys(marketData[m.name] || {})))].sort();
  if (months.length === 0) return null;

  const series = METALS.map((metal) => {
    const prices = marketData[metal.name] || {};
    const first = months.map((month) => prices[month]).find((value) => Number.isFinite(value));
    return {
      name: `${metal.name}（${currency}）`,
      selectorName: metal.name,
      values: months.map((month) => (Number.isFinite(prices[month]) ? prices[month] : null)),
      normalizationBase: first,
      normalizeWhenMultiple: true,
      priceUnit: priceUnit(metal, currency),
      color: metal.color,
      width: 1.8,
    };
  });

  const columns = [
    { key: '月份', label: '月份' },
    ...METALS.map((metal) => ({
      key: `${metal.name}（${priceUnit(metal, currency)}）`,
      label: `${metal.name}（${priceUnit(metal, currency)}）`,
      align: 'right',
      format: 'number',
      digits: 2,
    })),
  ];
  const allRows = months.map((month) => {
    const row = { 月份: month };
    for (const metal of METALS) {
      const price = marketData[metal.name]?.[month];
      row[`${metal.name}（${priceUnit(metal, currency)}）`] = Number.isFinite(price) ? price : null;
    }
    return row;
  });

  return {
    chart: lineChart({
      id: `metals-monthly-${prefix}`,
      title,
      subtitle: `全部金属以首个可用月末价格为 100 归一化；单一金属显示真实价格和单位。默认最近 60 个月 · ${months[0]} 至 ${months.at(-1)}`,
      x: months,
      series,
      unit: '',
      digits: 1,
      ignoreRange: true,
      windowable: true,
      defaultWindow: 60,
      seriesSelector: true,
    }),
    table: {
      id: `metals-monthly-${prefix}-table`,
      exportKey: `monthly-${prefix}`,
      title: tableTitle,
      subtitle: `页面显示最近 12 个月；CSV 导出包含 ${months.length} 个月完整历史`,
      ignoreRange: true,
      columns,
      rows: allRows.slice(-12).reverse(),
    },
    rows: allRows,
  };
}

export async function build(results) {
  const src = results[metals.id];
  if (!src?.ok) throw new Error(`贵金属行情不可用：${src?.error || '未知错误'}`);

  const { quotes, daily, monthly } = src.data;
  const au = pick(quotes, '上海', '黄金');
  const ag = pick(quotes, '上海', '白银');
  const cu = pick(quotes, '上海', '铜');
  const al = pick(quotes, '上海', '铝');
  const ni = pick(quotes, '上海', '镍');
  const xau = pick(quotes, '伦敦', '黄金');
  const xag = pick(quotes, '伦敦', '白银');
  const xcu = pick(quotes, '伦敦', '铜');

  const goldSilverRatioCn = au?.price && ag?.price ? au.price / (ag.price / 1000) : null;
  const goldSilverRatioIntl = xau?.price && xag?.price ? xau.price / xag.price : null;
  const dailyCnDays = [...new Set(METALS.flatMap((m) => Object.keys(daily?.cn?.[m.name] || {})))].sort();
  const dailyIntlDays = [...new Set(METALS.flatMap((m) => Object.keys(daily?.intl?.[m.name] || {})))].sort();

  const cards = [
    {
      key: 'au',
      label: `沪金主连（${au?.time || '—'}）`,
      value: au ? `${nf(au.price, 2)} 元/克` : '—',
      delta: au?.changePct ?? null,
      deltaLabel: '较昨收',
      deltaUnit: '%',
      hint: '上海期货交易所 · 人民币',
      accent: 'amber',
    },
    {
      key: 'cu',
      label: `沪铜主连（${cu?.time || '—'}）`,
      value: cu ? `${nf(cu.price, 0)} 元/吨` : '—',
      delta: cu?.changePct ?? null,
      deltaLabel: '较昨收',
      deltaUnit: '%',
      hint: '上海期货交易所 · 人民币',
      accent: 'amber',
    },
    {
      key: 'al',
      label: `沪铝主连（${al?.time || '—'}）`,
      value: al ? `${nf(al.price, 0)} 元/吨` : '—',
      delta: al?.changePct ?? null,
      deltaLabel: '较昨收',
      deltaUnit: '%',
      hint: '上海期货交易所 · 人民币',
      accent: 'violet',
    },
    {
      key: 'xcu',
      label: `伦铜（${xcu?.time || '—'}）`,
      value: xcu ? `${nf(xcu.price, 0)} 美元/吨` : '—',
      delta: xcu?.changePct ?? null,
      deltaLabel: '较昨收',
      deltaUnit: '%',
      hint: '伦敦金属交易所口径 · 美元',
      accent: 'cyan',
    },
    {
      key: 'ratio',
      label: '金银比（沪 / 伦）',
      value: goldSilverRatioCn && goldSilverRatioIntl ? `${nf(goldSilverRatioCn, 1)} / ${nf(goldSilverRatioIntl, 1)}` : '—',
      delta: null,
      hint: '沪金(元/克) ÷ 沪银(元/千克×1000)；伦金 ÷ 伦银（同单位）',
      accent: 'green',
    },
    {
      key: 'daily-days',
      label: '上期所日线覆盖',
      value: dailyCnDays.length ? `${nf(dailyCnDays.length, 0)} 个交易日` : '—',
      delta: null,
      hint: dailyCnDays.length
        ? `${dailyCnDays[0]} 至 ${dailyCnDays.at(-1)} · 日 K 收盘价`
        : '日线历史暂不可用',
      accent: 'blue',
    },
  ];

  const ratios = [
    { key: 'gold-silver', label: '金银比（沪 / 伦）', value: goldSilverRatioCn && goldSilverRatioIntl ? `${nf(goldSilverRatioCn, 1)} / ${nf(goldSilverRatioIntl, 1)}` : '—', hint: '沪金(元/克) ÷ 沪银(元/千克×1000)' },
    { key: 'nickel', label: `沪镍主连（${ni?.time || '—'}）`, value: ni ? `${nf(ni.price, 0)} 元/吨` : '—', hint: `较昨收 ${fmt.pct(ni?.changePct)}` },
  ];
  cards.splice(4, 1, {
    key: 'nickel',
    label: `沪镍主连（${ni?.time || '—'}）`,
    value: ni ? `${nf(ni.price, 0)} 元/吨` : '—',
    delta: ni?.changePct ?? null,
    deltaLabel: '较昨收',
    deltaUnit: '%',
    hint: '上海期货交易所 · 人民币',
    accent: 'green',
  });

  const dailyCn = buildDailyView({
    marketData: daily?.cn,
    currency: 'CNY',
    prefix: 'cn',
    title: '上期所金属日线走势（人民币）',
  });
  const dailyIntl = buildDailyView({
    marketData: daily?.intl,
    currency: 'USD',
    prefix: 'intl',
    title: '伦敦市场金属日线走势（美元）',
  });
  const monthlyCn = buildMonthlyView({
    marketData: monthly?.cn,
    currency: 'CNY',
    prefix: 'cn',
    title: '上期所金属月线走势（人民币）',
    tableTitle: '上期所月末收盘价',
  });
  const monthlyIntl = buildMonthlyView({
    marketData: monthly?.intl,
    currency: 'USD',
    prefix: 'intl',
    title: '伦敦市场金属月线走势（美元）',
    tableTitle: '伦敦市场月末收盘价',
  });

  const charts = [];
  if (dailyCn) charts.push(dailyCn);
  if (dailyIntl) charts.push(dailyIntl);
  if (monthlyCn) charts.push(monthlyCn.chart);
  if (monthlyIntl) charts.push(monthlyIntl.chart);

  const METAL_ORDER = ['黄金', '白银', '铜', '铝', '锌', '铅', '镍', '锡'];
  const metalRows = METAL_ORDER.map((name) => {
    const c = pick(quotes, '上海', name);
    const l = pick(quotes, '伦敦', name);
    return {
      name,
      cnPrice: c?.price ?? null,
      cnUnit: c?.unit ?? null,
      cnChg: c?.changePct ?? null,
      intlPrice: l?.price ?? null,
      intlUnit: l?.unit ?? null,
      intlChg: l?.changePct ?? null,
    };
  });

  const tables = [
    {
      id: 'metals-quotes',
      title: '最新报价（八种金属 · 双市场）',
      subtitle: '上期所主连（人民币）与伦敦市场（美元）对照；空白表示该市场无公开报价',
      ignoreRange: true,
      columns: [
        { key: 'name', label: '金属' },
        { key: 'cnPrice', label: '上期所最新价', align: 'right', format: 'number', digits: 2 },
        { key: 'cnUnit', label: '上期所单位' },
        { key: 'cnChg', label: '上期所涨跌（%）', align: 'right', format: 'number', digits: 2, signed: true },
        { key: 'intlPrice', label: '伦敦最新价', align: 'right', format: 'number', digits: 2 },
        { key: 'intlUnit', label: '伦敦单位' },
        { key: 'intlChg', label: '伦敦涨跌（%）', align: 'right', format: 'number', digits: 2, signed: true },
      ],
      rows: metalRows,
    },
    ...(monthlyCn ? [monthlyCn.table] : []),
    ...(monthlyIntl ? [monthlyIntl.table] : []),
  ];

  const notes = [
    '上期所黄金（AU）以元/克报价，白银（AG）以元/千克报价；伦敦市场金/银以美元/盎司报价。',
    '上海侧取「主连」合约（当前主力），伦敦侧为 XAU/XAG 现货报价——这是公开财经接口中最接近 LME 贵金属的美元基准。',
    '关于 LME：LME 官方站点对自动访问启用了 Cloudflare 拦截，LMEprecious（LME 黄金/白银期货）属于授权行情，公开接口不提供合约价。当前页面用伦敦市场现货作为美元侧基准，并在市场列明确标注；若日后拿到 LME 授权数据，可直接替换该数据源。',
    '金银比：沪市按 元/克 ÷（元/千克÷1000）计算，伦敦按 美元/盎司 ÷ 美元/盎司 计算，两者应接近。',
    '日线来自新浪财经日 K：每个交易日取日 K 收盘价，不再使用 5 分钟采样生成趋势图；当前最后一天是最新交易日，不是未来预测。',
    '日线图按各金属首个可用日收盘价分别归一化为 100，因此跨金属比较的是相对涨跌；点击“全部”显示 8 种金属，点击单一金属只看该金属，可继续点击叠加比较。日线和月线缓存 12 小时。',
    '月线由新浪财经日 K 数据聚合：每月取最后一个交易日收盘价；尚未结束的当前月份显示截至最新交易日，不代表月末最终值。月线缓存 12 小时。',
    '月线图按各金属首个可用月份分别归一化为 100，因此线条比较的是涨跌幅，不是绝对价格；真实月末价格见下方表格和 CSV。',
  ];

  const sourcesStatus = [
    {
      id: metals.id,
      name: metals.name,
      homepage: metals.homepage,
      role: '上期所主连 + 伦敦市场报价（每 5 分钟）；日 K 日线与月线（12 小时缓存）',
      ok: true,
      error: null,
      latencyMs: src.latencyMs ?? null,
      coverage: src.data.meta.fetchedAt,
    },
  ];

  return {
    id,
    title,
    subtitle,
    tags,
    status: 'ok',
    asOf: {
      periodLabel: src.data.meta.fetchedAt ? new Date(src.data.meta.fetchedAt).toLocaleString('zh-CN', { hour12: false }) : '—',
      coverageStart: dailyCnDays.length ? `日线 ${dailyCnDays[0]}` : '历史日线',
    },
    sourceUpdatedAt: src.data.meta.fetchedAt,
    rangePresets: [{ value: 'all', label: '日线 / 月线 / 最新报价' }],
    cards,
    charts,
    tables,
    sourcesStatus,
    notes,
    exportKeys: ['quotes', ...(monthlyCn ? ['monthly-cn'] : []), ...(monthlyIntl ? ['monthly-intl'] : [])],
    dataset: {
      quotes: quotes.map((q) => ({ ...q })),
      ...(monthlyCn ? { 'monthly-cn': monthlyCn.rows } : {}),
      ...(monthlyIntl ? { 'monthly-intl': monthlyIntl.rows } : {}),
    },
    fingerprints: {
      latest: quotes.map((q) => `${q.market}:${q.price}`).join('|'),
    },
  };
}
