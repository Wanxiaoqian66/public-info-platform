import path from 'node:path';
import fs from 'node:fs/promises';
import { config } from '../config.js';
import { readJson, writeJsonAtomic } from '../lib/store.js';
import { fetchValuationSnapshot, fetchQuoteSnapshot, fetchKline, isChiNextCode } from './sources.js';

const MARKET_FILE = path.join(config.paths.data, 'market.json');
const QUOTE_TTL_TRADING_MS = 30 * 1000;
const QUOTE_TTL_CLOSED_MS = 10 * 60 * 1000;
const QUOTE_STALE_MS = 30 * 60 * 1000;
const UNIVERSE_TTL_MS = 6 * 60 * 60 * 1000;
const KLINE_TTL_MS = 60 * 1000;

const num = (value) => {
  if (value === null || value === undefined || value === '' || value === '-') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const round = (value, digits = 2) =>
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? null
    : Number(Number(value).toFixed(digits));

const toYi = (value, digits = 2) => (num(value) === null ? null : round(num(value) / 1e8, digits));

function chinaClock(now = new Date()) {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000);
}

function isTradingSession(now = new Date()) {
  const cn = chinaClock(now);
  const day = cn.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minutes = cn.getUTCHours() * 60 + cn.getUTCMinutes();
  return (minutes >= 9 * 60 + 15 && minutes <= 11 * 60 + 30) ||
    (minutes >= 13 * 60 && minutes <= 15 * 60);
}

function boardOf(code, market) {
  if (market === 'BJ') return '北交所';
  if (String(code).startsWith('688') || String(code).startsWith('689')) return '科创板';
  if (isChiNextCode(code)) return '创业板';
  if (market === 'SH') return '沪市主板';
  return '深市主板';
}

function marketOf(secucode, code) {
  const suffix = String(secucode || '').split('.').pop()?.toUpperCase();
  if (suffix === 'SH' || suffix === 'SZ' || suffix === 'BJ') return suffix;
  if (String(code).startsWith('6')) return 'SH';
  if (String(code).startsWith('8') || String(code).startsWith('4') || String(code).startsWith('920')) return 'BJ';
  return 'SZ';
}

function statusOf(row) {
  const price = num(row.f2);
  if (price === null || price <= 0) return 'suspended';
  const flag = Number(row.f292);
  if ([1, 2, 4].includes(flag)) return 'trading';
  return 'closed';
}

function normalizeQuote(row) {
  const code = String(row.f12 || '');
  if (!code) return null;
  const market = Number(row.f13) === 1 ? 'SH' : 'SZ';
  const turnover = num(row.f8);
  const volume = num(row.f5) ?? (turnover === 0 ? 0 : null);
  const amount = num(row.f6) ?? (turnover === 0 ? 0 : null);
  const tradeTime = num(row.f124);
  return {
    code,
    name: row.f14 || '',
    market,
    price: num(row.f2),
    changePct: num(row.f3),
    change: num(row.f4),
    volume,
    volumeShares: volume === null ? null : volume * 100,
    amount,
    amplitude: num(row.f7),
    turnover,
    pe: num(row.f9),
    volumeRatio: num(row.f10),
    change5mPct: num(row.f11),
    high: num(row.f15),
    low: num(row.f16),
    open: num(row.f17),
    prevClose: num(row.f18),
    marketCapYi: toYi(row.f20),
    floatCapYi: toYi(row.f21),
    speedPct: num(row.f22),
    pb: num(row.f23),
    change60dPct: num(row.f24),
    ytdChangePct: num(row.f25),
    listDate: num(row.f26),
    roe: num(row.f37),
    totalShares: num(row.f38),
    mainNetInflow: num(row.f62),
    industry: row.f100 || '',
    peTtm: num(row.f115),
    tradeTime: tradeTime ? new Date(tradeTime * 1000).toISOString() : null,
    status: statusOf(row),
  };
}

function normalizeValuation(row) {
  const code = String(row.SECURITY_CODE || '');
  if (!code) return null;
  const market = marketOf(row.SECUCODE, code);
  const changePct = num(row.CHANGE_RATE);
  const price = num(row.CLOSE_PRICE);
  return {
    code,
    name: row.SECURITY_NAME_ABBR || '',
    market,
    board: boardOf(code, market),
    industry: row.BOARD_NAME || '未分类',
    price,
    changePct,
    peTtm: num(row.PE_TTM),
    pb: num(row.PB_MRQ),
    marketCapYi: toYi(row.TOTAL_MARKET_CAP),
    floatCapYi: toYi(row.NOTLIMITED_MARKETCAP_A),
    totalShares: num(row.TOTAL_SHARES),
    floatShares: num(row.FREE_SHARES_A),
  };
}

const state = {
  universe: null,
  universeAt: null,
  tradeDate: null,
  quotes: null,
  quotesAt: null,
  quoteSource: null,
  quoteWarnings: [],
  quoteError: null,
  quoteRetryAt: null,
  loadingPromise: null,
  refreshingQuotes: false,
};

