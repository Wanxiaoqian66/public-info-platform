import path from 'node:path';
import fs from 'node:fs/promises';
import { config } from '../config.js';
import { readJson, writeJsonAtomic } from '../lib/store.js';
import { fetchStockList, fetchTencentQuotes, fetchDividends, fetchFinancials, REPORTS } from './sources.js';
import { fetchValuationSnapshot, isChiNextCode } from '../market/sources.js';

const DATASET_FILE = path.join(config.paths.data, 'screener.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_REBUILD_INTERVAL_MS = 5 * 60 * 1000; // 手动重建的最小间隔，避免把数据源打到限流
const FIN_YEARS = 3; // 自由现金流取最近 3 个完整年度
const DIV_YEARS = 7; // 股息连续性最多回看 7 个财年

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, d = 2) => (v === null || v === undefined ? null : Number(v.toFixed(d)));
const toYi = (v, d = 2) => (v === null || v === undefined ? null : Number((v / 1e8).toFixed(d)));

/** 自由现金流口径不适用于金融业，标记出来由前端决定是否排除 */
const FINANCIAL_INDUSTRY = /银行|保险|证券|多元金融|信托|期货/;

const state = {
  status: 'idle',
  phase: null,
  percent: 0,
  builtAt: null,
  count: 0,
  error: null,
  lastDurationMs: null,
  buildingPromise: null,
  warnings: [],
  listSource: null,
  lastAttemptAt: null,
};

let dataset = null;

const PHASES = [
  { key: 'list', label: '股票列表', weight: 12 },
  { key: 'dividends', label: '分红明细', weight: 30 },
  { key: 'cashflow', label: '现金流量表', weight: 22 },
  { key: 'income', label: '利润表', weight: 22 },
  { key: 'roe', label: '年度 ROE', weight: 14 },
];

function progressReporter() {
  const done = {};
  return (key, current, total) => {
    const phase = PHASES.find((p) => p.key === key);
    const ratio = total > 0 ? Math.min(1, current / total) : 0;
    done[key] = ratio * phase.weight;
    state.phase = phase.label;
    state.percent = Math.min(99, Math.round(Object.values(done).reduce((a, b) => a + b, 0)));
  };
}

export function getStatus() {
  return {
    status: state.status,
    phase: state.phase,
    percent: state.percent,
    builtAt: state.builtAt,
    count: state.count,
    error: state.error,
    lastDurationMs: state.lastDurationMs,
    warnings: state.warnings,
    listSource: state.listSource,
    stale: state.builtAt ? Date.now() - new Date(state.builtAt).getTime() > CACHE_TTL_MS : true,
    fiscalYear: dataset?.meta?.latestYear ?? null,
    universe: dataset?.meta?.universe ?? null,
  };
}

