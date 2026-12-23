import { config } from '../config.js';
import { fetchJson } from '../lib/fetch-json.js';
import { mapLimit } from '../lib/concurrency.js';

const DATACENTER = 'https://datacenter-web.eastmoney.com/api/data/v1/get';
/** push2 行情接口有多个等价入口，主站被限流时依次降级 */
const QUOTE_HOSTS = [
  'https://push2test.eastmoney.com',
  'https://push2.eastmoney.com',
  'https://push2delay.eastmoney.com',
  'https://82.push2.eastmoney.com',
  'https://1.push2.eastmoney.com',
];

const CENTER_HEADERS = { referer: 'https://data.eastmoney.com/' };
const QUOTE_HEADERS = { referer: 'https://quote.eastmoney.com/' };

// 东方财富把合并查询截断在 4,500 条；按市场分片查询，不包含创业板。
export const A_SHARE_SEGMENTS = [
  { key: 'sh-main', fs: 'm:1+t:2' },
  { key: 'star', fs: 'm:1+t:23' },
  { key: 'sz-main', fs: 'm:0+t:6' },
  { key: 'bse', fs: 'm:0+t:81+s:2048' },
];
export const A_SHARE_FS = A_SHARE_SEGMENTS.map((segment) => segment.fs).join(',');

export const LIST_FIELDS = [
  'f12', // 代码
  'f14', // 名称
  'f2', // 最新价
  'f9', // 市盈率（动态）
  'f20', // 总市值
  'f21', // 流通市值
  'f23', // 市净率
  'f26', // 上市日期
  'f37', // 净资产收益率
  'f38', // 总股本
  'f100', // 行业
  'f112', // 每股收益
  'f113', // 每股净资产
].join(',');

async function getJson(url, headers, timeoutMs = 25000) {
  const { json } = await fetchJson(url, {
    headers,
    timeoutMs: Math.max(config.request.timeoutMs, timeoutMs),
    retries: 2,
  });
  return json;
}

async function fetchQuoteSegment(segment, host, onProgress) {
  const pageSize = 2000;
  const build = (page) =>
    `${host}/api/qt/clist/get?pn=${page}&pz=${pageSize}&po=1&np=1&fltt=2&invt=2&fid=f20` +
    `&fs=${encodeURIComponent(segment.fs)}&fields=${LIST_FIELDS}`;
  const first = await getJson(build(1), QUOTE_HEADERS);
  const total = Number(first?.data?.total) || 0;
  const rows = [...(first?.data?.diff || [])];
  const pages = Math.ceil(total / pageSize);
  if (pages > 1) {
    const rest = Array.from({ length: pages - 1 }, (_, index) => index + 2);
    await mapLimit(rest, 2, async (page) => {
      const json = await getJson(build(page), QUOTE_HEADERS);
      rows.push(...(json?.data?.diff || []));
    });
  }
  if (!rows.length) throw new Error(`${segment.key} 行情为空`);
  onProgress?.();
  return rows;
}

/** A 股行情列表：按四个市场分片抓取（不含创业板），合并后按代码去重 */
export async function fetchStockList({ onProgress, hostIndex = 0 } = {}) {
  const host = QUOTE_HOSTS[hostIndex] || QUOTE_HOSTS[0];
  let done = 0;
  const chunks = await mapLimit(A_SHARE_SEGMENTS, 2, async (segment) => {
    const rows = await fetchQuoteSegment(segment, host, () => {
      done += 1;
      onProgress?.(done, A_SHARE_SEGMENTS.length);
    });
    return rows;
  });
  const failedIndex = chunks.findIndex((rows) => !rows?.length);
  if (failedIndex >= 0) {
    throw new Error(`${A_SHARE_SEGMENTS[failedIndex].key} 分片请求失败`);
  }

  const byCode = new Map();
  for (const rows of chunks) {
    for (const row of rows || []) {
      if (row?.f12) byCode.set(String(row.f12), row);
    }
  }
  const rows = [...byCode.values()];
  if (!rows.length) throw new Error('所有市场分片均未返回行情');
  return { rows, total: rows.length, host };
}

