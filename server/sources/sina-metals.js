import { config } from '../config.js';
import { fetchText } from '../lib/fetch-json.js';
import { readJson, writeJsonAtomic } from '../lib/store.js';
import path from 'node:path';

export const id = 'sina-metals';
export const name = '新浪财经 · 上期所 / 伦敦贵金属行情';
export const homepage = 'https://finance.sina.com.cn/futures/quotes/AU0.shtml';

const HISTORY = path.join(config.paths.data, 'metals-history.json');
const PRICE_SERIES = path.join(config.paths.data, 'metals-daily-monthly.json');
const HEADERS = { referer: 'https://finance.sina.com.cn' };
const SERIES_TTL = 12 * 60 * 60 * 1000;

const CN_SERIES = [
  ['AU0', '黄金'], ['AG0', '白银'], ['CU0', '铜'], ['AL0', '铝'],
  ['ZN0', '锌'], ['PB0', '铅'], ['NI0', '镍'], ['SN0', '锡'],
];
const INTL_SERIES = [
  ['XAU', '黄金'], ['XAG', '白银'], ['CAD', '铜'], ['AHD', '铝'],
  ['ZSD', '锌'], ['PBD', '铅'], ['NID', '镍'], ['SND', '锡'],
];

/** 解析新浪日 K（var _X=([...]);），同时保留日收盘价并聚合月收盘价。 */
async function priceHistorySeries(code, market) {
  const endpoint =
    market === 'cn'
      ? 'InnerFuturesNewService.getDailyKLine'
      : 'GlobalFuturesService.getGlobalFuturesDailyKLine';
  const url =
    `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_${code}=/` +
    `${endpoint}?symbol=${code}`;
  const { text } = await fetchText(url, { headers: HEADERS, accept: 'text/javascript', timeoutMs: 30000 });
  const start = text.indexOf('([');
  const end = text.lastIndexOf('])');
  if (start < 0 || end < 0) return null;
  const rows = JSON.parse(text.slice(start + 1, end + 1));
  const byDay = new Map();
  for (const r of rows) {
    const date = r.d || r.date;
    const close = Number(r.c || r.close);
    if (!date || !Number.isFinite(close)) continue;
    byDay.set(date, close);
  }
  const dailyRows = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const byMonth = new Map();
  for (const [date, close] of dailyRows) {
    const month = date.slice(0, 7);
    const previous = byMonth.get(month);
    // 接口通常按日期升序，但这里显式比较日期，避免源顺序变化时误取当月首个交易日。
    if (!previous || date > previous.date) byMonth.set(month, { date, close });
  }
  return {
    daily: Object.fromEntries(dailyRows),
    monthly: Object.fromEntries(
      [...byMonth.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([month, point]) => [month, point.close]),
    ),
  };
}

async function fetchSeriesGroup(seriesList, market) {
  const out = {};
  // 小批量并发，既缩短首次抓取时间，也避免对公开接口形成突发压力。
  for (let i = 0; i < seriesList.length; i += 4) {
    const batch = seriesList.slice(i, i + 4);
    const results = await Promise.allSettled(
      batch.map(async ([code, name]) => [name, await priceHistorySeries(code, market)]),
    );
    for (const result of results) {
      if (result.status !== 'fulfilled' || !result.value[1]?.daily) continue;
      const [name, history] = result.value;
      out[name] = history;
    }
  }
  return out;
}

async function fetchPriceSeries() {
  const cached = await readJson(PRICE_SERIES, null);
  const data = cached?.data;
  const hasBothMarkets =
    Object.keys(data?.daily?.cn || {}).length > 0 &&
    Object.keys(data?.daily?.intl || {}).length > 0 &&
    Object.keys(data?.monthly?.cn || {}).length > 0 &&
    Object.keys(data?.monthly?.intl || {}).length > 0;
  if (hasBothMarkets && Date.now() - new Date(cached.fetchedAt).getTime() < SERIES_TTL) {
    return data;
  }
  const [cn, intl] = await Promise.all([
    fetchSeriesGroup(CN_SERIES, 'cn'),
    fetchSeriesGroup(INTL_SERIES, 'intl'),
  ]);
  if (Object.keys(cn).length === 0 && Object.keys(intl).length === 0) {
    throw new Error('金属日线解析失败');
  }
  const next = {
    daily: {
      cn: Object.fromEntries(Object.entries(cn).map(([name, history]) => [name, history.daily])),
      intl: Object.fromEntries(Object.entries(intl).map(([name, history]) => [name, history.daily])),
    },
    monthly: {
      cn: Object.fromEntries(Object.entries(cn).map(([name, history]) => [name, history.monthly])),
      intl: Object.fromEntries(Object.entries(intl).map(([name, history]) => [name, history.monthly])),
    },
    fetchedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(PRICE_SERIES, { fetchedAt: next.fetchedAt, data: next });
  return next;
}

/** 解析新浪行情文本为 {code: fields[]} */
function parseSina(text) {
  const out = {};
  for (const m of text.matchAll(/hq_str_(\w+)="([^"]*)"/g)) {
    out[m[1]] = m[2] ? m[2].split(',') : [];
  }
  return out;
}