function assemble({ stocks, dividends, cashflows, incomes, annualRoeRows, latestYear, years }) {
  // 分红：按 股票 × 财年 汇总每股现金分红
  const divByStock = new Map();
  for (const d of dividends) {
    const code = d.SECURITY_CODE;
    const per10 = num(d.PRETAX_BONUS_RMB);
    if (!code || !per10 || per10 <= 0) continue;
    if (/取消|不分配/.test(d.ASSIGN_PROGRESS || '')) continue;
    const year = Number(String(d.REPORT_DATE || '').slice(0, 4));
    if (!year) continue;
    const yearsMap = divByStock.get(code) || new Map();
    const entry = yearsMap.get(year) || { dps: 0, pending: false, lastExDate: null, plans: 0 };
    entry.dps += per10 / 10;
    entry.plans += 1;
    if (d.EX_DIVIDEND_DATE) {
      entry.pending = false;
      if (!entry.lastExDate || d.EX_DIVIDEND_DATE > entry.lastExDate) entry.lastExDate = d.EX_DIVIDEND_DATE;
    } else {
      entry.pending = true;
    }
    yearsMap.set(year, entry);
    divByStock.set(code, yearsMap);
  }

  const cashByCode = new Map();
  for (const c of cashflows) {
    const year = Number(String(c.REPORT_DATE || '').slice(0, 4));
    if (!c.SECURITY_CODE || !year) continue;
    const ocf = num(c.NETCASH_OPERATE);
    const capex = num(c.CONSTRUCT_LONG_ASSET);
    const map = cashByCode.get(c.SECURITY_CODE) || {};
    map[year] = { ocf, capex, fcf: ocf === null || capex === null ? null : ocf - capex };
    cashByCode.set(c.SECURITY_CODE, map);
  }

  const profitByCode = new Map();
  for (const r of incomes) {
    const year = Number(String(r.REPORT_DATE || '').slice(0, 4));
    if (!r.SECURITY_CODE || !year) continue;
    const map = profitByCode.get(r.SECURITY_CODE) || {};
    map[year] = { netProfit: num(r.PARENT_NETPROFIT), revenue: num(r.TOTAL_OPERATE_INCOME) };
    profitByCode.set(r.SECURITY_CODE, map);
  }

  const roeByCode = new Map();
  for (const r of annualRoeRows) {
    const year = Number(String(r.REPORT_DATE || '').slice(0, 4));
    if (!r.SECURITY_CODE || year !== latestYear) continue;
    roeByCode.set(r.SECURITY_CODE, {
      announced: num(r.ROEJQ),
      netProfit: num(r.PARENTNETPROFIT),
      revenue: num(r.TOTALOPERATEREVE),
      totalAssets: num(r.TOTAL_ASSETS_PK),
      totalEquity: num(r.TOTAL_EQUITY_PK),
    });
  }

  const rows = [];
  for (const s of stocks) {
    const code = s.f12;
    const name = s.f14;
    if (!code || !name) continue;
    const price = num(s.f2);
    const shares = num(s.f38);
    const industry = s.f100 || '未分类';
    const divYears = divByStock.get(code) || new Map();
    const cash = cashByCode.get(code) || {};
    const profit = profitByCode.get(code) || {};

    const history = [];
    for (let i = 0; i < DIV_YEARS; i += 1) {
      const year = latestYear - i;
      const rec = divYears.get(year);
      history.push({ year, dps: rec ? round(rec.dps, 4) : 0, pending: rec ? rec.pending : false });
    }

    let dividendStreak = 0;
    for (const h of history) {
      if (h.dps > 0) dividendStreak += 1;
      else break;
    }
    let dividendGrowthStreak = 0;
    for (let i = 0; i < history.length - 1; i += 1) {
      if (history[i].dps > 0 && history[i + 1].dps > 0 && history[i].dps > history[i + 1].dps) {
        dividendGrowthStreak += 1;
      } else break;
    }

    const latestDps = history[0]?.dps || 0;
    const dividendYield = price && latestDps > 0 ? round((latestDps / price) * 100, 2) : 0;
    const netProfit = profit[latestYear]?.netProfit ?? null;
    const epsCalc = netProfit !== null && shares ? netProfit / shares : null;
    const payoutRatio = epsCalc !== null && epsCalc > 0 && latestDps > 0 ? round((latestDps / epsCalc) * 100, 1) : null;

    const fcfSeries = years.map((y) => cash[y]?.fcf).filter((v) => v !== null && v !== undefined);
    const fcfLatest = cash[latestYear] ? toYi(cash[latestYear].fcf) : null;
    const fcfAvg3 = fcfSeries.length ? toYi(fcfSeries.reduce((a, b) => a + b, 0) / fcfSeries.length) : null;

    // 优先使用最近完整财年公告的加权 ROE，并用杜邦拆解公式对全部股票独立验算。
    const roeData = roeByCode.get(code) || null;
    const roeAnnounced = round(roeData?.announced, 2);
    const roeNetMarginPct =
      roeData?.revenue > 0 && roeData?.netProfit !== null
        ? round((roeData.netProfit / roeData.revenue) * 100, 4)
        : null;
    const roeAssetTurnover =
      roeData?.revenue > 0 && roeData?.totalAssets > 0
        ? round(roeData.revenue / roeData.totalAssets, 6)
        : null;
    const roeLeverage =
      roeData?.totalEquity > 0 && roeData?.totalAssets > 0
        ? round(roeData.totalAssets / roeData.totalEquity, 6)
        : null;
    const roeCalc =
      roeNetMarginPct !== null && roeAssetTurnover !== null && roeLeverage !== null
        ? round((roeNetMarginPct / 100) * roeAssetTurnover * roeLeverage * 100, 2)
        : null;
    const roe = roeAnnounced ?? roeCalc;
    const roeDiffPp =
      roeAnnounced !== null && roeCalc !== null ? round(roeCalc - roeAnnounced, 2) : null;
    const roeMismatch = roeDiffPp !== null && Math.abs(roeDiffPp) > 0.1;
    const roeKind =
      roeAnnounced !== null
        ? '公告年度加权 ROE'
        : roeCalc !== null
          ? '公式验算值（公告缺失）'
          : null;
    const roeVerification =
      roeAnnounced === null && roeCalc !== null
        ? '公告缺失，采用验算值'
        : roeMismatch
          ? '公告值与验算值存在差异'
          : roeAnnounced !== null && roeCalc !== null
            ? '验算一致'
            : '无法验算';

    rows.push({
      code,
      secucode: code.startsWith('6') ? `${code}.SH` : `${code}.SZ`,
      name,
      industry,
      market: code.startsWith('6') ? 'SH' : code.startsWith('8') || code.startsWith('4') ? 'BJ' : 'SZ',
      board: code.startsWith('688')
        ? '科创板'
        : isChiNextCode(code)
          ? '创业板'
          : code.startsWith('8') || code.startsWith('4')
            ? '北交所'
            : '主板',
      price,
      marketCapYi: toYi(num(s.f20), 2),
      floatCapYi: toYi(num(s.f21), 2),
      pe: num(s.f9),
      pb: num(s.f23),
      roe,
      roeYear: roe === null ? null : latestYear,
      roeKind,
      roeAnnounced,
      roeCalc,
      roeDiffPp,
      roeMismatch,
      roeVerification,
      roeNetMarginPct,
      roeAssetTurnover,
      roeLeverage,
      listDate: num(s.f26),
      dividendYield,
      payoutRatio,
      latestDps: round(latestDps, 4),
      dividendStreak,
      dividendGrowthStreak,
      dividendYearsInWindow: history.filter((h) => h.dps > 0).length,
      lastDividendYear: history.find((h) => h.dps > 0)?.year ?? null,
      fcfLatestYi: fcfLatest,
      fcfAvg3Yi: fcfAvg3,
      ocfLatestYi: cash[latestYear]?.ocf !== undefined ? toYi(cash[latestYear].ocf) : null,
      capexLatestYi: cash[latestYear]?.capex !== undefined ? toYi(cash[latestYear].capex) : null,
      netProfitLatestYi: toYi(netProfit),
      fcfApplicable: !FINANCIAL_INDUSTRY.test(industry),
      dividendHistory: history,
    });
  }

  return { generatedAt: new Date().toISOString(), fiscalYear: latestYear, stocks: rows, meta: null };
}

