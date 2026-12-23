import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config, USER_AGENT } from '../config.js';
import { fetchText } from '../lib/fetch-json.js';
import { mapLimit } from '../lib/concurrency.js';

const execFileAsync = promisify(execFile);
const DATACENTER = 'https://datacenter-web.eastmoney.com/api/data/v1/get';
const KLINE_HOSTS = [
  'https://push2his.eastmoney.com',
  'https://46.push2his.eastmoney.com',
  'https://48.push2his.eastmoney.com',
];
const QUOTE_HOSTS = [
  'https://push2test.eastmoney.com',
  'https://push2.eastmoney.com',
  'https://push2delay.eastmoney.com',
  'https://82.push2.eastmoney.com',
];
const QUOTE_HEADERS = {
  referer: 'https://quote.eastmoney.com/center/gridlist.html',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
};
let klineRetryAt = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const num = (value) => {
  if (value === null || value === undefined || value === '' || value === '-') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
export const isChiNextCode = (code) => /^30\d/.test(String(code));

/**
 * 东方财富的 push2 行情域会对非浏览器 TLS 指纹或短时间密集请求直接断开连接。
 * 先走 Node fetch；失败时用 Windows/macOS/Linux 自带的 curl 再试一次。
 * 不经过 shell，URL 与请求头均作为独立参数传入。
 */
async function curlJson(url, headers = {}, timeoutMs = 30000) {
  const args = [
    '-4',
    '-sS',
    '--max-time',
    String(Math.max(5, Math.round(timeoutMs / 1000))),
    '-A',
    headers['user-agent'] || USER_AGENT,
  ];
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'user-agent') continue;
    args.push('-H', `${key}: ${value}`);
  }
  args.push(url);

  const command = process.platform === 'win32' ? 'curl.exe' : 'curl';
  const { stdout } = await execFileAsync(command, args, {
    timeout: timeoutMs + 5000,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  const text = String(stdout || '').trim();
  if (!text) throw new Error('curl 返回空内容');
  return JSON.parse(text);
}

async function getJson(url, headers = {}, { retries = 2, timeoutMs = 20000, allowCurl = true } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const { text } = await fetchText(url, {
        headers,
        timeoutMs: Math.max(config.request.timeoutMs, timeoutMs),
        retries: 0,
      });
      const json = JSON.parse(text);
      if (json?.success === false && json?.code !== 9201) {
        throw new Error(json.message || `东方财富返回错误 ${json.code || ''}`.trim());
      }
      return json;
    } catch (err) {
      lastError = err;
      if (allowCurl && attempt === 0) {
        try {
          return await curlJson(url, headers, timeoutMs);
        } catch (curlError) {
          lastError = new Error(`${err.message}; curl: ${curlError.message}`);
        }
      }
      if (attempt < retries) await sleep(500 * (attempt + 1));
    }
  }
  throw lastError || new Error('东方财富请求失败');
}

function datacenterUrl(params) {
  const search = new URLSearchParams({
    source: 'WEB',
    client: 'WEB',
    ...params,
  });
  return `${DATACENTER}?${search}`;
}

const VALUATION_COLUMNS = [
  'SECURITY_CODE',
  'SECUCODE',
  'SECURITY_NAME_ABBR',
  'TRADE_MARKET',
  'BOARD_NAME',
  'CLOSE_PRICE',
  'CHANGE_RATE',
  'TOTAL_MARKET_CAP',
  'NOTLIMITED_MARKETCAP_A',
  'TOTAL_SHARES',
  'FREE_SHARES_A',
  'PE_TTM',
  'PB_MRQ',
  'TRADE_DATE',
].join(',');

export async function fetchLatestTradeDate() {
  const url = datacenterUrl({
    reportName: 'RPT_VALUEANALYSIS_DET',
    columns: 'TRADE_DATE',
    pageSize: '1',
    pageNumber: '1',
    sortColumns: 'TRADE_DATE',
    sortTypes: '-1',
  });
  const json = await getJson(url, { referer: 'https://data.eastmoney.com/' });
  const raw = json?.result?.data?.[0]?.TRADE_DATE;
  return raw ? String(raw).slice(0, 10) : null;
}

