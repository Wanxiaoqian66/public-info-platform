/* A 股股息筛选器 —— 条件筛选、排序、分页、导出 */

const state = {
  page: 1,
  pageSize: 50,
  sort: 'dividendYield',
  order: 'desc',
  meta: null,
  rows: [],
  industriesLoaded: false,
  pollTimer: null,
  expanded: new Set(),
};

const FILTER_IDS = [
  'yieldMin',
  'yieldMax',
  'payoutMin',
  'payoutMax',
  'fcfMin',
  'fcfAvgMin',
  'divStreakMin',
  'growthStreakMin',
  'marketCapMin',
  'peMax',
  'roeMin',
  'roeMax',
  'board',
  'industry',
  'q',
  'excludeFinancial',
  'positiveFcf',
  'excludeSt',
];

const COLUMNS = [
  { key: 'code', label: '代码', cls: 'code', sortable: true },
  { key: 'name', label: '名称', cls: 'name' },
  { key: 'industry', label: '行业' },
  { key: 'price', label: '现价', num: true, digits: 2, sortable: true },
  { key: 'dividendYield', label: '股息率%', num: true, digits: 2, sortable: true, strong: true },
  { key: 'payoutRatio', label: '派息率%', num: true, digits: 1, sortable: true },
  { key: 'fcfLatestYi', label: '自由现金流(亿)', num: true, digits: 1, sortable: true, signed: true },
  { key: 'fcfAvg3Yi', label: 'FCF 近3年均值(亿)', num: true, digits: 1, sortable: true, signed: true },
  { key: 'dividendStreak', label: '连续分红(年)', num: true, digits: 0, sortable: true },
  { key: 'dividendGrowthStreak', label: '连续增长(年)', num: true, digits: 0, sortable: true },
  { key: 'marketCapYi', label: '市值(亿)', num: true, digits: 0, sortable: true },
  { key: 'pe', label: 'PE', num: true, digits: 1, sortable: true },
  { key: 'roe', label: 'ROE%', num: true, digits: 1, sortable: true },
];

const PRESETS = [
  { label: '全部范围内股票', values: {} },
  { label: '高股息 ≥ 4%', values: { yieldMin: '4' } },
  { label: '连续分红 ≥ 5 年', values: { divStreakMin: '5' } },
  { label: '股息连续增长 ≥ 3 年', values: { growthStreakMin: '3', yieldMin: '2' } },
  { label: '年度 ROE ≥ 10%', values: { roeMin: '10' } },
  {
    label: '现金奶牛',
    values: { yieldMin: '2.5', divStreakMin: '5', fcfMin: '0', fcfAvgMin: '10', excludeFinancial: '1' },
  },
];

const $ = (id) => document.getElementById(id);
const num = (v, digits = 2) =>
  v === null || v === undefined || Number.isNaN(v)
    ? '—'
    : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const timeText = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 3000);
}

/* ---------------- 参数收集 ---------------- */

function collectParams(includePaging = true) {
  const params = new URLSearchParams();
  for (const id of FILTER_IDS) {
    const el = $(id);
    if (!el) continue;
    if (el.type === 'checkbox') {
      if (el.checked) params.set(id, '1');
    } else if (el.value !== '') {
      params.set(id, el.value);
    }
  }
  params.set('sort', state.sort);
  params.set('order', state.order);
  if (includePaging) {
    params.set('page', String(state.page));
    params.set('pageSize', String(state.pageSize));
  }
  return params;
}

/* ---------------- 构建状态 ---------------- */

function setStatusBadge(mode, text) {
  $('status-badge').dataset.mode = mode;
  $('status-text').textContent = text;
}

function showBuild(status) {
  $('build-panel').style.display = '';
  $('build-percent').textContent = `${status.percent ?? 0}%`;
  $('progress-bar').style.width = `${status.percent ?? 0}%`;
  $('build-phase').textContent = `${status.phase || '准备中'}… 正在抓取沪深主板、科创板与北交所股票的行情、分红与财务报表`;
  setStatusBadge('partial', '正在构建数据集');
}

function hideBuild() {
  $('build-panel').style.display = 'none';
}