/** 构建数据集：行情列表 + 分红明细 + 近 3 年现金流/利润表 */
async function build() {
  const started = Date.now();
  const report = progressReporter();
  const latestYear = new Date().getFullYear() - 1;
  const years = Array.from({ length: FIN_YEARS }, (_, i) => latestYear - i);
  const divFrom = `${latestYear - (DIV_YEARS - 1)}-01-01`;
  const warnings = [];

  state.status = 'building';
  state.error = null;
  state.percent = 0;
  state.warnings = [];
  state.lastAttemptAt = new Date().toISOString();

  // 1) 行情列表：push2 有多个等价入口，逐个降级尝试
  let listRows = null;
  let listSource = null;
  let listError = null;
  for (let hostIndex = 0; hostIndex < 3 && !listRows; hostIndex += 1) {
    try {
      const list = await fetchStockList({ onProgress: (d, t) => report('list', d, t), hostIndex });
      listRows = list.rows;
      const hostname = new URL(list.host).host;
      listSource = hostname.includes('push2test') ? '东方财富行情中心（备用入口）' : `东方财富行情（${hostname}）`;
    } catch (err) {
      listError = err.message;
      if (hostIndex < 2) await new Promise((r) => setTimeout(r, 800 * (hostIndex + 1)));
    }
  }

  const dividends = await fetchDividends(divFrom, { onProgress: (d, t) => report('dividends', d, t) });

  let done = 0;
  const cashflows = [];
  for (const year of years) {
    const res = await fetchFinancials(REPORTS.cashflow, `${year}-12-31`, {
      columns: 'SECURITY_CODE,SECURITY_NAME_ABBR,INDUSTRY_NAME,REPORT_DATE,NETCASH_OPERATE,CONSTRUCT_LONG_ASSET,NETCASH_INVEST',
    });
    cashflows.push(...res.rows);
    done += 1;
    report('cashflow', done, years.length);
  }

  done = 0;
  const incomes = [];
  for (const year of years) {
    const res = await fetchFinancials(REPORTS.income, `${year}-12-31`, {
      columns: 'SECURITY_CODE,REPORT_DATE,PARENT_NETPROFIT,TOTAL_OPERATE_INCOME',
    });
    incomes.push(...res.rows);
    done += 1;
    report('income', done, years.length);
  }

  const annualRoe = await fetchFinancials(REPORTS.mainFinance, `${latestYear}-12-31`, {
    columns:
      'SECURITY_CODE,REPORT_DATE,REPORT_TYPE,ROEJQ,PARENTNETPROFIT,TOTALOPERATEREVE,TOTAL_ASSETS_PK,TOTAL_EQUITY_PK',
    onProgress: (d, t) => report('roe', d, t),
  });

  // 2) 行情获取失败时的降级：财务报表提供股票池，腾讯行情提供价格与市值
  if (!listRows || listRows.length === 0) {
    const universe = new Map();
    for (const r of cashflows) {
      if (r.SECURITY_CODE) universe.set(r.SECURITY_CODE, { name: r.SECURITY_NAME_ABBR, industry: r.INDUSTRY_NAME });
    }
    for (const r of incomes) {
      if (r.SECURITY_CODE && !universe.has(r.SECURITY_CODE)) {
        universe.set(r.SECURITY_CODE, { name: r.SECURITY_NAME_ABBR, industry: null });
      }
    }
    for (const s of dataset?.stocks || []) {
      if (!universe.has(s.code)) universe.set(s.code, { name: s.name, industry: s.industry });
    }

    if (universe.size > 100) {
      try {
        const quotes = await fetchTencentQuotes([...universe.keys()], { onProgress: (d, t) => report('list', d, t) });
        listRows = [...universe.entries()]
          .filter(([code]) => quotes.has(code))
          .map(([code, info]) => {
            const q = quotes.get(code);
            return {
              f12: code,
              f14: q.name || info.name,
              f100: info.industry,
              f2: q.price,
              f9: q.pe,
              f20: q.marketCapYi ? q.marketCapYi * 1e8 : null,
              f21: q.floatCapYi ? q.floatCapYi * 1e8 : null,
              f23: q.pb,
              f38: q.marketCapYi && q.price ? (q.marketCapYi * 1e8) / q.price : null,
            };
          });
        listSource = '腾讯行情（备用源）';
        warnings.push(
          `东方财富行情接口不可用（${listError || '未知错误'}），本次改用腾讯行情：价格、市值、PE、PB 正常刷新，行业取自财务报表，ROE 由净利润与市净率反推。`,
        );
      } catch (err) {
        warnings.push(`腾讯行情备用源也不可用：${err.message}`);
      }
    }
  }

  // 3) 最后兜底：沿用上次成功构建的行情快照，财务与分红数据仍然刷新
  if (!listRows || listRows.length === 0) {
    if (!dataset?.stocks?.length) throw new Error(`无法获取股票列表：${listError || '所有行情源均不可用'}`);
    listRows = dataset.stocks.map((s) => ({
      f12: s.code,
      f14: s.name,
      f100: s.industry,
      f2: s.price,
      f9: s.pe,
      f20: s.marketCapYi ? s.marketCapYi * 1e8 : null,
      f21: s.floatCapYi ? s.floatCapYi * 1e8 : null,
      f23: s.pb,
      f37: s.roe,
      f38: s.marketCapYi && s.price ? (s.marketCapYi * 1e8) / s.price : null,
    }));
    listSource = '上次成功构建的行情快照';
    warnings.push(`所有实时行情源均不可用（${listError || ''}），价格与市值沿用上次快照，分红与财务数据已按最新报告期刷新。`);
  }

  // 行情分片会带出已退市证券；用东方财富当日估值日报的证券代码作为现行 A 股股票池。
  try {
    const universe = await fetchValuationSnapshot();
    const codes = new Set(universe.rows.map((row) => String(row.SECURITY_CODE)));
    const before = listRows.length;
    listRows = listRows.filter((row) => codes.has(String(row.f12)) && !isChiNextCode(row.f12));
    if (listRows.length < before) {
      warnings.push(`已剔除 ${before - listRows.length} 只退市或非现行 A 股证券，股票池与东方财富 ${universe.tradeDate} 估值日报一致。`);
    }
  } catch (err) {
    warnings.push(`现行 A 股股票池校验失败（${err.message}），本次保留行情接口返回的全部证券，可能包含退市股。`);
  }

  const assembled = assemble({
    stocks: listRows,
    dividends: dividends.rows,
    cashflows,
    incomes,
    annualRoeRows: annualRoe.rows,
    latestYear,
    years,
  });
  assembled.meta = {
    latestYear,
    finYears: years,
    divYears: DIV_YEARS,
    universe: listRows.length,
    rowCount: assembled.stocks.length,
    listSource,
    warnings,
    definitions: {
      roe: `${latestYear} 年公告 ROE 优先采用年报加权 ROE（ROEJQ）；全部股票同时按「归母净利润/营业收入 × 营业收入/总资产 × 总资产/净资产」验算，公告缺失时使用验算值。公告值与验算值相差超过 0.1 个百分点标记为差异。`,
    },
    sourceNotes: [
      '股票池：东方财富行情中心按沪深主板、科创板、北交所分片抓取，不接入创业板；并用东方财富估值日报的现行 A 股代码剔除退市证券',
      '行情与估值：东方财富行情中心（A 股列表、最新价、市值、PE/PB/ROE、行业）',
      `分红明细：东方财富分红送配，报告期 ${divFrom} 起的现金分红记录`,
      `财务报表：东方财富现金流量表与利润表 ${years[years.length - 1]}–${years[0]} 年年报`,
      `ROE：东方财富财务指标接口 ${latestYear} 年报加权 ROE（ROEJQ）`,
      'ROE 验算：归母净利率 × 总资产周转率 × 杠杆乘数；总资产周转率采用营业收入÷年末总资产，杠杆乘数=总资产÷净资产',
    ],
  };

  await writeJsonAtomic(DATASET_FILE, assembled);
  dataset = assembled;
  state.status = 'ready';
  state.builtAt = assembled.generatedAt;
  state.count = assembled.stocks.length;
  state.percent = 100;
  state.phase = '完成';
  state.lastDurationMs = Date.now() - started;
  state.listSource = listSource;
  state.warnings = warnings;
  console.log(`[screener] 数据集构建完成：${assembled.stocks.length} 只股票，用时 ${state.lastDurationMs}ms`);
  if (warnings.length) console.log(`[screener] 降级提示：${warnings.join(' / ')}`);
  return assembled;
}