/** 东方财富「估值分析」日报：作为股票池与收盘兜底，返回后剔除创业板。 */
export async function fetchValuationSnapshot({ tradeDate, onProgress } = {}) {
  const date = tradeDate || (await fetchLatestTradeDate());
  if (!date) throw new Error('无法取得东方财富最新交易日');

  const pageSize = 6000;
  const firstUrl = datacenterUrl({
    reportName: 'RPT_VALUEANALYSIS_DET',
    columns: VALUATION_COLUMNS,
    pageSize: String(pageSize),
    pageNumber: '1',
    sortColumns: 'SECURITY_CODE',
    sortTypes: '1',
    filter: `(TRADE_DATE='${date}')`,
  });
  const first = await getJson(firstUrl, { referer: 'https://data.eastmoney.com/' }, { timeoutMs: 30000 });
  if (!first?.result?.data?.length) {
    throw new Error(`东方财富 ${date} 估值日报没有返回数据`);
  }

  const rows = [...first.result.data];
  const pages = Math.max(1, Number(first.result.pages) || 1);
  if (pages > 1) {
    const rest = Array.from({ length: pages - 1 }, (_, index) => index + 2);
    await mapLimit(rest, 3, async (page) => {
      const url = datacenterUrl({
        reportName: 'RPT_VALUEANALYSIS_DET',
        columns: VALUATION_COLUMNS,
        pageSize: String(pageSize),
        pageNumber: String(page),
        sortColumns: 'SECURITY_CODE',
        sortTypes: '1',
        filter: `(TRADE_DATE='${date}')`,
      });
      const json = await getJson(url, { referer: 'https://data.eastmoney.com/' }, { timeoutMs: 30000 });
      rows.push(...(json?.result?.data || []));
      onProgress?.(rows.length, Number(first.result.count) || rows.length);
    });
  }

  return {
    tradeDate: date,
    rows: rows.filter((row) => !isChiNextCode(row.SECURITY_CODE)),
    pages,
    expected: Number(first.result.count) || rows.length,
  };
}

/**
 * 沪深主板、科创板与北交所 A 股实时行情（不抓取创业板）。
 * 东方财富把「全 A」合并查询截断在 4,500 条，因此按市场分片抓取，再按代码去重。
 */
export const QUOTE_SEGMENTS = [
  { key: 'sh-main', board: '沪市主板', fs: 'm:1+t:2' },
  { key: 'star', board: '科创板', fs: 'm:1+t:23' },
  { key: 'sz-main', board: '深市主板', fs: 'm:0+t:6' },
  { key: 'bse', board: '北交所', fs: 'm:0+t:81+s:2048' },
];

export const QUOTE_FIELDS = [
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
  'f13',
  'f14',
  'f15',
  'f16',
  'f17',
  'f18',
  'f20',
  'f21',
  'f22',
  'f23',
  'f24',
  'f25',
  'f26',
  'f37',
  'f38',
  'f62',
  'f100',
  'f115',
  'f124',
  'f292',
].join(',');

async function fetchQuoteSegment(segment, host, { pageSize = 2000, onProgress } = {}) {
  const build = (page) =>
    `${host}/api/qt/clist/get?pn=${page}&pz=${pageSize}&po=1&np=1&fltt=2&invt=2&fid=f20` +
    `&fs=${encodeURIComponent(segment.fs)}&fields=${QUOTE_FIELDS}&ut=fa5fd1943c7b386f172d6893dbfba10b` +
    '&dect=1&wbp2u=%7C0%7C0%7C0%7Cweb';

  const first = await getJson(build(1), QUOTE_HEADERS, { retries: 1, timeoutMs: 12000 });
  if (!first?.data?.diff?.length) throw new Error(`${segment.board} 行情为空`);

  const total = Number(first.data.total) || first.data.diff.length;
  const rows = [...first.data.diff];
  const pageCount = Math.ceil(total / pageSize);
  if (pageCount > 1) {
    const pages = Array.from({ length: pageCount - 1 }, (_, index) => index + 2);
    await mapLimit(pages, 2, async (page) => {
      const json = await getJson(build(page), QUOTE_HEADERS, { retries: 1, timeoutMs: 12000 });
      if (json?.data?.diff?.length) rows.push(...json.data.diff);
      onProgress?.(rows.length, total);
    });
  }
  return { rows, total };
}

export async function fetchQuoteSnapshot({ onProgress } = {}) {
  const errors = [];
  const byCode = new Map();
  let host = null;

  for (const marketHost of QUOTE_HOSTS) {
    for (const segment of QUOTE_SEGMENTS) {
      try {
        const result = await fetchQuoteSegment(segment, marketHost, { onProgress });
        host = marketHost;
        for (const row of result.rows) {
          if (row?.f12) byCode.set(String(row.f12), row);
        }
      } catch (err) {
        errors.push(`${segment.board}：${err.message}`);
      }
      await sleep(160);
    }
    if (byCode.size > 0) break;
  }

  if (byCode.size === 0) {
    throw new Error(errors[0] || '东方财富实时行情不可用');
  }
  return { rows: [...byCode.values()], host, errors };
}

