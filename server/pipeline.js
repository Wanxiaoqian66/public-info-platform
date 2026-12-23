import { config } from './config.js';
import { modules } from './registry.js';
import { readJson, writeJsonAtomic, writeRawSnapshot } from './lib/store.js';
import path from 'node:path';

const MAX_EVENTS = 200;
const EVENTS_IN_SNAPSHOT = 20;

/** 并发抓取某模块声明的全部数据源，单个源失败不影响其它源 */
async function collectSources(moduleDef, log = () => {}) {
  const entries = await Promise.all(
    moduleDef.sources.map(async (source) => {
      const startedAt = new Date().toISOString();
      const t0 = Date.now();

      // 支持按源设置缓存有效期（慢速抓取的数据源不必每次巡检都重新爬取）
      const cacheFile = path.join(config.paths.cache, `${moduleDef.id}__${source.id}.json`);
      if (source.cacheTtlMs) {
        const cached = await readJson(cacheFile, null);
        if (cached?.data && Date.now() - new Date(cached.fetchedAt).getTime() < source.cacheTtlMs) {
          log(`数据源命中缓存 ${moduleDef.id}/${source.id}（${Math.round((Date.now() - new Date(cached.fetchedAt).getTime()) / 60000)} 分钟前抓取）`);
          return [
            source.id,
            {
              id: source.id,
              ok: true,
              data: cached.data,
              error: null,
              latencyMs: 0,
              fetchedAt: cached.fetchedAt,
              fromCache: true,
            },
          ];
        }
      }

      try {
        const data = await source.fetch();
        if (source.cacheTtlMs) {
          await writeJsonAtomic(cacheFile, { fetchedAt: startedAt, data });
        }
        log(`数据源就绪 ${moduleDef.id}/${source.id} (${Date.now() - t0}ms)`);
        return [
          source.id,
          { id: source.id, ok: true, data, error: null, latencyMs: Date.now() - t0, fetchedAt: startedAt },
        ];
      } catch (err) {
        log(`数据源失败 ${moduleDef.id}/${source.id}: ${err.message}`);
        return [
          source.id,
          {
            id: source.id,
            ok: false,
            data: null,
            error: err.message,
            latencyMs: Date.now() - t0,
            fetchedAt: startedAt,
          },
        ];
      }
    }),
  );
  return Object.fromEntries(entries);
}

function diffFingerprints(prev = {}, next = {}) {
  const events = [];
  for (const [key, value] of Object.entries(next)) {
    if (value === null || value === undefined) continue;
    const before = prev[key];
    if (before === undefined) continue; // 首次运行不产生事件
    if (before !== value) {
      events.push({ key, from: before, to: value });
    }
  }
  return events;
}

function describeChange(moduleDef, change) {
  const [value, ...rest] = String(change.to).split(':');
  if (change.key === 'latestQuarter') {
    return {
      level: 'release',
      title: `${moduleDef.title}：检测到新一期季度数据（${value}）`,
      detail: `GDP 累计 ${rest[0]} 亿元，同比 ${rest[1]}%。此前记录：${change.from}`,
    };
  }
  if (change.key === 'latestAnnual') {
    return {
      level: 'release',
      title: `${moduleDef.title}：年度数据更新（${value} 年）`,
      detail: `GDP ${rest[0]} 亿元，实际增速 ${rest[1]}%。此前记录：${change.from}`,
    };
  }
  return {
    level: 'revision',
    title: `${moduleDef.title}：${change.key} 数值修订`,
    detail: `${change.from} → ${change.to}`,
  };
}

/**
 * 构建一份完整快照：
 * 抓取全部模块数据源 -> 归一化为渲染结构 -> 与上一份快照比对产生事件 -> 落盘
 */
export async function buildSnapshot({ previous = null, log = () => {} } = {}) {
  const generatedAt = new Date().toISOString();
  const prevModules = new Map((previous?.modules || []).map((m) => [m.id, m]));

  const built = [];
  const allEvents = [];
  const sourceSummary = [];

  for (const moduleDef of modules) {
    const results = await collectSources(moduleDef, log);
    for (const source of moduleDef.sources) {
      const r = results[source.id];
      sourceSummary.push({
        moduleId: moduleDef.id,
        sourceId: source.id,
        name: source.name,
        homepage: source.homepage,
        required: source.required,
        primary: Boolean(source.primary),
        ok: Boolean(r?.ok),
        error: r?.error || null,
        latencyMs: r?.latencyMs ?? null,
        checkedAt: generatedAt,
      });
    }

    let modulePayload;
    try {
      modulePayload = await moduleDef.build(results);
    } catch (err) {
      log(`模块构建失败 ${moduleDef.id}: ${err.message}`);
      const prev = prevModules.get(moduleDef.id);
      modulePayload = prev
        ? {
            ...prev,
            status: 'stale',
            staleReason: err.message,
            staleSince: prev.staleSince || generatedAt,
          }
        : {
            id: moduleDef.id,
            title: moduleDef.title,
            subtitle: moduleDef.subtitle,
            tags: moduleDef.tags || [],
            status: 'error',
            error: err.message,
            cards: [],
            charts: [],
            tables: [],
            sourcesStatus: [],
            notes: [],
          };
    }

    if (modulePayload.status === 'ok' && modulePayload.fingerprints) {
      const prevFp = prevModules.get(moduleDef.id)?.fingerprints;
      const changes = diffFingerprints(prevFp, modulePayload.fingerprints);
      for (const change of changes) {
        allEvents.push({
          id: `${moduleDef.id}-${change.key}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          moduleId: moduleDef.id,
          at: generatedAt,
          ...describeChange(moduleDef, change),
        });
      }
      if (changes.length === 0) {
        modulePayload.lastChangeAt = prevModules.get(moduleDef.id)?.lastChangeAt || null;
      } else {
        modulePayload.lastChangeAt = generatedAt;
      }
    }

    built.push(modulePayload);
  }

  const prevEvents = await readJson(config.paths.events, []);
  const events = [...allEvents, ...(Array.isArray(prevEvents) ? prevEvents : [])].slice(0, MAX_EVENTS);
  await writeJsonAtomic(config.paths.events, events);

  const okCount = sourceSummary.filter((s) => s.ok).length;
  const requiredSources = sourceSummary.filter((s) => s.required);
  const requiredOk = requiredSources.filter((s) => s.ok).length;
  const modulesOk = built.filter((m) => m.status === 'ok').length;

  const mode =
    modulesOk === built.length && requiredOk === requiredSources.length
      ? 'live'
      : modulesOk > 0
        ? 'partial'
        : 'stale';

  const snapshot = {
    schema: 1,
    generatedAt,
    mode,
    refreshIntervalMs: config.refreshIntervalMs,
    clientPollMs: config.clientPollMs,
    summary: {
      modules: built.length,
      modulesOk,
      sources: sourceSummary.length,
      sourcesOk: okCount,
      requiredSources: requiredSources.length,
      requiredSourcesOk: requiredOk,
    },
    modules: built,
    sources: sourceSummary,
    events: events.slice(0, EVENTS_IN_SNAPSHOT),
    eventCount: events.length,
  };

  await writeJsonAtomic(config.paths.snapshot, snapshot);
  await writeRawSnapshot(
    config.paths.raw,
    'last-run',
    sourceSummary.map(({ moduleId, sourceId, ok, error, latencyMs, checkedAt }) => ({
      moduleId,
      sourceId,
      ok,
      error,
      latencyMs,
      checkedAt,
    })),
  );

  return snapshot;
}
