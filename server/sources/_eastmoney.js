import { config } from '../config.js';
import { fetchJson } from '../lib/fetch-json.js';

const BASE = 'https://datacenter-web.eastmoney.com/api/data/v1/get';

/**
 * 抓取东方财富数据中心的一张宏观报表，返回按时间升序排列的原始行。
 */
export async function fetchReport(reportName, { pageSize = 500, sortColumn = 'REPORT_DATE' } = {}) {
  const url =
    `${BASE}?reportName=${reportName}&columns=ALL&pageSize=${pageSize}&pageNumber=1` +
    `&sortColumns=${sortColumn}&sortTypes=-1&source=WEB&client=WEB`;
  const { json, latencyMs } = await fetchJson(url, {
    headers: { referer: 'https://data.eastmoney.com/' },
    timeoutMs: config.request.timeoutMs,
    retries: config.request.retries,
  });
  const rows = json?.result?.data;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`东方财富报表 ${reportName} 返回为空或结构变化`);
  }
  return {
    rows: [...rows].reverse(),
    meta: { url, reportName, latencyMs, total: json.result.count, count: rows.length },
  };
}

export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const round = (v, d = 2) => (v === null || v === undefined ? null : Number(v.toFixed(d)));

export function yearMonth(reportDate) {
  const s = String(reportDate || '');
  return { year: Number(s.slice(0, 4)), month: Number(s.slice(5, 7)) };
}

export const monthLabel = (year, month) => `${year}年${String(month).padStart(2, '0')}月`;