function showWarnings(warnings, listSource) {
  const panel = $('warn-panel');
  if (!warnings || warnings.length === 0) {
    panel.style.display = 'none';
    return;
  }
  panel.style.display = '';
  $('warn-source').textContent = listSource ? `行情来源：${listSource}` : '';
  $('warn-list').innerHTML = warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('');
}

async function pollStatus() {
  const res = await fetch('/api/screener/status', { cache: 'no-store' });
  const status = await res.json();
  if (status.status === 'ready') {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
    hideBuild();
    setStatusBadge('live', '数据集就绪');
    await loadResults();
    return status;
  }
  if (status.status === 'error') {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
    // 已有数据集时仍然展示结果，只提示本次刷新失败
    setStatusBadge('partial', '本次刷新失败，显示上次数据集');
    showWarnings(
      [
        `最近一次构建失败：${status.error || '未知错误'}`,
        `上次成功的数据集生成于 ${timeText(status.builtAt)}，页面仍可正常筛选与导出。`,
        '若提示网络类错误（fetch failed / UND_ERR_SOCKET），通常是数据源对短时间内的密集请求做了限流，等待几分钟后再点「重建数据」即可。',
      ],
      status.listSource,
    );
    if (status.builtAt) await loadResults().catch(() => {});
    else toast(`数据集构建失败：${status.error || ''}`);
    return status;
  }
  showBuild(status);
  return status;
}

function startPolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(() => pollStatus().catch(() => {}), 1500);
}

/* ---------------- 结果渲染 ---------------- */

async function loadResults() {
  const params = collectParams();
  const res = await fetch(`/api/screener?${params}`, { cache: 'no-store' });
  if (res.status === 202) {
    const body = await res.json();
    showBuild(body.status || { percent: 0 });
    startPolling();
    return;
  }
  if (!res.ok) {
    toast(`加载失败：HTTP ${res.status}`);
    return;
  }
  const data = await res.json();
  state.meta = data.meta;
  state.rows = data.rows;
  state.expanded.clear();
  renderMeta(data.meta, data.total);
  showWarnings(data.meta?.warnings, data.meta?.listSource);
  renderHint(data.financialExcluded);
  renderIndustryOptions(data.industries);
  renderTable(data);
  renderPager(data);
  renderRoeAudit(data.roeAudit);
}

function renderMeta(meta, total) {
  if (!meta) return;
  $('built-at').textContent = timeText(meta.generatedAt);
  $('fiscal-year').textContent = `${meta.latestYear || meta.fiscalYear || '—'} 年报`;
  $('meta-sub').textContent = `覆盖 ${meta.universe || meta.rowCount || 0} 只 A 股（不含创业板） · 财年 ${meta.latestYear || '—'} · 数据更新 ${timeText(meta.generatedAt)}`;
  $('footer-meta').textContent = `筛选结果 ${total} 只 · 数据集生成于 ${timeText(meta.generatedAt)}`;
  if (!$('defs').dataset.filled) {
    const defs = [
      ['股息率', meta.definitions?.dividendYield],
      ['派息率', meta.definitions?.payoutRatio],
      ['自由现金流', meta.definitions?.freeCashFlow],
      ['持续股息支付', meta.definitions?.dividendStreak],
      ['持续股息增长', meta.definitions?.dividendGrowthStreak],
      ['ROE', meta.definitions?.roe],
    ];
    $('defs').innerHTML = [
      ...defs.filter(([, v]) => v).map(([k, v]) => `<li><strong>${escapeHtml(k)}</strong>：${escapeHtml(v)}</li>`),
      ...(meta.sourceNotes || []).map((n) => `<li>${escapeHtml(n)}</li>`),
      '<li>银行、保险、证券等金融行业的「经营现金流 − 资本开支」受存贷款规模驱动，不具可比性（表中带 <sup class="fin-mark">†</sup> 标注）。它们默认包含在结果里，如需只看非金融企业可勾选「排除金融行业」；勾选后若仍有金融股符合其它条件，页面会给出提示与一键恢复。</li>',
      '<li>自由现金流受单年资本开支与大额投资影响，波动可能很大，建议同时参考「近 3 年均值」。</li>',
      '<li>派息率标红表示超过 100%，即当年现金分红高于当年归母净利润（多来自中期/特别分红或动用留存收益）。</li>',
      '<li>股息率按「最近完整财年已实施或已宣告的现金分红」计算；跨年度实施的中期分红按报告期归集到对应财年。</li>',
    ].join('');
    $('defs').dataset.filled = '1';
  }
}

