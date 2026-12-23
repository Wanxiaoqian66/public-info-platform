import { config } from '../config.js';
import { fetchText } from '../lib/fetch-json.js';
import { mapLimit } from '../lib/concurrency.js';
import { writeRawSnapshot } from '../lib/store.js';

export const id = 'pbc-aggregate';
export const name = '中国人民银行 · 社会融资规模';
export const homepage = 'http://www.pbc.gov.cn/diaochatongjisi/116219/116225/index.html';

/** 慢源：翻页抓取月度《金融统计数据报告》，缓存 24 小时 */
export const cacheTtlMs = 24 * 60 * 60 * 1000;

const LIST_BASE = 'http://www.pbc.gov.cn/diaochatongjisi/116219/116225/';
const MAX_LIST_PAGES = 60;
const MIN_YEAR = 2018;

const round = (v, d = 2) => (v === null || v === undefined ? null : Number(v.toFixed(d)));

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;|\u3000/g, ' ')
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

async function crawlListing(log) {
  const articles = new Map();
  let emptyStreak = 0;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const url = page === 0 ? `${LIST_BASE}index.html` : `${LIST_BASE}index_${page}.html`;
    let html;
    try {
      html = await getText(url); // 人行页面为 UTF-8
    } catch {
      emptyStreak += 1;
      if (emptyStreak >= 3) break;
      continue;
    }
    const found = [...html.matchAll(/href="([^"]*\/(\d{4})(\d{2})\d{6,}\/index\.html)"[^>]*>([^<]{6,80})/g)];
    if (found.length === 0) {
      emptyStreak += 1;
      if (emptyStreak >= 3) break;
      continue;
    }
    emptyStreak = 0;
    let oldest = 9999;
    for (const [, href, year, , title] of found) {
      oldest = Math.min(oldest, Number(year));
      const clean = title.replace(/\s+/g, ' ').trim();
      if (!/金融统计数据报告/.test(clean)) continue;
      const articleUrl = href.startsWith('http') ? href : new URL(href, LIST_BASE).toString();
      if (!articles.has(articleUrl)) articles.set(articleUrl, { url: articleUrl, title: clean });
    }
    if (page % 15 === 0) log?.(`人行列表第 ${page + 1} 页，已找到 ${articles.size} 篇报告`);
    if (oldest < MIN_YEAR) break;
  }
  return [...articles.values()];
}

function parsePeriod(title) {
  let m = title.match(/(\d{4})年(\d{1,2})月金融统计数据报告/);
  if (m) return { year: Number(m[1]), month: Number(m[2]) };
  m = title.match(/(\d{4})年上半年金融统计数据报告/);
  if (m) return { year: Number(m[1]), month: 6 };
  m = title.match(/(\d{4})年一季度金融统计数据报告/);
  if (m) return { year: Number(m[1]), month: 3 };
  m = title.match(/(\d{4})年前三季度金融统计数据报告/);
  if (m) return { year: Number(m[1]), month: 9 };
  return null;
}

const NUM = '([0-9]+(?:\\.[0-9]+)?)';
const DIR = '(增长|下降)';

function parseArticle(html, article) {
  const text = stripHtml(html);
  const period = parsePeriod(article.title);
  if (!period) return null;

  const grab = (re) => {
    const m = text.match(re);
    if (!m) return null;
    return { value: Number(m[1]), yoy: m[2] === '下降' ? -Number(m[3]) : Number(m[3]) };
  };

  const tsf = grab(new RegExp(`社会融资规模存量为\\s*${NUM}\\s*万亿元[^。；;]{0,12}?同比${DIR}\\s*${NUM}\\s*%`));
  const m2 = grab(new RegExp(`广义货币（M2）余额\\s*${NUM}\\s*万亿元[^。；;]{0,12}?同比${DIR}\\s*${NUM}\\s*%`));
  const m1 = grab(new RegExp(`狭义货币（M1）余额\\s*${NUM}\\s*万亿元[^。；;]{0,12}?同比${DIR}\\s*${NUM}\\s*%`));
  const m0 = grab(new RegExp(`流通中货币（M0）余额\\s*${NUM}\\s*万亿元[^。；;]{0,12}?同比${DIR}\\s*${NUM}\\s*%`));
  if (!tsf && !m2) return null;

  return {
    year: period.year,
    month: period.month,
    label: `${period.year}年${period.month}月`,
    title: article.title,
    url: article.url,
    tsfWanYi: tsf ? round(tsf.value, 2) : null,
    tsfYoy: tsf ? round(tsf.yoy, 1) : null,
    m2WanYi: m2 ? round(m2.value, 2) : null,
    m2Yoy: m2 ? round(m2.yoy, 1) : null,
    m1WanYi: m1 ? round(m1.value, 2) : null,
    m1Yoy: m1 ? round(m1.yoy, 1) : null,
    m0WanYi: m0 ? round(m0.value, 2) : null,
    m0Yoy: m0 ? round(m0.yoy, 1) : null,
  };
}

/** 抓取并解析人民银行月度《金融统计数据报告》中的社融与货币供应量 */
export async function fetchData() {
  const articles = await crawlListing();
  if (articles.length === 0) throw new Error('未找到人行金融统计数据报告');

  const parsed = (
    await mapLimit(articles, 5, async (a) => {
      const { text } = await fetchText(a.url, { accept: 'text/html', timeoutMs: 20000, retries: 1 });
      return parseArticle(text, a);
    })
  ).filter(Boolean);
  if (parsed.length === 0) throw new Error('人行报告解析为空');

  const byKey = new Map();
  for (const row of parsed) byKey.set(`${row.year}-${row.month}`, row);
  const records = [...byKey.values()].sort((a, b) => a.year - b.year || a.month - b.month);

  const latest = records[records.length - 1];
  await writeRawSnapshot(config.paths.raw, 'pbc-aggregate', {
    fetchedAt: new Date().toISOString(),
    articles: articles.length,
    count: records.length,
    records,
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
      unit: '万亿元',
      note: '社会融资规模存量与 M0/M1/M2 余额（万亿元）及同比，来自人民银行月度《金融统计数据报告》',
    },
  };
}
