import { config } from '../config.js';
import { fetchText } from '../lib/fetch-json.js';

export const id = 'mof-fiscal';
export const name = '财政部国库司 · 全国财政收支情况';
export const homepage = 'https://gks.mof.gov.cn/tongjishuju/';

/** 慢速站点：抓取一次缓存 12 小时，避免每次巡检都重新爬取 */
export const cacheTtlMs = 12 * 60 * 60 * 1000;

const LIST_BASE = 'https://gks.mof.gov.cn/tongjishuju/';
const MAX_LIST_PAGES = 16;
const CONCURRENCY = 4;
const MIN_YEAR = 2015; // 2014 年及以前文章口径与版式差异较大，且期次不完整

const round = (v, d = 1) => (v === null || v === undefined ? null : Number(v.toFixed(d)));

/** 去掉标签时不插入空格，避免数字被标签拆开后错位（如 149699 被写成 "14969 9"） */
function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;|\u3000/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t\r\n]+/g, ' ');
}

/** 从标题解析年份与「年初至当月」的累计月份 */
function parseTitle(title) {
  let m;
  if ((m = title.match(/(\d{4})年\s*1\s*[-—]\s*(\d{1,2})\s*月/))) return { year: Number(m[1]), month: Number(m[2]) };
  if ((m = title.match(/(\d{4})年\s*前三季度/))) return { year: Number(m[1]), month: 9 };
  if ((m = title.match(/(\d{4})年\s*上半年/))) return { year: Number(m[1]), month: 6 };
  if ((m = title.match(/(\d{4})年\s*(?:一季度|1季度)/))) return { year: Number(m[1]), month: 3 };
  if ((m = title.match(/(\d{4})年\s*(\d{1,2})\s*月份?/))) return { year: Number(m[1]), month: Number(m[2]) };
  if ((m = title.match(/(\d{4})年(?:全国)?(?:一般公共预算|公共财政|财政)收支情况/))) return { year: Number(m[1]), month: 12 };
  return null;
}

const AMOUNT = (keyword) =>
  new RegExp(`${keyword}[^。；;％%]{0,16}?([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*亿元`, 'g');

const REVENUE = AMOUNT('全国(?:一般公共预算|公共财政)收入');
const EXPENDITURE = AMOUNT('全国(?:一般公共预算|公共财政)支出');
const TAX = AMOUNT('税收收入');
const NON_TAX = AMOUNT('非税收入');

const signed = (dir, raw) => {
  const pct = raw === undefined ? null : Number(raw);
  if (pct === null || !Number.isFinite(pct)) return null;
  return dir === '下降' ? -pct : pct;
};

/**
 * 从金额之后的句子中提取同比：不同年份的表述不同，按可靠性排序：
 * 「同比…」→「按自然口径计算…」→「比上年…」→「增长/下降…」
 * 其中「扣除留抵退税因素后」属于可比口径，优先级低于自然口径。
 */
function extractYoy(after) {
  const seg = after.split(/[。；;]/)[0] || after;
  let m = seg.match(/按自然口径计算(增长|下降)([0-9]+(?:\.[0-9]+)?)\s*%/);
  if (m) return signed(m[1], m[2]);
  m = seg.match(/同比(增长|下降|持平)\s*([0-9]+(?:\.[0-9]+)?)?\s*%/);
  if (m) return m[1] === '持平' ? 0 : signed(m[1], m[2]);
  m = seg.match(/比上年(?:同期|同月)?(增长|下降)\s*([0-9]+(?:\.[0-9]+)?)\s*%/);
  if (m) return signed(m[1], m[2]);
  m = seg.match(/(增长|下降)\s*([0-9]+(?:\.[0-9]+)?)\s*%/);
  if (m && !/扣除/.test(seg.slice(0, m.index))) return signed(m[1], m[2]);
  return null;
}

/**
 * 同一篇文章里往往先出现「当月数」再出现「累计数」（例如 2018 年以前的月度文章），
 * 这里按上下文给每一处数值打分，取累计口径的那一处。
 */
