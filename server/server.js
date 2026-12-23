import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, ROOT } from './config.js';
import { readJson, writeJsonAtomic } from './lib/store.js';
import { scheduler } from './scheduler.js';
import { buildSnapshot } from './pipeline.js';
import { modules, plannedModules } from './registry.js';
import { screenerService } from './screener/service.js';
import { query as queryScreener, toCsv } from './screener/query.js';
import { marketService } from './market/service.js';
import { queryMarket, marketCsv, klineCsv } from './market/query.js';
import { isChiNextCode } from './market/sources.js';
import { lanAddresses, globalV6Addresses, isLanEnabled } from './lib/network.js';

/** 二维码：服务端代取并缓存，手机页面本身无需外网 */
const qrCache = new Map();
const MANUAL_REFRESH_COOLDOWN_MS = 60 * 1000;
let lastManualRefreshAt = 0;

/** 平台运行日志：进程何时启动、何时异常退出，都留痕，便于排查「服务没在跑」类问题 */
const PLATFORM_LOG = path.join(config.paths.data, 'platform.log');
function logLine(message) {
  const line = `${new Date().toISOString()}  ${message}\n`;
  try {
    fs.appendFile(PLATFORM_LOG, line).catch(() => {});
  } catch {
    /* 日志失败不影响主流程 */
  }
  console.log(message);
}

process.on('uncaughtException', (err) => {
  logLine(`FATAL uncaughtException: ${err?.stack || err}`);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  logLine(`FATAL unhandledRejection: ${reason?.stack || reason}`);
});
async function getQrPng(url) {
  if (qrCache.has(url)) return qrCache.get(url);
  const api = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&margin=12&data=${encodeURIComponent(url)}`;
  try {
    const res = await fetch(api, {
      headers: { 'user-agent': 'PublicInfoPlatform/0.1' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (qrCache.size > 20) qrCache.clear();
    qrCache.set(url, buffer);
    return buffer;
  } catch {
    return null;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

/* ---------------- 访问令牌（可选，公网暴露时使用） ---------------- */

function tokenMatches(candidate, expected) {
  if (!candidate || !expected) return false;
  const a = Buffer.from(String(candidate));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function sendLoginPage(res, { error = '' } = {}) {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>需要访问密码 · 即时公共信息平台</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:#f4f6fb;font-family:"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#101828}
form{background:#fff;border:1px solid #e3e8f0;border-radius:14px;padding:28px 26px;width:min(360px,88vw);
box-shadow:0 12px 32px -18px rgba(16,24,40,.28)}
h1{margin:0 0 6px;font-size:17px}p{margin:0 0 16px;font-size:12.5px;line-height:1.6;color:#7c889c}
input{width:100%;box-sizing:border-box;padding:11px 12px;font-size:15px;border:1px solid #cfd7e6;border-radius:9px;font-family:inherit}
input:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px #eaf1ff}
button{margin-top:12px;width:100%;padding:10px;border:0;border-radius:9px;background:#2563eb;color:#fff;font-size:14px;font-weight:600;cursor:pointer}
.err{margin:0 0 12px;padding:8px 10px;border-radius:8px;background:#fdeaef;color:#e11d48;font-size:12.5px}
.tip{margin-top:14px;font-size:11.5px;color:#7c889c;text-align:center}
</style></head><body>
<form method="post" action="/login">
  <h1>即时公共信息平台</h1>
  <p>本站已开启访问密码，请输入管理员提供的密码后进入。</p>
  ${error ? `<div class="err">${error}</div>` : ''}
  <input name="password" type="password" placeholder="访问密码" autofocus autocomplete="current-password" />
  <button type="submit">进入</button>
  <div class="tip">密码正确后本设备 30 天内免登录</div>
</form></body></html>`;
  res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
}

/** 登录失败次数限制，避免被暴力破解 */
const loginFails = new Map();
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILS = 8;

function loginBlockedMs(ip) {
  const rec = loginFails.get(ip);
  if (!rec) return 0;
  if (Date.now() - rec.at > LOGIN_WINDOW_MS) {
    loginFails.delete(ip);
    return 0;
  }
  return rec.count >= LOGIN_MAX_FAILS ? LOGIN_WINDOW_MS - (Date.now() - rec.at) : 0;
}

function noteLoginFail(ip) {
  const rec = loginFails.get(ip) || { count: 0, at: Date.now() };
  if (Date.now() - rec.at > LOGIN_WINDOW_MS) {
    rec.count = 0;
    rec.at = Date.now();
  }
  rec.count += 1;
  loginFails.set(ip, rec);
}

