import { config } from '../config.js';
import { fetchText } from '../lib/fetch-json.js';
import { mapLimit } from '../lib/concurrency.js';
import { writeRawSnapshot } from '../lib/store.js';

export const id = 'nbs-profit';
export const name = '国家统计局 · 规模以上工业企业利润';
export const homepage = 'https://www.stats.gov.cn/sj/zxfb/';

/** 慢速站点：一次抓取约 1-2 百个页面，缓存 24 小时 */
export const cacheTtlMs = 24 * 60 * 60 * 1000;

const LIST_BASE = 'https://www.stats.gov.cn/sj/zxfb/';
const MAX_LIST_PAGES = 170;
const MIN_YEAR = 2016;

const round = (v, d = 2) => (v === null || v === undefined ? null : Number(v.toFixed(d)));

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;|\u3000/g, ' ')
    .replace(/&mdash;|&ldquo;|&rdquo;/g, '—')
    .replace(/\s+/g, ' ');
}

async function getText(url) {
  const { text } = await fetchText(url, {
    accept: 'text/html,application/xhtml+xml',
    timeoutMs: Math.max(config.request.timeoutMs, 20000),
    retries: 1,
  });
  return text;
}

/** 抓列表页，收集「工业企业利润」公告 */
async function crawlListing(log) {
  const articles = new Map();
  let emptyStreak = 0;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const url = page === 0 ? LIST_BASE : `${LIST_BASE}index_${page}.html`;
    let html;
    try {
      html = await getText(url);
    } catch {
      emptyStreak += 1;
      if (emptyStreak >= 3) break;
      continue;
    }
    const found = [...html.matchAll(/href="(\.?\/?[^"]*t(\d{4})(\d{2})\d{2}_\d+\.html)"[^>]*>([^<]{6,90})/g)];
    if (found.length === 0) {
      emptyStreak += 1;
      if (emptyStreak >= 3) break;
      continue;
    }
    emptyStreak = 0;
    let oldestYear = 9999;
    for (const [, href, year] of found) {
      const y = Number(year);
      oldestYear = Math.min(oldestYear, y);
    }
    for (const [, href, , , title] of found) {
      const clean = title.replace(/\s+/g, ' ').trim();
      if (!/工业企业利润/.test(clean)) continue;
      const articleUrl = new URL(href.replace(/^\.\//, ''), LIST_BASE).toString();
      if (!articles.has(articleUrl)) articles.set(articleUrl, { url: articleUrl, title: clean });
    }
    if (page % 25 === 0) log?.(`列表页 ${page + 1}/${MAX_LIST_PAGES}，已找到 ${articles.size} 篇利润公告`);
    if (oldestYear < MIN_YEAR) break;
  }
  return [...articles.values()];
}

const amount = '([0-9][0-9,]*\\.[0-9]+|[0-9][0-9,]*)';
const dir = '(增长|下降|减少)';
const pct = '([0-9]+(?:\\.[0-9]+)?)';

function figure(text, keyword) {
  // 同一段里首个指标常写「同比增长 X%」，后续指标会省略「同比」，因此同比前缀可选
  const re = new RegExp(`${keyword}[^。；;]{0,12}?${amount}\\s*亿元[^。；;]{0,12}?(?:同比)?${dir}\\s*${pct}\\s*%`);
  const m = text.match(re);
  if (!m) return null;
  const value = Number(m[1].replace(/,/g, ''));
  const yoy = m[2] === '增长' ? Number(m[3]) : -Number(m[3]);
  return { value: round(value, 1), yoy: round(yoy, 1) };
}

function parseTitlePeriod(title) {
  const m = title.match(/(\d{4})年1\s*[—\-]\s*(\d{1,2})月份?/);
  if (m) return { year: Number(m[1]), month: Number(m[2]) };
  return null;
}

function parseArticle(html, article) {
  const text = stripHtml(html);
  const period = parseTitlePeriod(article.title);
  if (!period) return null;

  const total = figure(text, '全国规模以上工业企业实现利润总额');
  if (!total) return null;

  const ownership = {};
  for (const [key, kw] of [
    ['state', '国有控股企业实现利润总额'],
    ['share', '股份制企业实现利润总额'],
    ['foreign', '外商及港澳台投资企业实现利润总额'],
    ['private', '私营企业实现利润总额'],
  ]) {
    const f = figure(text, kw);
    if (f) ownership[key] = f;
  }

  const sectors = {};
  for (const [key, kw] of [
    ['mining', '采矿业实现利润总额'],
    ['manufacturing', '制造业实现利润总额'],
    ['utilities', '电力、热力、燃气及水生产和供应业实现利润总额'],
  ]) {
    const f = figure(text, kw);
    if (f) sectors[key] = f;
  }

  // 主要行业利润情况：从「主要行业利润情况如下：」开始，按句号截断
  const industries = [];
  const idx = text.indexOf('主要行业利润情况如下');
  if (idx >= 0) {
    const seg = text.slice(idx, idx + 900).split('。')[0];
    const body = seg.replace(/^主要行业利润情况如下[:：]?/, '');
    for (const part of body.split(/[，,]/)) {
      const m = part.match(/^([\u4e00-\u9fa5、（）()]+?)(?:利润)?(?:同比)?(增长|下降)([0-9.]+)(%|倍)$/);
      if (m) {
        const value = m[3] === '倍' ? Number(m[3]) * 100 : Number(m[3]);
        industries.push({ name: m[1].trim(), yoy: m[2] === '增长' ? value : -value });
        continue;
      }
      const flat = part.match(/^([\u4e00-\u9fa5、（）()]+?)(由亏转盈|由盈转亏|减亏|亏损)$/);
      if (flat) industries.push({ name: flat[1].trim(), yoy: null, note: flat[2] });
    }
  }

  const revenue = text.match(
    new RegExp(`实现营业收入\\s*${amount}\\s*万亿元[^。；;]{0,12}?同比${dir}\\s*${pct}\\s*%`),
  );
  const margin = text.match(/营业收入利润率为\s*([0-9.]+)\s*%[^。；;]{0,12}?同比(提高|降低)\s*([0-9.]+)\s*个百分点/);

  return {
    year: period.year,
    month: period.month,
    label: `${period.year}年1-${period.month}月`,
    title: article.title,
    url: article.url,
    profitCum: total.value,
    profitCumYoy: total.yoy,
    ownership,
    sectors,
    industries,
    revenueCumWanYi: revenue ? Number(revenue[1]) : null,
    revenueCumYoy: revenue ? (revenue[2] === '增长' ? Number(revenue[3]) : -Number(revenue[3])) : null,
    revenueMargin: margin ? Number(margin[1]) : null,
    marginChangePp: margin ? (margin[2] === '提高' ? Number(margin[3]) : -Number(margin[3])) : null,
  };
}

/** 抓取并解析规模以上工业企业利润的月度公告 */
export async function fetchData() {
  const articles = await crawlListing();
  if (articles.length === 0) throw new Error('未找到工业企业利润公告');

  const parsed = (await mapLimit(articles, 6, async (a) => parseArticle(await getText(a.url), a))).filter(Boolean);
  if (parsed.length === 0) throw new Error('工业企业利润公告解析为空');

  const byKey = new Map();
  for (const row of parsed) byKey.set(`${row.year}-${row.month}`, row);
  const records = [...byKey.values()].sort((a, b) => a.year - b.year || a.month - b.month);

  // 当月利润 = 同年内相邻两期累计值差分
  let prev = null;
  for (const row of records) {
    const sameYear = prev && prev.year === row.year;
    row.profitMonthly =
      sameYear && prev.profitCum !== null && row.profitCum !== null
        ? round(row.profitCum - prev.profitCum, 1)
        : row.profitCum;
    prev = row;
  }

  const latest = records[records.length - 1];
  await writeRawSnapshot(config.paths.raw, 'nbs-profit', {
    fetchedAt: new Date().toISOString(),
    count: records.length,
    records: records.map((r) => ({ ...r, industries: r.industries.length })),
  });

  return {
    records,
    meta: {
      url: latest.url,
      homepage,
      latencyMs: null,
      articleCount: articles.length,
      count: records.length,
      firstPeriod: records[0].label,
      lastPeriod: latest.label,
      unit: '亿元',
      note: '规模以上工业企业口径（年主营业务收入 2000 万元及以上）；公告为累计值，当月值由累计值差分推算',
    },
  };
}