export const screenerService = {
  getStatus,
  getDataset: () => dataset,
  async ensureBuilt({ force = false } = {}) {
    if (state.status === 'building') return { building: true };
    const sinceSuccess = state.builtAt ? Date.now() - new Date(state.builtAt).getTime() : Infinity;
    if (!force && dataset && sinceSuccess < CACHE_TTL_MS) {
      return { cached: true };
    }
    // 手动重建也设最小间隔，避免短时间内反复抓取把数据源打到限流
    if (force && dataset && sinceSuccess < MIN_REBUILD_INTERVAL_MS) {
      return { throttled: true, retryAfterMs: MIN_REBUILD_INTERVAL_MS - sinceSuccess, status: getStatus() };
    }
    state.buildingPromise = build()
      .catch((err) => {
        state.status = 'error';
        state.error = err.message;
        console.error('[screener] 构建失败：', err.message);
      })
      .finally(() => {
        state.buildingPromise = null;
      });
    return { started: true };
  },
  async load() {
    const cached = await readJson(DATASET_FILE, null);
    if (cached?.stocks?.length) {
      dataset = cached;
      state.status = 'ready';
      state.builtAt = cached.generatedAt;
      state.count = cached.stocks.length;
      const age = Date.now() - new Date(cached.generatedAt).getTime();
      const fresh = age < CACHE_TTL_MS;
      console.log(`[screener] 载入缓存数据集：${cached.stocks.length} 只股票（${fresh ? '新鲜' : '已过期'}）`);
      return { loaded: true, fresh };
    }
    return { loaded: false };
  },
  async fileExists() {
    try {
      await fs.access(DATASET_FILE);
      return true;
    } catch {
      return false;
    }
  },
};
