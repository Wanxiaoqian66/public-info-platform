import { config } from './config.js';
import { readJson } from './lib/store.js';
import { buildSnapshot } from './pipeline.js';

const state = {
  running: false,
  lastRunAt: null,
  lastSuccessAt: null,
  lastError: null,
  lastDurationMs: null,
  runCount: 0,
  timer: null,
  log: [],
};

function pushLog(line) {
  const entry = `${new Date().toISOString()} ${line}`;
  state.log.push(entry);
  if (state.log.length > 200) state.log.shift();
  console.log(`[scheduler] ${line}`);
}

async function run({ reason = 'schedule' } = {}) {
  if (state.running) return { skipped: true, reason: 'already-running' };
  state.running = true;
  const t0 = Date.now();
  pushLog(`开始巡检（触发方式：${reason}）`);
  try {
    const previous = await readJson(config.paths.snapshot, null);
    const snapshot = await buildSnapshot({ previous, log: pushLog });
    state.lastRunAt = snapshot.generatedAt;
    state.lastDurationMs = Date.now() - t0;
    state.runCount += 1;
    if (snapshot.mode === 'live' || snapshot.mode === 'partial') {
      state.lastSuccessAt = snapshot.generatedAt;
      state.lastError = null;
    } else {
      state.lastError = '全部数据源失败';
    }
    pushLog(
      `巡检完成：mode=${snapshot.mode} 模块 ${snapshot.summary.modulesOk}/${snapshot.summary.modules}，源 ${snapshot.summary.sourcesOk}/${snapshot.summary.sources}，用时 ${state.lastDurationMs}ms`,
    );
    return { skipped: false, snapshot };
  } catch (err) {
    state.lastError = err.message;
    pushLog(`巡检失败：${err.message}`);
    return { skipped: false, error: err.message };
  } finally {
    state.running = false;
  }
}

export const scheduler = {
  state,
  run,
  start() {
    if (state.timer) return;
    state.timer = setInterval(() => {
      run({ reason: 'interval' }).catch(() => {});
    }, config.refreshIntervalMs);
    if (state.timer.unref) state.timer.unref();
    pushLog(`定时巡检已启动，间隔 ${Math.round(config.refreshIntervalMs / 1000)} 秒`);
  },
  stop() {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
  },
  status() {
    return {
      running: state.running,
      runCount: state.runCount,
      lastRunAt: state.lastRunAt,
      lastSuccessAt: state.lastSuccessAt,
      lastError: state.lastError,
      lastDurationMs: state.lastDurationMs,
      intervalMs: config.refreshIntervalMs,
      log: state.log.slice(-30),
    };
  },
};
