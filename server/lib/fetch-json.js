import { USER_AGENT } from '../config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 带超时与重试的 JSON 抓取。
 * 返回 { json, latencyMs, url, status }
 */
export async function fetchText(url, opts = {}) {
  const {
    headers = {},
    timeoutMs = 15000,
    retries = 2,
    accept = 'application/json, text/plain, */*',
  } = opts;

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const started = Date.now();
    try {
      const res = await fetch(url, {
        headers: {
          'user-agent': USER_AGENT,
          accept,
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
          ...headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(
          `HTTP ${res.status} ${res.statusText || ''}${
            text ? ` :: ${text.replace(/\s+/g, ' ').slice(0, 180)}` : ''
          }`.trim(),
        );
      }
      return { text, latencyMs: Date.now() - started, url, status: res.status };
    } catch (err) {
      lastError = err;
      if (attempt < retries) await sleep(400 * (attempt + 1));
    }
  }
  lastError.url = url;
  throw lastError;
}

export async function fetchJson(url, opts = {}) {
  const { text, latencyMs, status } = await fetchText(url, opts);
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`返回内容不是合法 JSON：${text.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
  return { json, latencyMs, url, status };
}