export const PERIODS = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '60m': 60,
  day: 101,
  week: 102,
  month: 103,
};

export const ADJUSTMENTS = {
  none: 0,
  qfq: 1,
  hfq: 2,
};

function secidFor(code, market) {
  const suffix = String(market || '').toUpperCase();
  if (suffix === 'SH') return `1.${code}`;
  if (suffix === 'SZ' || suffix === 'BJ') return `0.${code}`;
  return `${String(code).startsWith('6') ? '1' : '0'}.${code}`;
}

function tencentSymbol(code, market) {
  const suffix = String(market || '').toUpperCase();
  if (suffix === 'SH' || String(code).startsWith('6')) return `sh${code}`;
  if (suffix === 'BJ' || String(code).startsWith('8') || String(code).startsWith('4') || String(code).startsWith('920')) {
    return `bj${code}`;
  }
  return `sz${code}`;
}

function normalizeTencentDate(value) {
  const raw = String(value || '');
  if (/^\d{12}$/.test(raw)) {
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)} ${raw.slice(8, 10)}:${raw.slice(10, 12)}`;
  }
  if (/^\d{14}$/.test(raw)) {
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)} ${raw.slice(8, 10)}:${raw.slice(10, 12)}`;
  }
  return raw;
}

const THS_LINE_CODES = {
  day: { none: '00', qfq: '01', hfq: '02' },
  week: { none: '10', qfq: '11', hfq: '12' },
  month: { none: '20', qfq: '21', hfq: '22' },
  '1m': { none: '60', qfq: '61', hfq: '62' },
  '30m': { none: '40', qfq: '41', hfq: '42' },
  '60m': { none: '50', qfq: '51', hfq: '52' },
};

function normalizeThsDate(value) {
  const raw = String(value || '');
  if (/^\d{8}$/.test(raw)) return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  if (/^\d{12}$/.test(raw)) {
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)} ${raw.slice(8, 10)}:${raw.slice(10, 12)}`;
  }
  if (/^\d{14}$/.test(raw)) {
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)} ${raw.slice(8, 10)}:${raw.slice(10, 12)}`;
  }
  return raw;
}

function parseThsJsonp(text) {
  const start = text.indexOf('(');
  const end = text.lastIndexOf(')');
  if (start < 0 || end <= start) throw new Error('同花顺返回内容不是合法 JSONP');
  return JSON.parse(text.slice(start + 1, end));
}

async function fetchThsPayload(symbol, lineCode, suffix = 'last') {
  const url = `https://d.10jqka.com.cn/v6/line/${symbol}/${lineCode}/${suffix}.js`;
  const { text } = await fetchText(url, {
    headers: {
      referer: 'https://stockpage.10jqka.com.cn/',
      'user-agent': QUOTE_HEADERS['user-agent'],
    },
    timeoutMs: 15000,
    retries: 2,
  });
  return parseThsJsonp(text);
}