const klineCache = new Map();

function quoteIsFresh(at) {
  if (!at) return false;
  const ttl = isTradingSession() ? QUOTE_TTL_TRADING_MS : QUOTE_TTL_CLOSED_MS;
  return Date.now() - new Date(at).getTime() < ttl;
}

function buildRows() {
  if (!state.universe) return [];
  const quoteMap = state.quotes?.byCode || new Map();
  const rows = [];
  for (const base of state.universe) {
    if (isChiNextCode(base.code)) continue;
    const quote = quoteMap.get(base.code);
    const price = quote?.price ?? base.price;
    rows.push({
      code: base.code,
      secucode: `${base.code}.${base.market}`,
      name: quote?.name || base.name,
      market: base.market,
      board: base.board,
      industry: quote?.industry || base.industry || '未分类',
      price,
      prevClose: quote?.prevClose ?? null,
      open: quote?.open ?? null,
      high: quote?.high ?? null,
      low: quote?.low ?? null,
      change: quote?.change ?? null,
      changePct: quote?.changePct ?? base.changePct,
      amplitude: quote?.amplitude ?? null,
      volume: quote?.volume ?? null,
      volumeShares: quote?.volumeShares ?? null,
      amount: quote?.amount ?? null,
      turnover: quote?.turnover ?? null,
      volumeRatio: quote?.volumeRatio ?? null,
      pe: quote?.pe ?? null,
      peTtm: quote?.peTtm ?? base.peTtm,
      pb: quote?.pb ?? base.pb,
      roe: quote?.roe ?? null,
      marketCapYi: quote?.marketCapYi ?? base.marketCapYi,
      floatCapYi: quote?.floatCapYi ?? base.floatCapYi,
      totalShares: quote?.totalShares ?? base.totalShares,
      floatShares: base.floatShares ?? null,
      change60dPct: quote?.change60dPct ?? null,
      ytdChangePct: quote?.ytdChangePct ?? null,
      mainNetInflow: quote?.mainNetInflow ?? null,
      listDate: quote?.listDate ?? null,
      tradeTime: quote?.tradeTime ?? null,
      status: quote?.status ?? (price > 0 ? 'closed' : 'suspended'),
      intraday: Boolean(quote),
    });
  }
  return rows;
}

function computeStats(rows) {
  let advancers = 0;
  let decliners = 0;
  let unchanged = 0;
  let suspended = 0;
  let amount = 0;
  let amountCount = 0;
  let marketCap = 0;
  let marketCapCount = 0;
  for (const row of rows) {
    if (row.status === 'suspended') suspended += 1;
    if (row.changePct > 0) advancers += 1;
    else if (row.changePct < 0) decliners += 1;
    else if (row.changePct === 0) unchanged += 1;
    if (row.amount !== null) {
      amount += row.amount;
      amountCount += 1;
    }
    if (row.marketCapYi !== null) {
      marketCap += row.marketCapYi;
      marketCapCount += 1;
    }
  }
  return {
    total: rows.length,
    advancers,
    decliners,
    unchanged,
    suspended,
    totalAmountYi: amountCount ? round(amount / 1e8, 2) : null,
    totalMarketCapYi: marketCapCount ? round(marketCap, 2) : null,
    realtimeCoverage: rows.filter((row) => row.intraday).length,
  };
}

export function getStatus() {
  const rows = buildRows();
  return {
    status: state.universe ? (quoteIsFresh(state.quotesAt) ? 'ready' : 'stale') : 'loading',
    loaded: Boolean(state.universe),
    tradeDate: state.tradeDate,
    universeAt: state.universeAt,
    quoteAt: state.quotesAt,
    quoteSource: state.quoteSource,
    quoteError: state.quoteError,
    warnings: state.quoteWarnings,
    count: rows.length,
    trading: isTradingSession(),
    refreshing: state.refreshingQuotes,
    refreshAfterMs: isTradingSession() ? QUOTE_TTL_TRADING_MS : QUOTE_TTL_CLOSED_MS,
    stats: computeStats(rows),
  };
}

async function refreshUniverse({ force = false } = {}) {
  const age = state.universeAt ? Date.now() - new Date(state.universeAt).getTime() : Infinity;
  if (!force && state.universe && age < UNIVERSE_TTL_MS) return false;

  const result = await fetchValuationSnapshot();
  const rows = result.rows
    .map(normalizeValuation)
    .filter((row) => row && !isChiNextCode(row.code));
  if (rows.length < 1000) throw new Error(`全市场股票池异常：仅 ${rows.length} 只`);
  state.universe = rows;
  state.universeAt = new Date().toISOString();
  state.tradeDate = result.tradeDate;
  const payload = {
    generatedAt: state.universeAt,
    tradeDate: result.tradeDate,
    count: rows.length,
    source: '东方财富估值分析日报（RPT_VALUEANALYSIS_DET）',
    rows,
  };
  await writeJsonAtomic(MARKET_FILE, payload);
  console.log(`[market] A 股股票池已更新（不含创业板）：${rows.length} 只，交易日 ${result.tradeDate}`);
  return true;
}