const authCookie = (token) =>
  `pipl_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;

async function readBody(req, limit = 4096) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) break;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** 返回 false 表示已拦截（响应已发出） */
function normalizeIp(raw) {
  let ip = String(raw || '').trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

/** 本机、私有网段、链路本地地址视为「内网」，免密码 */
function expandV6(ip) {
  const [head, tail = ''] = String(ip).split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = new Array(Math.max(0, 8 - h.length - t.length)).fill('0');
  return [...h, ...fill, ...t].map((g) => g.padStart(4, '0')).join(':');
}

/** 与网关同一 /64 前缀的 IPv6 视为同一局域网（家庭 Wi-Fi 下手机常拿到全局 IPv6） */
function sameLanV6(ip) {
  if (!String(ip).includes(':')) return false;
  const prefix = expandV6(ip).split(':').slice(0, 4).join(':');
  return globalV6Addresses().some((a) => expandV6(a.address).split(':').slice(0, 4).join(':') === prefix);
}

function isPrivateAddress(ip) {
  if (!ip) return false;
  if (/^127\./.test(ip) || ip === 'localhost') return true;
  if (/^10\./.test(ip) || /^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^169\.254\./.test(ip)) return true;
  const lower = ip.toLowerCase();
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
  return sameLanV6(lower);
}

/**
 * 取真实来源 IP。
 * 走内网穿透（cloudflared / ngrok 等）时请求来自本机回环地址，
 * 必须读转发头才能区分「谁在访问」；直接连接时忽略转发头，避免伪造绕过。
 */
function clientIp(req) {
  const socketIp = normalizeIp(req.socket?.remoteAddress);
  if (socketIp === '127.0.0.1') {
    const forwarded = req.headers['cf-connecting-ip'] || req.headers['x-real-ip'];
    if (forwarded) return normalizeIp(forwarded);
    const chain = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (chain.length) return normalizeIp(chain[chain.length - 1]);
  }
  return socketIp;
}

function checkAuth(req, res, url) {
  if (!config.accessToken) return true;
  // 内网（含本机）直接放行，只有外部网络需要密码
  if (isPrivateAddress(clientIp(req))) return true;

  const cookies = parseCookies(req.headers.cookie);
  if (tokenMatches(cookies.pipl_token, config.accessToken)) return true;

  const queryToken = url.searchParams.get('token');
  if (tokenMatches(queryToken, config.accessToken)) {
    const clean = new URLSearchParams(url.searchParams);
    clean.delete('token');
    const search = clean.toString();
    res.writeHead(302, {
      'set-cookie': authCookie(config.accessToken),
      location: `${url.pathname}${search ? `?${search}` : ''}`,
      'cache-control': 'no-store',
    });
    res.end();
    return false;
  }

  if (url.pathname.startsWith('/api/')) {
    sendJson(res, 401, { error: '需要访问密码', hint: '外部网络访问需先登录，浏览器打开首页即可看到登录框' });
  } else {
    sendLoginPage(res);
  }
  return false;
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function serveStatic(req, res, pathname) {
  const raw = decodeURIComponent(pathname).replace(/^\/+/, '');
  const rel = pathname === '/' ? 'index.html' : /\.[a-z0-9]+$/i.test(raw) ? raw : `${raw}.html`;
  const filePath = path.resolve(config.paths.public, rel);
  if (!filePath.startsWith(config.paths.public)) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error('not a file');
    const ext = path.extname(filePath).toLowerCase();
    const body = await fs.readFile(filePath);
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'content-length': body.length,
      'last-modified': stat.mtime.toUTCString(),
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
  }
}

async function readSnapshot() {
  return readJson(config.paths.snapshot, null);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  try {
    // 登录 / 退出：必须在鉴权之前处理
    if (pathname === '/login' && req.method === 'POST') {
      const ip = clientIp(req);
      const blocked = loginBlockedMs(ip);
      if (blocked > 0) {
        sendLoginPage(res, { error: `尝试次数过多，请 ${Math.ceil(blocked / 60000)} 分钟后再试` });
        return;
      }
      const body = await readBody(req);
      const password = new URLSearchParams(body).get('password') || '';
      if (tokenMatches(password, config.accessToken)) {
        loginFails.delete(ip);
        res.writeHead(302, {
          'set-cookie': authCookie(config.accessToken),
          location: '/',
          'cache-control': 'no-store',
        });
        res.end();
      } else {
        noteLoginFail(ip);
        sendLoginPage(res, { error: '密码不正确，请重新输入' });
      }
      return;
    }

    if (pathname === '/logout') {
      res.writeHead(302, {
        'set-cookie': 'pipl_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
        location: '/',
        'cache-control': 'no-store',
      });
      res.end();
      return;
    }

    // Cloud hosting health check: public and side-effect free.
    if (pathname === '/healthz') {
      sendJson(res, 200, {
        ok: true,
        uptimeSec: Math.round(process.uptime()),
        modules: modules.length,
      });
      return;
    }

    if (!checkAuth(req, res, url)) return;

    if (pathname === '/api/health') {
      const status = scheduler.status();
      sendJson(res, 200, { ok: true, uptimeSec: Math.round(process.uptime()), scheduler: status });
      return;
    }

    // 手机访问信息：局域网地址 + 二维码
    if (pathname === '/api/access') {
      const enabled = isLanEnabled(config.host);
      const urls = lanAddresses().map((i) => `http://${i.address}:${config.port}/`);
      const ipv6Urls = globalV6Addresses().map((i) => `http://[${i.address}]:${config.port}/`);
      const tunnel = await readJson(path.join(config.paths.data, 'tunnel.json'), null);
      sendJson(res, 200, {
        lanEnabled: enabled,
        tokenProtected: Boolean(config.accessToken),
        lanExempt: true,
        publicUrl: tunnel?.publicUrl || null,
        publicUrlStartedAt: tunnel?.startedAt || null,
        host: config.host,
        port: config.port,
        urls,
        ipv6Urls,
        qrAvailable: urls.length > 0 ? Boolean(await getQrPng(urls[0])) : false,
        startCommand: 'node server/server.js --lan',
      });
      return;
    }

    if (pathname === '/api/qr.png') {
      const target = url.searchParams.get('u') || (isLanEnabled(config.host) && lanAddresses()[0]
        ? `http://${lanAddresses()[0].address}:${config.port}/`
        : null);
      if (!target) {
        sendJson(res, 400, { error: '缺少参数 u' });
        return;
      }
      const png = await getQrPng(target);
      if (!png) {
        sendJson(res, 503, { error: '二维码服务暂不可用' });
        return;
      }
      res.writeHead(200, {
        'content-type': 'image/png',
        'cache-control': 'public, max-age=86400',
        'content-length': png.length,
      });
      res.end(png);
      return;
    }

    if (pathname === '/api/modules') {
      sendJson(res, 200, {
        active: modules.map((m) => ({ id: m.id, title: m.title, subtitle: m.subtitle, tags: m.tags, sources: m.sources.map((s) => ({ id: s.id, name: s.name, required: s.required })) })),
        planned: plannedModules,
      });
      return;
    }

    if (pathname === '/api/events') {
      const limit = Math.min(Number(url.searchParams.get('limit') || 50), 200);
      const events = await readJson(config.paths.events, []);
      sendJson(res, 200, { total: events.length, events: events.slice(0, limit) });
      return;
    }

    // ---------- A 股股息筛选 ----------
    if (pathname === '/api/screener/status') {
      sendJson(res, 200, screenerService.getStatus());
      return;
    }

    if (pathname === '/api/screener/build' && (req.method === 'POST' || req.method === 'GET')) {
      const result = await screenerService.ensureBuilt({ force: true });
      sendJson(res, 202, { ...result, status: screenerService.getStatus() });
      return;
    }

    if (pathname === '/api/screener' || pathname === '/api/screener/export.csv') {
      const dataset = screenerService.getDataset();
      if (!dataset) {
        await screenerService.ensureBuilt({});
        sendJson(res, 202, { status: screenerService.getStatus() });
        return;
      }
      const result = queryScreener(dataset, url.searchParams);
      if (pathname.endsWith('export.csv')) {
        const csv = toCsv(result.allMatched);
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="a-share-dividend-screener.csv"',
          'cache-control': 'no-store',
        });
        res.end(`\ufeff${csv}`);
        return;
      }
      sendJson(res, 200, {
        meta: {
          generatedAt: dataset.generatedAt,
          fiscalYear: dataset.fiscalYear,
          ...dataset.meta,
        },
        total: result.total,
        financialExcluded: result.financialExcluded,
        page: result.page,
        pageSize: result.pageSize,
        pages: result.pages,
        filters: result.filters,
        industries: result.industries,
        roeAudit: result.roeAudit,
        rows: result.rows,
      });
      return;
    }

    // ---------- A 股行情（不含创业板） ----------
    if (pathname === '/api/market/status') {
      sendJson(res, 200, marketService.getStatus());
      return;
    }

    if (pathname === '/api/market/refresh' && (req.method === 'POST' || req.method === 'GET')) {
      const status = await marketService.ensureReady({ forceQuotes: true });
      sendJson(res, 200, { ok: true, status });
      return;
    }

    if (pathname === '/api/market/snapshot' || pathname === '/api/market/export.csv') {
      try {
        await marketService.ensureReady({});
      } catch (err) {
        sendJson(res, 503, { error: `全市场数据暂不可用：${err.message}` });
        return;
      }
      const result = queryMarket(marketService.getRows(), url.searchParams);
      if (pathname.endsWith('export.csv')) {
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="a-share-market.csv"',
          'cache-control': 'no-store',
        });
        res.end(`\ufeff${marketCsv(result.matched)}`);
        return;
      }
      sendJson(res, 200, {
        meta: marketService.getMeta(),
        total: result.total,
        page: result.filters.page,
        pageSize: result.filters.pageSize,
        pages: result.pages,
        filters: result.filters,
        summary: result.summary,
        boards: result.boards,
        industries: result.industries,
        rows: result.rows,
      });
      return;
    }

    if (pathname === '/api/market/kline' || pathname === '/api/market/kline.csv') {
      const code = String(url.searchParams.get('code') || '').trim();
      if (!/^\d{6}$/.test(code)) {
        sendJson(res, 400, { error: 'code 应为 6 位股票代码' });
        return;
      }
      if (isChiNextCode(code)) {
        sendJson(res, 400, { error: '创业板数据已按要求关闭' });
        return;
      }
      try {
        const value = await marketService.getKline({
          code,
          market: url.searchParams.get('market') || '',
          period: url.searchParams.get('period') || 'day',
          adjust: url.searchParams.get('adjust') || 'qfq',
          limit: url.searchParams.get('limit') || 500,
        });
        if (pathname.endsWith('.csv')) {
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="${code}-${value.period}-${value.adjust}.csv"`,
            'cache-control': 'no-store',
          });
          res.end(`\ufeff${klineCsv(value)}`);
          return;
        }
        sendJson(res, 200, value);
      } catch (err) {
        sendJson(res, 502, { error: `K 线数据暂不可用：${err.message}` });
      }
      return;
    }

    // 数据导出：/api/export/<moduleId>/<dataset>.csv
    if (pathname.startsWith('/api/export/')) {
      const [, , , moduleId, file] = pathname.split('/');
      const datasetKey = String(file || '').replace(/\.csv$/i, '');
      const snapshot = await readSnapshot();
      const mod = (snapshot?.modules || []).find((m) => m.id === moduleId);
      const rows = mod?.dataset?.[datasetKey];
      if (!Array.isArray(rows) || rows.length === 0) {
        sendJson(res, 404, { error: `无数据集 ${moduleId}/${datasetKey}` });
        return;
      }
      const columns = Object.keys(rows[0]);
      const cell = (v) => {
        if (v === null || v === undefined) return '';
        const s = String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const csv = [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\r\n');
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${moduleId}-${datasetKey}.csv"`,
        'cache-control': 'no-store',
      });
      res.end(`\ufeff${csv}`);
      return;
    }

    if (pathname === '/api/snapshot') {
      const force = url.searchParams.get('refresh') === '1';
      let snapshot = await readSnapshot();
      if (force || !snapshot) {
        const result = await scheduler.run({ reason: force ? 'api-force' : 'api-cold-start' });
        snapshot = result.snapshot || (await readSnapshot());
      }
      if (!snapshot) {
        sendJson(res, 503, { error: '数据尚未就绪，请稍后重试' });
        return;
      }
      sendJson(res, 200, { ...snapshot, scheduler: scheduler.status() });
      return;
    }

    if (pathname === '/api/refresh' && (req.method === 'POST' || req.method === 'GET')) {
      // 手动刷新设最小间隔，避免公网暴露后被反复触发
      const since = Date.now() - lastManualRefreshAt;
      if (since < MANUAL_REFRESH_COOLDOWN_MS) {
        sendJson(res, 429, {
          error: '刷新过于频繁',
          retryAfterMs: MANUAL_REFRESH_COOLDOWN_MS - since,
        });
        return;
      }
      lastManualRefreshAt = Date.now();
      const result = await scheduler.run({ reason: 'manual' });
      if (result.skipped) {
        sendJson(res, 202, { skipped: true, reason: result.reason });
        return;
      }
      const snapshot = result.snapshot || (await readSnapshot());
      sendJson(res, 200, { ok: !result.error, error: result.error || null, snapshot });
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: `未知接口 ${pathname}` });
      return;
    }

    await serveStatic(req, res, pathname);
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