function figure(re, text, extraPrefer) {
  const candidates = [];
  for (const m of text.matchAll(re)) {
    const before = text.slice(Math.max(0, m.index - 46), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 120);
    let score = 0;
    if (/累计/.test(before)) score += 10;
    if (/1\s*[-—]\s*\d+\s*月/.test(before)) score += 8;
    if (/(上半年|前三季度|一季度|全年)/.test(before)) score += 6;
    if (/预算收入中的/.test(before)) score += 9;
    if (/其中，全国?$/.test(before)) score += 5;
    if (extraPrefer && extraPrefer.test(before)) score += 7;
    if (/[0-9]{1,2}\s*月份?，?$/.test(before)) score -= 8;
    const value = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    candidates.push({ score, index: m.index, value, yoy: extractYoy(after) });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  return candidates[0];
}

async function fetchText_(url) {
  const { text } = await fetchText(url, {
    accept: 'text/html,application/xhtml+xml',
    timeoutMs: Math.max(config.request.timeoutMs, 20000),
    retries: 1,
  });
  return text;
}

async function crawlListing() {
  const articles = new Map();
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const url = page === 0 ? LIST_BASE : `${LIST_BASE}index_${page}.htm`;
    let html;
    try {
      html = await fetchText_(url);
    } catch {
      break;
    }
    const found = [...html.matchAll(/href="(\.\/\d{6}\/[^"]+\.htm)"[^>]*>([^<]{4,80})/g)];
    if (found.length === 0) break;
    for (const [, href, title] of found) {
      const clean = title.replace(/&nbsp;/g, ' ').trim();
      if (!/收支/.test(clean)) continue;
      const parsed = parseTitle(clean);
      if (!parsed || parsed.year < MIN_YEAR) continue;
      const articleUrl = new URL(href.replace('./', ''), LIST_BASE).toString();
      if (!articles.has(articleUrl)) articles.set(articleUrl, { url: articleUrl, title: clean, ...parsed });
    }
  }
  return [...articles.values()];
}

function parseArticle(html, article) {
  const text = stripHtml(html);
  const revenue = figure(REVENUE, text);
  const expenditure = figure(EXPENDITURE, text);
  if (!revenue && !expenditure) return null;
  const tax = figure(TAX, text);
  const nonTax = figure(NON_TAX, text);
  return {
    year: article.year,
    month: article.month,
    label: `${article.year}年1-${article.month}月`,
    title: article.title,
    url: article.url,
    revenueCum: revenue ? round(revenue.value) : null,
    revenueCumYoy: revenue ? round(revenue.yoy, 1) : null,
    expenditureCum: expenditure ? round(expenditure.value) : null,
    expenditureCumYoy: expenditure ? round(expenditure.yoy, 1) : null,
    taxCum: tax ? round(tax.value) : null,
    taxCumYoy: tax ? round(tax.yoy, 1) : null,
    nonTaxCum: nonTax ? round(nonTax.value) : null,
    nonTaxCumYoy: nonTax ? round(nonTax.yoy, 1) : null,
  };
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = await worker(items[index]);
      } catch {
        results[index] = null;
      }
    }
  });
  await Promise.all(runners);
  return results;
}

/** 抓取财政部月度《财政收支情况》并解析为结构化收支数据 */
export async function fetchData() {
  const articles = await crawlListing();
  if (articles.length === 0) throw new Error('财政部财政收支列表页解析为空');

  const parsed = (await mapLimit(articles, CONCURRENCY, async (article) => parseArticle(await fetchText_(article.url), article)))
    .filter(Boolean);
  if (parsed.length === 0) throw new Error('财政部财政收支文章解析为空');

  // 同一 (年, 月) 可能被多次发布，列表按最新在前，保留首次出现的版本
  const byKey = new Map();
  for (const row of parsed) {
    const key = `${row.year}-${row.month}`;
    if (!byKey.has(key)) byKey.set(key, row);
  }
  const records = [...byKey.values()].sort((a, b) => a.year - b.year || a.month - b.month);

  // 由累计值差分出「当月/本期」值（同一年内，2 月的本期值含 1 月）
  let prev = null;
  for (const row of records) {
    const sameYear = prev && prev.year === row.year;
    const spanMonths = sameYear ? row.month - prev.month : row.month;
    if (sameYear) {
      const rev = prev.revenueCum !== null && row.revenueCum !== null ? row.revenueCum - prev.revenueCum : null;
      const exp = prev.expenditureCum !== null && row.expenditureCum !== null ? row.expenditureCum - prev.expenditureCum : null;
      row.revenuePeriod = rev === null ? null : round(rev);
      row.expenditurePeriod = exp === null ? null : round(exp);
    } else {
      row.revenuePeriod = row.revenueCum;
      row.expenditurePeriod = row.expenditureCum;
    }
    row.periodMonths = spanMonths;
    row.balanceCum =
      row.revenueCum !== null && row.expenditureCum !== null ? round(row.revenueCum - row.expenditureCum) : null;
    row.balancePeriod =
      row.revenuePeriod !== null && row.expenditurePeriod !== null
        ? round(row.revenuePeriod - row.expenditurePeriod)
        : null;
    prev = row;
  }

  const latest = records[records.length - 1];
  return {
    records,
    meta: {
      url: latest?.url || homepage,
      homepage,
      latencyMs: null,
      articleCount: articles.length,
      parsedCount: parsed.length,
      count: records.length,
      firstPeriod: records[0]?.label,
      lastPeriod: latest?.label,
      unit: '亿元',
      note: '财政部国库司月度《财政收支情况》，累计值为年初至当月累计；当月值由累计值差分推算',
    },
  };
}