function renderIndustryOptions(industries) {
  if (state.industriesLoaded || !industries?.length) return;
  const select = $('industry');
  const current = select.value;
  select.innerHTML =
    '<option value="">全部行业</option>' +
    industries.map((i) => `<option value="${escapeHtml(i.name)}">${escapeHtml(i.name)}（${i.count}）</option>`).join('');
  select.value = current;
  state.industriesLoaded = true;
}

/** 「排除金融行业」过滤掉了多少只本可入选的股票 —— 提示用户，避免静默隐藏银行等高股息板块 */
function renderHint(financialExcluded) {
  const bar = $('hint-bar');
  if (!financialExcluded || financialExcluded <= 0) {
    bar.style.display = 'none';
    return;
  }
  $('hint-text').textContent = `另有 ${financialExcluded} 只银行 / 保险 / 证券股票符合当前其它条件，被「排除金融行业」过滤掉了。`;
  bar.style.display = '';
}

function renderTable(data) {
  $('result-title').textContent = `筛选结果（${data.total} 只）`;
  $('page-info').textContent = data.total
    ? `第 ${data.page} / ${data.pages} 页 · 每页 ${data.pageSize} 条`
    : '没有符合条件的股票';

  if (!data.rows.length) {
    $('result-table').innerHTML =
      '<div class="empty">没有符合当前条件的股票，试着放宽某个条件（例如把「连续分红年数」或「自由现金流」调低）。</div>';
    return;
  }

  const head = COLUMNS.map((c) => {
    const active = state.sort === c.key;
    const arrow = active ? `<span class="arrow">${state.order === 'asc' ? '▲' : '▼'}</span>` : '';
    return `<th class="${c.num ? 'right' : ''}" ${c.sortable ? `data-sort="${c.key}"` : ''}>${escapeHtml(c.label)}${arrow}</th>`;
  }).join('');

  const body = data.rows
    .map((r) => {
      const cells = COLUMNS.map((c) => {
        const v = r[c.key];
        if (c.num) {
          const overPayout = c.key === 'payoutRatio' && v !== null && v > 100;
          const cls = ['num', (c.signed && v < 0) || overPayout ? 'neg' : '', c.strong ? 'strong' : ''].join(' ');
          const finMark =
            (c.key === 'fcfLatestYi' || c.key === 'fcfAvg3Yi') && !r.fcfApplicable ? '<sup class="fin-mark">†</sup>' : '';
          const roeMark = c.key === 'roe' && r.roeMismatch ? '<sup class="roe-mark" title="公告值与公式验算值存在差异">‡</sup>' : '';
          const text = c.key === 'payoutRatio' && v === null ? '—' : num(v, c.digits);
          return `<td class="${cls}${c.key === 'roe' && r.roeMismatch ? ' roe-diff-cell' : ''}">${text}${finMark}${roeMark}</td>`;
        }
        if (c.key === 'name') {
          const flag = r.fcfApplicable ? '' : ' <span class="tag warn">金融</span>';
          return `<td class="${c.cls || ''}">${escapeHtml(v)}${flag}</td>`;
        }
        return `<td class="${c.cls || ''}">${escapeHtml(v ?? '—')}</td>`;
      }).join('');
      const history = (r.dividendHistory || [])
        .map((h) => {
          const width = Math.min(100, Math.max(2, (h.dps / Math.max(...r.dividendHistory.map((x) => x.dps), 0.01)) * 100));
          return `<div class="history-item"><div class="history-year">${h.year}${h.pending ? '·预案' : ''}</div>
            <div class="history-dps">${h.dps ? num(h.dps, 2) : '—'}</div>
            <div class="history-bar" style="width:${h.dps ? width : 0}%"></div></div>`;
        })
        .join('');
      return `
        <tr data-code="${escapeHtml(r.code)}">
          ${cells}
        </tr>
        <tr class="history-row" data-history="${escapeHtml(r.code)}" style="display:none">
          <td colspan="${COLUMNS.length}">
            <div class="history-list">
              ${history}
              <div class="history-item" style="min-width:150px;text-align:left">
                <div class="history-year">附加信息</div>
                <div class="history-dps" style="font-weight:600;font-size:12px">
                  板块 ${escapeHtml(r.board)} · 净利润 ${num(r.netProfitLatestYi, 1)} 亿 · 经营现金流 ${num(r.ocfLatestYi, 1)} 亿 · 资本开支 ${num(r.capexLatestYi, 1)} 亿
                </div>
                <div class="history-year" style="margin-top:4px">
                  ROE：公告 ${num(r.roeAnnounced, 2)}% · 验算 ${num(r.roeCalc, 2)}% · ${escapeHtml(r.roeVerification || '无法验算')}
                </div>
              </div>
            </div>
          </td>
        </tr>`;
    })
    .join('');

  const table = `<table class="sortable"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  const host = $('result-table');
  host.innerHTML = table;

  host.querySelectorAll('th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sort === key) state.order = state.order === 'desc' ? 'asc' : 'desc';
      else {
        state.sort = key;
        state.order = 'desc';
      }
      state.page = 1;
      loadResults();
    });
  });

  host.querySelectorAll('tr[data-code]').forEach((tr) => {
    tr.addEventListener('click', () => {
      const code = tr.dataset.code;
      const detail = host.querySelector(`tr[data-history="${code}"]`);
      if (!detail) return;
      const show = detail.style.display === 'none';
      detail.style.display = show ? '' : 'none';
      tr.style.background = show ? 'var(--panel-2)' : '';
    });
  });
}

function renderRoeAudit(audit) {
  const panel = $('roe-audit-panel');
  const host = $('roe-audit-table');
  if (!audit) {
    panel.style.display = 'none';
    host.innerHTML = '';
    return;
  }
  panel.style.display = '';
  $('roe-audit-meta').textContent = `公告 ${audit.officialCount} · 验算 ${audit.formulaCount} · 差异 ${audit.mismatchCount} · 容差 ±${audit.tolerancePp}pp`;
  $('roe-audit-summary').innerHTML =
    `<div>当前筛选结果共 ${audit.total} 只；成功验算 ${audit.formulaCount} 只，公告缺失但已用公式补值 ${audit.formulaOnlyCount} 只，无法验算 ${audit.unableCount} 只。</div>` +
    `<div>公告值与公式验算值相差超过 ${audit.tolerancePp} 个百分点时列为差异；结果表中的 ROE 带 <sup class="roe-mark">‡</sup> 表示该行存在差异。</div>`;
  if (!audit.rows.length) {
    host.innerHTML = '<div class="empty" style="padding:18px">当前结果中没有 ROE 差异或公告缺失记录。</div>';
    return;
  }
  const rows = audit.rows
    .map(
      (r) => `<tr>
        <td class="code">${escapeHtml(r.code)}</td>
        <td class="name">${escapeHtml(r.name)}</td>
        <td>${r.roeYear ?? '—'}</td>
        <td class="num">${num(r.roeAnnounced, 2)}</td>
        <td class="num">${num(r.roeCalc, 2)}</td>
        <td class="num ${r.roeDiffPp < 0 ? 'neg' : r.roeDiffPp > 0 ? 'pos' : ''}">${num(r.roeDiffPp, 2)}</td>
        <td class="num">${num(r.roeNetMarginPct, 2)}</td>
        <td class="num">${num(r.roeAssetTurnover, 4)}</td>
        <td class="num">${num(r.roeLeverage, 4)}</td>
        <td>${escapeHtml(r.roeVerification || '—')}</td>
      </tr>`,
    )
    .join('');
  host.innerHTML = `<table>
    <thead><tr><th>代码</th><th>名称</th><th>年度</th><th class="right">公告 ROE%</th><th class="right">验算 ROE%</th><th class="right">差异(pp)</th><th class="right">归母净利率%</th><th class="right">总资产周转率</th><th class="right">杠杆乘数</th><th>状态</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderPager(data) {
  const pager = $('pager');
  if (data.total <= data.pageSize) {
    pager.innerHTML = '';
    return;
  }
  pager.innerHTML = `
    <button type="button" data-page="1" ${data.page === 1 ? 'disabled' : ''}>« 首页</button>
    <button type="button" data-page="${data.page - 1}" ${data.page === 1 ? 'disabled' : ''}>‹ 上一页</button>
    <span class="page-now">第 ${data.page} / ${data.pages} 页</span>
    <button type="button" data-page="${data.page + 1}" ${data.page >= data.pages ? 'disabled' : ''}>下一页 ›</button>
    <button type="button" data-page="${data.pages}" ${data.page >= data.pages ? 'disabled' : ''}>末页 »</button>
    <select id="page-size" style="padding:6px 8px;border-radius:8px;border:1px solid var(--border);background:var(--panel);color:var(--text);font-family:inherit">
      ${[25, 50, 100].map((n) => `<option value="${n}" ${state.pageSize === n ? 'selected' : ''}>每页 ${n} 条</option>`).join('')}
    </select>`;
  pager.querySelectorAll('button[data-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const page = Number(btn.dataset.page);
      if (page >= 1 && page <= data.pages) {
        state.page = page;
        loadResults();
      }
    });
  });
  pager.querySelector('#page-size').addEventListener('change', (e) => {
    state.pageSize = Number(e.target.value);
    state.page = 1;
    loadResults();
  });
}