async function main() {
  // 访问密码：命令行 --token 优先；否则读 data/auth.json；局域网模式下首次运行自动生成并保存
  const authFile = path.join(config.paths.data, 'auth.json');
  let authSource = '未启用';
  if (config.accessToken) {
    authSource = '命令行参数';
  } else {
    const saved = await readJson(authFile, null);
    if (saved?.accessToken) {
      config.accessToken = saved.accessToken;
      authSource = 'data/auth.json';
    } else if (config.lanMode) {
      const token = crypto.randomBytes(9).toString('base64url');
      await writeJsonAtomic(authFile, {
        accessToken: token,
        createdAt: new Date().toISOString(),
        note: '外部网络访问本平台所需的密码；局域网内直连免密码。修改后重启服务生效。',
      });
      config.accessToken = token;
      authSource = '首次自动生成';
    }
  }

  // A 股筛选数据集：优先载入本地缓存，缺失或过期时后台构建
  const screener = await screenerService.load();
  if (!screener.loaded) {
    console.log('[screener] 首次构建 A 股筛选数据集（全部现行 A 股，约 5–7 秒）…');
    screenerService.ensureBuilt({ force: true }).catch(() => {});
  } else if (!screener.fresh) {
    console.log('[screener] 数据集已过期，后台刷新中…');
    screenerService.ensureBuilt({}).catch(() => {});
  }

  // A 股全市场：先载入本地股票池，再后台刷新实时行情
  const market = await marketService.load();
  marketService
    .ensureReady({ forceUniverse: !market.loaded })
    .catch((err) => console.warn(`[market] 初始化失败：${err.message}`));

  const existing = await readSnapshot();
  if (!existing) {
    console.log('[boot] 未发现本地快照，正在首次抓取公开数据…');
    await buildSnapshot({ previous: null, log: (l) => console.log(`[boot] ${l}`) });
  } else {
    const age = Date.now() - new Date(existing.generatedAt).getTime();
    if (age > config.refreshIntervalMs) {
      console.log(`[boot] 快照已过期 ${Math.round(age / 1000)}s，后台刷新中…`);
      scheduler.run({ reason: 'boot-stale' }).catch(() => {});
    }
  }

  scheduler.start();

  server.listen(config.port, config.host, () => {
    logLine(`START pid=${process.pid} host=${config.host} port=${config.port} lan=${isLanEnabled(config.host)} auth=${config.accessToken ? 'on' : 'off'}`);
    console.log(`\n即时公共信息平台已启动`);
    console.log(`  本机访问：http://${config.host}:${config.port}/`);
    console.log(`  数据目录：${path.relative(ROOT, config.paths.data)}\\`);
    console.log(`  巡检间隔：${Math.round(config.refreshIntervalMs / 1000)} 秒`);
    console.log(`  已上线模块：${modules.map((m) => m.title).join('、')}`);
    console.log(`  A 股股息筛选：http://${config.host}:${config.port}/screener`);
    console.log(`  A 股行情（不含创业板）：http://${config.host}:${config.port}/market`);
    if (isLanEnabled(config.host)) {
      const urls = lanAddresses().map((i) => `http://${i.address}:${config.port}/`);
      console.log(`  局域网访问（手机可用）：${urls.length ? urls.join('、') : '未检测到局域网地址'}`);
    } else {
      console.log(`  手机访问：当前只监听本机，使用 --lan 启动即可开启局域网访问`);
    }
    if (config.accessToken) {
      console.log('  外部访问密码：已启用');
      console.log(`    （来源：${authSource}；局域网内直连免密码，可修改 data/auth.json 后重启）`);
    } else {
      console.log(`  外部访问密码：未启用（仅本机运行时无需密码）`);
    }
    console.log('');
  });
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    logLine(`STOP received ${sig}, shutting down`);
    scheduler.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}

main().catch((err) => {
  console.error('启动失败：', err);
  process.exit(1);
});