const n = (v) => {
  const x = Number(v);
  return Number.isFinite(x) && x !== 0 ? x : null;
};

export async function fetchData() {
  // 上期所：金银 + 铜铝锌铅镍锡；伦敦：XAU/XAG + LME 六种基本金属
  const CN = [
    ['nf_AU0', '黄金', '元/克'],
    ['nf_AG0', '白银', '元/千克'],
    ['nf_CU0', '铜', '元/吨'],
    ['nf_AL0', '铝', '元/吨'],
    ['nf_ZN0', '锌', '元/吨'],
    ['nf_PB0', '铅', '元/吨'],
    ['nf_NI0', '镍', '元/吨'],
    ['nf_SN0', '锡', '元/吨'],
  ];
  const INTL = [
    ['hf_XAU', '黄金', '美元/盎司'],
    ['hf_XAG', '白银', '美元/盎司'],
    ['hf_CAD', '铜', '美元/吨'],
    ['hf_AHD', '铝', '美元/吨'],
    ['hf_ZSD', '锌', '美元/吨'],
    ['hf_PBD', '铅', '美元/吨'],
    ['hf_NID', '镍', '美元/吨'],
    ['hf_SND', '锡', '美元/吨'],
  ];
  const [cn, intl] = await Promise.all([
    fetchText('https://hq.sinajs.cn/list=' + CN.map(([c]) => c).join(','), { headers: HEADERS, accept: 'text/plain', timeoutMs: 15000 }),
    fetchText('https://hq.sinajs.cn/list=' + INTL.map(([c]) => c).join(','), { headers: HEADERS, accept: 'text/plain', timeoutMs: 15000 }),
  ]);
  const q = { ...parseSina(cn.text), ...parseSina(intl.text) };

  if (!q.nf_AU0?.[8] || !q.hf_XAU?.[0]) throw new Error('贵金属行情解析失败');

  const mk = (code, name, unit, market, kind) => {
    const f = q[code] || [];
    const price = kind === 'cn' ? n(f[8]) : n(f[0]);
    // 新浪外盘：字段 7 为昨收（金银的字段 1 与 7 相同）；内盘：字段 10 为昨收
    const prev = kind === 'cn' ? n(f[10]) : n(f[7]) ?? n(f[1]);
    if (price === null) return null;
    return {
      code,
      name,
      market,
      price,
      prev,
      changePct: prev ? Number((((price - prev) / prev) * 100).toFixed(2)) : null,
      unit,
      currency: kind === 'cn' ? 'CNY' : 'USD',
      time: kind === 'cn' ? f[17] || null : f[6] || null,
    };
  };

  const quotes = [
    ...CN.map(([code, name, unit]) => mk(code, name, unit, '上海期货交易所（主连）', 'cn')),
    ...INTL.map(([code, name, unit]) => mk(code, name, unit, '伦敦市场（美元）', 'hf')),
  ].filter(Boolean);

  // 累积采样（用于画走势）
  const history = (await readJson(HISTORY, [])) || [];
  const at = new Date().toISOString();
  const priceOf = (market, name) => quotes.find((x) => x.market.includes(market) && x.name === name)?.price ?? null;
  history.push({
    at,
    au: priceOf('上海', '黄金'),
    ag: priceOf('上海', '白银'),
    cu: priceOf('上海', '铜'),
    al: priceOf('上海', '铝'),
    ni: priceOf('上海', '镍'),
    xau: priceOf('伦敦', '黄金'),
    xag: priceOf('伦敦', '白银'),
    xcu: priceOf('伦敦', '铜'),
  });
  const trimmed = history.slice(-2000);
  await writeJsonAtomic(HISTORY, trimmed);

  let daily = null;
  let monthly = null;
  try {
    const series = await fetchPriceSeries();
    daily = {
      cn: series.daily.cn,
      intl: series.daily.intl,
      fetchedAt: series.fetchedAt,
    };
    monthly = {
      cn: series.monthly.cn,
      intl: series.monthly.intl,
      fetchedAt: series.fetchedAt,
    };
  } catch {
    // 历史行情失败不影响实时报价；模块会隐藏对应历史图。
  }

  return {
    quotes,
    history: trimmed,
    daily,
    monthly,
    meta: {
      homepage,
      url: 'https://hq.sinajs.cn/list=nf_AU0,nf_AG0,hf_XAU,hf_XAG',
      latencyMs: Math.max(cn.latencyMs, intl.latencyMs),
      fetchedAt: at,
      count: quotes.length,
      note: '上期所为主连合约（元/克、元/千克）；伦敦侧为 XAU/XAG 现货（美元/盎司）。LMEprecious 合约行情需交易所授权数据，公开接口不提供。',
    },
  };
}