/* ---------------- 交互 ---------------- */

function renderPresets() {
  $('presets').innerHTML = PRESETS.map(
    (p, i) => `<button class="win-btn" type="button" data-preset="${i}">${escapeHtml(p.label)}</button>`,
  ).join('');
  $('presets').querySelectorAll('button[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = PRESETS[Number(btn.dataset.preset)];
      resetFilters({ keepSwitches: true });
      for (const [key, value] of Object.entries(preset.values)) {
        const el = $(key);
        if (!el) continue;
        if (el.type === 'checkbox') el.checked = value === '1';
        else el.value = value;
      }
      toast(`已应用预设：${preset.label}`);
      state.page = 1;
      loadResults();
    });
  });
}

function resetFilters({ keepSwitches = false } = {}) {
  for (const id of FILTER_IDS) {
    const el = $(id);
    if (!el) continue;
    if (el.type === 'checkbox') {
      if (!keepSwitches) el.checked = id !== 'positiveFcf';
    } else if (el.tagName === 'SELECT') {
      el.value = '';
    } else {
      el.value = '';
    }
  }
  if (!keepSwitches) {
    $('excludeFinancial').checked = false;
    $('excludeSt').checked = true;
  }
}

$('apply-btn').addEventListener('click', () => {
  state.page = 1;
  loadResults();
});
$('hint-action').addEventListener('click', () => {
  $('excludeFinancial').checked = false;
  state.page = 1;
  loadResults();
});
$('reset-btn').addEventListener('click', () => {
  resetFilters();
  state.page = 1;
  loadResults();
});
$('export-btn').addEventListener('click', () => {
  const params = collectParams(false);
  window.location.href = `/api/screener/export.csv?${params}`;
});
$('rebuild-btn').addEventListener('click', async () => {
  $('rebuild-btn').disabled = true;
  $('rebuild-label').textContent = '重建中…';
  try {
    const res = await fetch('/api/screener/build', { method: 'POST' });
    const body = await res.json();
    if (body.throttled) {
      const minutes = Math.ceil((body.retryAfterMs || 0) / 60000);
      toast(`数据集 ${Math.ceil((Date.now() - new Date(body.status.builtAt).getTime()) / 60000)} 分钟前刚构建，请约 ${minutes} 分钟后再试`);
      return;
    }
    showBuild(body.status || { percent: 0, phase: '开始构建' });
    startPolling();
  } finally {
    setTimeout(() => {
      $('rebuild-btn').disabled = false;
      $('rebuild-label').textContent = '重建数据';
    }, 1500);
  }
});
document.querySelectorAll('.filters input, .filters select').forEach((el) => {
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      state.page = 1;
      loadResults();
    }
  });
});

/* ---------------- 启动 ---------------- */

renderPresets();
(async () => {
  const status = await pollStatus().catch(() => null);
  if (status && status.status !== 'ready') startPolling();
})();