/** 备用行情源：腾讯行情（GBK 编码，批量返回价格 / 市值 / PE / PB） */
export async function fetchTencentQuotes(codes, { onProgress, batchSize = 120, concurrency = 5 } = {}) {
  const decoder = new TextDecoder('gbk');
  const prefix = (code) =>
    code.startsWith('6') ? 'sh' : code.startsWith('4') || code.startsWith('8') || code.startsWith('9') ? 'bj' : 'sz';
  const batches = [];
  for (let i = 0; i < codes.length; i += batchSize) batches.push(codes.slice(i, i + batchSize));

  const quotes = new Map();
  let done = 0;
  await mapLimit(batches, concurrency, async (batch) => {
    const url = `https://qt.gtimg.cn/q=${batch.map((c) => prefix(c) + c).join(',')}`;
    const res = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://gu.qq.com/' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`腾讯行情 HTTP ${res.status}`);
    const text = decoder.decode(Buffer.from(await res.arrayBuffer()));
    for (const line of text.split('\n')) {
      const start = line.indexOf('"');
      const end = line.lastIndexOf('"');
      if (start < 0 || end <= start) continue;
      const f = line.slice(start + 1, end).split('~');
      if (f.length < 47) continue;
      const price = Number(f[3]);
      if (!Number.isFinite(price) || price <= 0) continue;
      quotes.set(f[2], {
        name: f[1],
        price,
        marketCapYi: Number(f[45]) || null,
        floatCapYi: Number(f[44]) || null,
        pe: Number(f[39]) || null,
        pb: Number(f[46]) || null,
      });
    }
    done += 1;
    onProgress?.(done, batches.length);
  });

  return quotes;
}

/** 数据中心报表分页抓取（每页上限 500 条） */
async function pageDatacenter({
  reportName,
  columns = 'ALL',
  filter,
  sortColumns = 'REPORT_DATE',
  sortTypes = '-1',
  maxPages = 90,
  concurrency = 6,
  onProgress,
}) {
  const build = (page) =>
    `${DATACENTER}?reportName=${reportName}&columns=${columns}&pageSize=500&pageNumber=${page}` +
    `&sortColumns=${sortColumns}&sortTypes=${sortTypes}` +
    `${filter ? `&filter=${encodeURIComponent(filter)}` : ''}&source=WEB&client=WEB`;

  const first = await getJson(build(1), CENTER_HEADERS);
  const totalPages = Math.min(first?.result?.pages || 0, maxPages);
  const rows = [...(first?.result?.data || [])];
  let done = 1;
  onProgress?.(done, totalPages);

  const pages = Array.from({ length: Math.max(0, totalPages - 1) }, (_, i) => i + 2);
  await mapLimit(pages, concurrency, async (page) => {
    const json = await getJson(build(page), CENTER_HEADERS);
    rows.push(...(json?.result?.data || []));
    done += 1;
    onProgress?.(done, totalPages);
  });

  return { rows, total: first?.result?.count || rows.length, pages: totalPages };
}

/** 分红送配明细（按报告期过滤，含每股派息） */
export function fetchDividends(fromDate, { onProgress } = {}) {
  return pageDatacenter({
    reportName: 'RPT_SHAREBONUS_DET',
    columns: 'SECURITY_CODE,SECURITY_NAME_ABBR,REPORT_DATE,EX_DIVIDEND_DATE,PLAN_NOTICE_DATE,PRETAX_BONUS_RMB,BONUS_RATIO,IT_RATIO,ASSIGN_PROGRESS',
    filter: `(REPORT_DATE>='${fromDate}')`,
    sortColumns: 'REPORT_DATE',
    sortTypes: '-1',
    onProgress,
  });
}

/** 财务报表（现金流量表 / 利润表），按报告期取某一年的年报 */
export function fetchFinancials(reportName, reportDate, { columns = 'ALL', onProgress } = {}) {
  return pageDatacenter({
    reportName,
    columns,
    filter: `(REPORT_DATE='${reportDate}')`,
    sortColumns: 'SECURITY_CODE',
    sortTypes: '1',
    onProgress,
  });
}

export const REPORTS = {
  cashflow: 'RPT_DMSK_FN_CASHFLOW',
  income: 'RPT_DMSK_FN_INCOME',
  mainFinance: 'RPT_F10_FINANCE_MAINFINADATA',
};