async function refreshQuotes() {
  if (state.refreshingQuotes) return;
  state.refreshingQuotes = true;
  try {
    const result = await fetchQuoteSnapshot();
    const normalized = result.rows.map(normalizeQuote).filter(Boolean);
    if (normalized.length < 1000) throw new Error(`实时行情覆盖不足：${normalized.length} 只`);
    state.quotes = { rows: normalized, byCode: new Map(normalized.map((row) => [row.code, row])) };
    state.quotesAt = new Date().toISOString();
    const hostname = new URL(result.host).host;
    state.quoteSource = hostname.includes('push2test')
      ? '东方财富行情中心（备用入口）'
      : `东方财富行情（${hostname}）`;
    state.quoteError = null;
    state.quoteRetryAt = null;
    state.quoteWarnings = result.errors.length
      ? [`${result.errors.length} 个市场分片未返回，已用当日收盘数据补齐。`, ...result.errors.slice(0, 3)]
      : [];
    console.log(`[market] 实时行情已更新：${normalized.length} 只`);
  } catch (err) {
    state.quoteError = err.message;
    state.quoteRetryAt = Date.now() + 60 * 1000;
    const stale = state.quotesAt ? Date.now() - new Date(state.quotesAt).getTime() > QUOTE_STALE_MS : true;
    if (stale) {
      state.quotes = null;
      state.quotesAt = null;
      state.quoteSource = '东方财富估值分析日报（收盘快照）';
    }
    state.quoteWarnings = [
      `东方财富实时行情暂不可用（${err.message}），当前展示最近交易日收盘数据；单股历史 K 线不受影响。`,
    ];
    console.warn(`[market] 实时行情刷新失败：${err.message}`);
  } finally {
    state.refreshingQuotes = false;
  }
}

async function ensureReady({ forceUniverse = false, forceQuotes = false } = {}) {
  if (state.loadingPromise) return state.loadingPromise;
  state.loadingPromise = (async () => {
    await refreshUniverse({ force: forceUniverse });
    const retryBlocked = !forceQuotes && state.quoteRetryAt && Date.now() < state.quoteRetryAt;
    if (!retryBlocked && (forceQuotes || !quoteIsFresh(state.quotesAt))) await refreshQuotes();
  })().finally(() => {
    state.loadingPromise = null;
  });
  return state.loadingPromise;
}

export const marketService = {
  getStatus,
  async load() {
    const cached = await readJson(MARKET_FILE, null);
    if (cached?.rows?.length) {
      state.universe = cached.rows;
      state.universeAt = cached.generatedAt;
      state.tradeDate = cached.tradeDate;
      console.log(`[market] 载入缓存股票池：${cached.rows.length} 只（交易日 ${cached.tradeDate}）`);
      return { loaded: true, count: cached.rows.length, tradeDate: cached.tradeDate };
    }
    return { loaded: false };
  },
  async ensureReady(opts) {
    await ensureReady(opts);
    return getStatus();
  },
  getRows() {
    return buildRows();
  },
  getMeta() {
    const rows = buildRows();
    return {
      tradeDate: state.tradeDate,
      universeAt: state.universeAt,
      quoteAt: state.quotesAt,
      quoteSource: state.quoteSource,
      quoteError: state.quoteError,
      warnings: state.quoteWarnings,
      trading: isTradingSession(),
      refreshAfterMs: isTradingSession() ? QUOTE_TTL_TRADING_MS : QUOTE_TTL_CLOSED_MS,
      stats: computeStats(rows),
      sourceNotes: [
        '股票池与收盘价：东方财富数据中心「估值分析」日报，覆盖沪深主板、科创板与北交所 A 股，不接入创业板。',
        '盘中价格、开高低、成交量/额、换手率、量比：东方财富行情中心。',
        '历史 K 线：优先东方财富历史行情接口，支持前复权、不复权、后复权；短时限流时自动切换备用公开源并在图上标注。',
      ],
    };
  },
  async getKline({ code, market, period, adjust, limit }) {
    const key = [code, market, period, adjust, limit].join('|');
    const cached = klineCache.get(key);
    if (cached && Date.now() - cached.at < KLINE_TTL_MS) return cached.value;
    const value = await fetchKline({ code, market, period, adjust, limit });
    klineCache.set(key, { at: Date.now(), value });
    if (klineCache.size > 240) {
      const oldest = [...klineCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 80);
      for (const [entryKey] of oldest) klineCache.delete(entryKey);
    }
    return value;
  },
  async fileExists() {
    try {
      await fs.access(MARKET_FILE);
      return true;
    } catch {
      return false;
    }
  },
};
