import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');

const lanMode = process.argv.includes('--lan') || process.env.LAN === '1';
const tokenArg = process.argv.find((a) => a.startsWith('--token='));

export const config = {
  // --lan（或 LAN=1）时监听所有网卡，手机等局域网设备即可访问
  // '::' 在 Windows 上默认双栈，同时接受 IPv6 与 IPv4 连接
  host: process.env.HOST || (lanMode ? '::' : '127.0.0.1'),
  lanMode,
  // 设置后全站需要访问令牌（?token=xxx 首次访问即写入 Cookie），公网暴露时务必开启
  accessToken: process.env.ACCESS_TOKEN || (tokenArg ? tokenArg.slice('--token='.length) : ''),
  port: Number(process.env.PORT || 8787),

  // 服务端巡检数据源的间隔（"实时"= 发布后自动被发现）
  refreshIntervalMs: Number(process.env.REFRESH_INTERVAL_MS || 5 * 60 * 1000),
  // 前端轮询快照的间隔
  clientPollMs: Number(process.env.CLIENT_POLL_MS || 60 * 1000),

  request: {
    timeoutMs: Number(process.env.REQUEST_TIMEOUT_MS || 15000),
    retries: 2,
  },

  paths: {
    root: ROOT,
    public: path.join(ROOT, 'public'),
    data: path.join(ROOT, 'data'),
    snapshot: path.join(ROOT, 'data', 'snapshot.json'),
    events: path.join(ROOT, 'data', 'events.json'),
    raw: path.join(ROOT, 'data', 'raw'),
    cache: path.join(ROOT, 'data', 'cache'),
  },
};

export const USER_AGENT =
  'PublicInfoPlatform/0.1 (+local dashboard; contact: local user)';