function parseThsRows(payload) {
  const rows = String(payload?.data || '')
    .split(';')
    .map((line) => {
      const parts = line.split(',');
      if (parts.length < 8) return null;
      return {
        date: normalizeThsDate(parts[0]),
        open: num(parts[1]),
        high: num(parts[2]),
        low: num(parts[3]),
        close: num(parts[4]),
        volume: num(parts[5]),
        volumeShares: num(parts[5]),
        amount: num(parts[6]),
        turnover: num(parts[7]),
      };
    })
    .filter(Boolean);
  const byDate = new Map();
  for (const row of rows) byDate.set(row.date, row);
  return [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function finalizeKlineRows(rows) {
  let previous = null;
  return rows.map((row) => {
    const change = previous && row.close !== null ? row.close - previous : null;
    const changePct = previous && row.close !== null ? (change / previous) * 100 : null;
    const amplitude =
      previous && row.high !== null && row.low !== null ? ((row.high - row.low) / previous) * 100 : null;
    previous = row.close ?? previous;
    return { ...row, change, changePct, amplitude };
  });
}

function aggregateMinuteBars(rows, minutes) {
  const byDay = new Map();
  for (const row of rows) {
    const day = String(row.date).slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(row);
  }
  const out = [];
  for (const dayRows of byDay.values()) {
    for (let index = 0; index < dayRows.length; index += minutes) {
      const chunk = dayRows.slice(index, index + minutes);
      if (!chunk.length) continue;
      out.push({
        date: chunk[chunk.length - 1].date,
        open: chunk[0].open,
        high: Math.max(...chunk.map((row) => row.high).filter(Number.isFinite)),
        low: Math.min(...chunk.map((row) => row.low).filter(Number.isFinite)),
        close: chunk[chunk.length - 1].close,
        volume: chunk.reduce((sum, row) => sum + (row.volume || 0), 0),
        volumeShares: chunk.reduce((sum, row) => sum + (row.volumeShares || 0), 0),
        amount: chunk.reduce((sum, row) => sum + (row.amount || 0), 0),
        turnover: chunk.reduce((sum, row) => sum + (row.turnover || 0), 0),
      });
    }
  }
  return out;
}

/** 备用 K 线：同花顺公开历史行情，日/周/月/分钟均带真实成交额与换手率。 */
async function fetchThsKline({ code, market, period = 'day', adjust = 'qfq', limit = 500 }) {
  const symbol = `hs_${code}`;
  const directPeriod =
    period === '60m'
      ? '30m'
      : ['day', 'week', 'month', '1m', '30m'].includes(period)
        ? period
        : '1m';
  const lineCode = THS_LINE_CODES[directPeriod]?.[adjust] || THS_LINE_CODES[directPeriod]?.qfq;
  if (!lineCode) throw new Error('同花顺备用源不支持该周期');

  let rows = [];
  let name = '';
  if (directPeriod === 'day') {
    const year = new Date().getFullYear();
    const yearCount = Math.min(12, Math.max(1, Math.ceil(limit / 240) + 1));
    const years = Array.from({ length: yearCount }, (_, index) => year - index);
    const payloads = await Promise.all(years.map((yearValue) => fetchThsPayload(symbol, lineCode, String(yearValue))));
    name = payloads.find((payload) => payload?.name)?.name || '';
    for (const payload of payloads) rows.push(...parseThsRows(payload));
  } else if (['1m', '30m', '60m'].includes(directPeriod)) {
    const year = new Date().getFullYear();
    const yearCount =
      directPeriod === '1m' ? 1 : Math.min(3, Math.max(1, Math.ceil(limit / 700) + 1));
    const years = Array.from({ length: yearCount }, (_, index) => year - index);
    try {
      const payloads = await Promise.all(
        years.map((yearValue) => fetchThsPayload(symbol, lineCode, String(yearValue))),
      );
      name = payloads.find((payload) => payload?.name)?.name || '';
      for (const payload of payloads) rows.push(...parseThsRows(payload));
    } catch {
      const payload = await fetchThsPayload(symbol, lineCode, 'last');
      name = payload?.name || '';
      rows = parseThsRows(payload);
    }
  } else {
    const payload = await fetchThsPayload(symbol, lineCode, 'last');
    name = payload?.name || '';
    rows = parseThsRows(payload);
  }

  rows = [...new Map(rows.map((row) => [row.date, row])).values()].sort((a, b) =>
    String(a.date).localeCompare(String(b.date)),
  );
  if (period === '5m' || period === '15m') {
    rows = aggregateMinuteBars(rows, period === '5m' ? 5 : 15);
  } else if (period === '60m') {
    rows = aggregateMinuteBars(rows, 2);
  }
  rows = finalizeKlineRows(rows).slice(-limit);
  if (!rows.length) throw new Error('同花顺备用 K 线没有返回数据');

  return {
    code: String(code),
    market: market || (String(code).startsWith('6') ? 'SH' : 'SZ'),
    name,
    period,
    adjust,
    preClose: rows.length > 1 ? rows[rows.length - 2].close : null,
    rows,
    source: '同花顺行情（备用）',
  };
}

/**
 * 备用 K 线：东方财富正式历史行情域短时限流时，用腾讯公开行情补齐。
 * 返回值始终标明 source，页面会显示当前图表的数据来源。
 */
async function fetchTencentKline({ code, market, period = 'day', adjust = 'qfq', limit = 500 }) {
  const symbol = tencentSymbol(code, market);
  const minute = /^(\d+)m$/.exec(period);
  let url;
  let field;
  if (minute) {
    url = `https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${symbol},m${minute[1]},,${Math.min(1000, limit)}`;
    field = `m${minute[1]}`;
  } else {
    const periodKey = PERIODS[period] === PERIODS.week ? 'week' : PERIODS[period] === PERIODS.month ? 'month' : 'day';
    const adjustKey = adjust === 'qfq' ? 'qfq' : adjust === 'hfq' ? 'hfq' : '';
    url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},${periodKey},,,${Math.min(1000, limit)},${adjustKey}`;
    field = `${adjustKey}${periodKey}`;
  }

  const json = await getJson(url, { referer: 'https://gu.qq.com/', 'user-agent': QUOTE_HEADERS['user-agent'] }, {
    retries: 2,
    timeoutMs: 15000,
    allowCurl: false,
  });
  const stock = json?.data?.[symbol];
  let raw = stock?.[field];
  if (!raw?.length) {
    // 不复权日线在腾讯接口里可能直接叫 day / week / month
    raw = stock?.[field.replace(/^(qfq|hfq)/, '')];
  }
  if (!raw?.length) throw new Error('备用 K 线源没有返回数据');

  let previous = null;
  const rows = raw.map((item) => {
    const close = num(item[2]);
    const open = num(item[1]);
    const high = num(item[3]);
    const low = num(item[4]);
    const volume = num(item[5]);
    const change = previous && close !== null ? close - previous : null;
    const changePct = previous && close !== null ? (change / previous) * 100 : null;
    const amplitude = previous && high !== null && low !== null ? ((high - low) / previous) * 100 : null;
    previous = close ?? previous;
    return {
      date: normalizeTencentDate(item[0]),
      open,
      close,
      high,
      low,
      volume,
      volumeShares: volume === null ? null : volume * 100,
      amount: num(item[6]),
      amplitude,
      changePct,
      change,
      turnover: null,
    };
  });
  return {
    code: String(code),
    market: market || (String(code).startsWith('6') ? 'SH' : 'SZ'),
    name: stock?.qt?.[symbol]?.[1] || '',
    period,
    adjust,
    preClose: num(stock?.prec),
    rows,
    source: '腾讯行情（备用）',
  };
}

/** 单股 K 线：日/周/月及 1–60 分钟，支持不复权、前复权、后复权。 */
export async function fetchKline({ code, market, period = 'day', adjust = 'qfq', limit = 500 }) {
  if (!/^\d{6}$/.test(String(code))) throw new Error('股票代码应为 6 位数字');
  if (isChiNextCode(code)) throw new Error('创业板数据已按要求关闭');
  const klt = PERIODS[period] ?? PERIODS.day;
  const fqt = ADJUSTMENTS[adjust] ?? ADJUSTMENTS.qfq;
  const safeLimit = Math.max(30, Math.min(10000, Number(limit) || 500));
  const params = new URLSearchParams({
    secid: secidFor(code, market),
    fields1: 'f1,f2,f3,f4,f5,f6',
    fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    klt: String(klt),
    fqt: String(fqt),
    beg: '0',
    end: '20500101',
    lmt: String(safeLimit),
  });

  let lastError = null;
  if (Date.now() >= klineRetryAt) {
    for (const host of KLINE_HOSTS) {
      try {
        const json = await getJson(`${host}/api/qt/stock/kline/get?${params}`, QUOTE_HEADERS, {
          retries: 0,
          timeoutMs: 8000,
          allowCurl: false,
        });
        if (!json?.data?.klines) throw new Error(json?.data?.name ? '没有 K 线数据' : 'K 线接口无数据');
        const rows = json.data.klines
          .map((line) => {
            const parts = String(line).split(',');
            if (parts.length < 11) return null;
            return {
              date: parts[0],
              open: num(parts[1]),
              close: num(parts[2]),
              high: num(parts[3]),
              low: num(parts[4]),
              volume: num(parts[5]),
              volumeShares: num(parts[5]) === null ? null : num(parts[5]) * 100,
              amount: num(parts[6]),
              amplitude: num(parts[7]),
              changePct: num(parts[8]),
              change: num(parts[9]),
              turnover: num(parts[10]),
            };
          })
          .filter(Boolean)
          .slice(-safeLimit);
        klineRetryAt = 0;
        return {
          code: String(code),
          market: json.data.market === 1 ? 'SH' : market || 'SZ',
          name: json.data.name || '',
          period,
          adjust,
          preClose: num(json.data.preKPrice),
          rows,
          source: '东方财富历史行情',
        };
      } catch (err) {
        lastError = err;
      }
    }
    klineRetryAt = Date.now() + 60 * 1000;
  }
  try {
    const fallback = await fetchThsKline({ code, market, period, adjust, limit: safeLimit });
    fallback.fallbackReason = lastError?.message || '东方财富 K 线接口处于短时限流冷却期';
    return fallback;
  } catch (thsError) {
    try {
      const fallback = await fetchTencentKline({ code, market, period, adjust, limit: safeLimit });
      fallback.fallbackReason = `${lastError?.message || '东方财富请求失败'}；同花顺：${thsError.message}`;
      return fallback;
    } catch (tencentError) {
      throw new Error(
        `东方财富 K 线接口不可用（${lastError?.message || '请求失败'}）；` +
          `同花顺备用源不可用（${thsError.message}）；腾讯备用源不可用（${tencentError.message}）`,
      );
    }
  }
}
