/* 即时公共信息平台 — 前端看板（零依赖，原生 SVG 图表） */

const state = {
  snapshot: null,
  modulesMeta: { active: [], planned: [] },
  activeModuleId: null,
  startYear: 2001,
  rangeByModule: {},
  chartWindows: {},
  seriesSelections: {},
  loading: false,
  lastFetchAt: null,
  pollTimer: null,
  countdownTimer: null,
  tick: 0,
};

const $ = (id) => document.getElementById(id);

/* ---------------- 工具函数 ---------------- */

const num = (v, digits = 1) =>
  v === null || v === undefined || Number.isNaN(v)
    ? '—'
    : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: digits });

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function timeText(iso, withDate = true) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  const t = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  return withDate ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${t}` : t;
}

function relativeText(iso) {
  if (!iso) return '—';
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return '—';
  const s = Math.round(diff / 1000);
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时前`;
  return `${Math.round(s / 86400)} 天前`;
}

function toast(message) {
  const t = $('toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => t.classList.remove('show'), 3200);
}

const yearOf = (label) => {
  const m = String(label).match(/(\d{4})/);
  return m ? Number(m[1]) : null;
};

/* ---------------- 数据获取 ---------------- */

async function fetchSnapshot(force = false) {
  if (state.loading) return;
  state.loading = true;
  setRefreshBusy(true);
  try {
    const res = await fetch(`/api/snapshot${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.snapshot = data;
    state.lastFetchAt = new Date().toISOString();
    if (!state.activeModuleId || !data.modules?.some((m) => m.id === state.activeModuleId)) {
      state.activeModuleId = data.modules?.[0]?.id ?? null;
    }
    render();
    if (force) toast('已从公开数据源重新抓取最新数据');
    schedulePoll();
  } catch (err) {
    setStatusBadge('error', `连接失败：${err.message}`);
    toast(`获取数据失败：${err.message}`);
  } finally {
    state.loading = false;
    setRefreshBusy(false);
  }
}

async function fetchModuleMeta() {
  try {
    const res = await fetch('/api/modules', { cache: 'no-store' });
    if (res.ok) state.modulesMeta = await res.json();
  } catch {
    /* 元数据失败不影响主流程 */
  }
}

function schedulePoll() {
  clearInterval(state.pollTimer);
  const interval = Math.max(15000, state.snapshot?.clientPollMs ?? 60000);
  state.pollTimer = setInterval(() => fetchSnapshot(false), interval);
}

function setRefreshBusy(busy) {
  const btn = $('refresh-btn');
  btn.disabled = busy;
  btn.classList.toggle('spinning', busy);
  $('refresh-label').textContent = busy ? '抓取中…' : '立即更新';
}

function setStatusBadge(mode, text) {
  const badge = $('status-badge');
  badge.dataset.mode = mode;
  $('status-text').textContent = text;
}

/* ---------------- 渲染：整体 ---------------- */

function render() {
  const s = state.snapshot;
  if (!s) return;

  $('loading-state')?.remove();

  const modeText = {
    live: '实时在线',
    partial: '部分数据源异常',
    stale: '数据源暂不可用（显示上次快照）',
  }[s.mode] || s.mode;
  setStatusBadge(s.mode, modeText);

  $('snapshot-time').textContent = timeText(s.generatedAt);
  $('brand-sub').textContent = `公开数据源 · 每 ${Math.round((s.refreshIntervalMs ?? 300000) / 60000)} 分钟巡检 · 发布即更新`;
  $('footer-meta').textContent = `快照生成于 ${timeText(s.generatedAt)} · 数据源 ${s.summary.sourcesOk}/${s.summary.sources} 正常`;
  $('event-count').textContent = `${s.eventCount ?? 0} 条记录`;

  renderTabs();
  renderModule();
  renderEvents();
  renderModuleList();
  renderRuntime();
  renderAccess();
  startCountdown();
}

function renderTabs() {
  const nav = $('module-tabs');
  const active = state.snapshot.modules || [];
  const planned = state.modulesMeta.planned || [];
  const items = [
    ...active.map((m) => ({
      id: m.id,
      label: m.title,
      tag: m.asOf?.quarterLabel || '已上线',
      planned: false,
      active: m.id === state.activeModuleId,
    })),
    ...planned.map((m) => ({ id: m.id, label: m.title, tag: '即将上线', planned: true, active: false })),
  ];
  nav.innerHTML = items
    .map(
      (it) => `<button class="tab${it.active ? ' active' : ''}" data-id="${escapeHtml(it.id)}" ${
        it.planned ? 'data-planned="1"' : ''
      } type="button">${escapeHtml(it.label)}<span class="tab-tag">${escapeHtml(it.tag)}</span></button>`,
    )
    .join('');
  nav.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.planned) return toast('该模块已在规划中，可参考 README 的扩展说明自行接入');
      state.activeModuleId = btn.dataset.id;
      renderTabs();
      renderModule();
    });
  });
}

/* ---------------- 渲染：模块主体 ---------------- */

function currentModule() {
  return (state.snapshot.modules || []).find((m) => m.id === state.activeModuleId) || state.snapshot.modules?.[0];
}

function applyRange(list, key, startYear) {
  if (startYear === 'all') return list;
  return list.filter((item) => {
    const raw = item && typeof item === 'object' ? item[key] : item;
    const y = yearOf(raw);
    return y === null || y >= startYear;
  });
}

function sliceChart(spec, startYear) {
  if (spec.ignoreRange || startYear === 'all' || !spec.x) return spec;
  let first = spec.x.findIndex((label) => (yearOf(label) ?? 0) >= startYear);
  if (first < 0) first = 0;
  const cut = (arr) => (Array.isArray(arr) ? arr.slice(first) : arr);
  const next = { ...spec, x: cut(spec.x) };
  if (spec.series) next.series = spec.series.map((s2) => ({ ...s2, values: cut(s2.values) }));
  if (spec.bars) next.bars = { ...spec.bars, values: cut(spec.bars.values) };
  if (spec.line) next.line = { ...spec.line, values: cut(spec.line.values) };
  if (spec.markers) {
    next.markers = spec.markers.filter((mk) => (yearOf(mk.x) ?? 0) >= (yearOf(spec.x[first]) ?? 0));
  }
  return next;
}

function renderModule() {
  const m = currentModule();
  const host = $('content');
  if (!m) {
    host.innerHTML = '<div class="panel"><div class="empty">暂无可用模块</div></div>';
    return;
  }

  if (m.status !== 'ok' && (!m.charts || m.charts.length === 0)) {
    host.innerHTML = `<div class="module-head"><div><h2>${escapeHtml(m.title)}</h2>
      <p>模块当前不可用：${escapeHtml(m.error || m.staleReason || '数据源异常')}</p></div></div>`;
    return;
  }

  const presets =
    m.rangePresets && m.rangePresets.length
      ? m.rangePresets
      : [
          { value: 2001, label: '2001 年入世起' },
          { value: 'all', label: '全部历史' },
          { value: 2006, label: '2006 年起' },
        ];
  if (state.rangeByModule[m.id] === undefined) state.rangeByModule[m.id] = presets[0].value;
  const startYear = state.rangeByModule[m.id];
  state.startYear = startYear;
  const charts = (m.charts || []).map((c) => sliceChart(c, startYear));
  const tables = (m.tables || []).map((t) => ({
    ...t,
    rows: t.ignoreRange
      ? t.rows
      : applyRange(t.rows, t.rows[0] && t.rows[0].year !== undefined ? 'year' : 'reportedLabel', startYear),
  }));

  const rangeOptions = presets;

  const spanById = {

    'quarterly-yoy': 'span-2',
    'quarterly-level': 'span-2',
    'industry-structure': 'span-2',
  };

  host.innerHTML = `
    <div class="module-head">
      <div>
        <h2>${escapeHtml(m.title)}</h2>
        <p>${escapeHtml(m.subtitle)}</p>
        <div class="chip-row">
          ${(m.tags || []).map((t) => `<span class="chip online">${escapeHtml(t)}</span>`).join('')}
          <span class="chip">数据源：${(m.sourcesStatus || []).filter((s) => s.ok).length}/${(m.sourcesStatus || []).length} 正常</span>
          ${m.lastChangeAt ? `<span class="chip online">最近一次数据更新 ${timeText(m.lastChangeAt)}</span>` : ''}
        </div>
      </div>
      <div class="asof">
        <span>最新期次</span>
        <strong>${escapeHtml(m.asOf?.periodLabel || m.asOf?.quarterLabel || '—')}</strong>
        <span>数据起始 ${escapeHtml(m.asOf?.coverageStart || '—')}${
          m.asOf?.wtoDate ? ` · 入世 ${escapeHtml(m.asOf.wtoDate)}` : ''
        }</span>
      </div>
    </div>

    <div class="cards">
      ${(m.cards || [])
        .map(
          (c) => `
        <div class="card" data-accent="${escapeHtml(c.accent || 'blue')}">
          <div class="card-label">${escapeHtml(c.label)}</div>
          <div class="card-value">${escapeHtml(c.value)}</div>
          <div class="card-row">
            ${
              c.delta === null || c.delta === undefined
                ? ''
                : `<span class="delta ${c.delta > 0 ? 'up' : c.delta < 0 ? 'down' : ''}">${
                    c.delta > 0 ? '▲' : c.delta < 0 ? '▼' : ''
                  } ${num(Math.abs(c.delta), 1)}${escapeHtml(c.deltaUnit || '')}</span>`
            }
            ${c.deltaLabel ? `<span class="delta-label">${escapeHtml(c.deltaLabel)}</span>` : ''}
          </div>
          ${c.hint ? `<div class="card-hint">${escapeHtml(c.hint)}</div>` : ''}
        </div>`,
        )
        .join('')}
    </div>

    <div class="chart-grid">
      ${charts
        .map(
          (c) =>
            `<div class="chart-panel ${
              c.span === 1 ? 'span-1' : c.span === 2 ? 'span-2' : spanById[c.id] || 'span-2'
            }" data-chart="${escapeHtml(c.id)}"></div>`,
        )
        .join('')}
    </div>

    ${tables
      .map(
        (t) => `
      <div class="table-panel">
        <div class="panel-head">
          <div>
            <h2>${escapeHtml(t.title)}</h2>
          </div>
          <span class="panel-sub">${escapeHtml(t.subtitle || '')} · ${t.rows.length} 行${(() => {
            const key = t.exportKey || t.id.replace(/-table$/, '').split('-').pop();
            return (m.exportKeys || []).includes(key)
              ? ` · <a href="/api/export/${encodeURIComponent(m.id)}/${key}.csv">⬇ 导出 CSV</a>`
              : '';
          })()}</span>
        </div>
        <div class="table-scroll" style="max-height:360px">${renderTable(t)}</div>
      </div>`,
      )
      .join('')}

    <div class="panel">
      <div class="panel-head"><h2>数据源与口径说明</h2><span class="panel-sub">公开渠道 · 可核查</span></div>
      <div class="source-list">
        ${(m.sourcesStatus || []).map(renderSource).join('')}
      </div>
      <ul class="notes">${(m.notes || []).map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>
    </div>

    <div class="panel">
      <div class="panel-head"><h2>时间范围</h2><span class="panel-sub">图表与表格同步过滤</span></div>
      <div style="padding:0 16px 16px;display:flex;gap:8px;flex-wrap:wrap">
        ${rangeOptions
          .map((o) => {
            const value = String(o.value);
            return `<button class="tab${
              String(state.rangeByModule[m.id]) === value ? ' active' : ''
            }" data-range="${escapeHtml(value)}" type="button">${escapeHtml(o.label)}</button>`;
          })
          .join('')}
      </div>
    </div>
  `;

  host.querySelectorAll('[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.range;
      state.rangeByModule[m.id] = raw === 'all' ? 'all' : Number(raw);
      state.chartWindows = {};
      renderModule();
    });
  });

  charts.forEach((spec) => {
    const holder = host.querySelector(`[data-chart="${spec.id}"]`);
    if (holder) renderChart(holder, spec);
  });

  window.removeEventListener('resize', onResize);
  window.addEventListener('resize', onResize);
}

let resizeTimer = null;
function onResize() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const m = currentModule();
    if (!m) return;
    (m.charts || []).map((c) => sliceChart(c, state.startYear)).forEach((spec) => {
      const holder = document.querySelector(`[data-chart="${spec.id}"]`);
      if (holder) renderChart(holder, spec);
    });
  }, 220);
}

function renderSource(s) {
  const ok = s.ok ? '1' : '0';
  const optional = s.optional ? '1' : '0';
  return `
    <div class="source" data-ok="${ok}" data-optional="${optional}">
      <span class="light"></span>
      <div>
        <div class="source-name">
          ${escapeHtml(s.name)}
          ${s.optional ? '<span class="source-role">备用源</span>' : ''}
        </div>
        <div class="source-meta">
          ${escapeHtml(s.role || '')}
          ${s.coverage ? ` · 覆盖 <code>${escapeHtml(s.coverage)}</code>` : ''}
          ${s.homepage ? ` · <a href="${escapeHtml(s.homepage)}" target="_blank" rel="noreferrer">数据源主页</a>` : ''}
        </div>
        ${s.error ? `<div class="source-error">${escapeHtml(s.error)}</div>` : ''}
      </div>
      <div class="source-side">${s.ok ? '正常' : '不可用'}${s.latencyMs ? `<br />${s.latencyMs} ms` : ''}</div>
    </div>`;
}

function renderTable(t) {
  if (!t.rows.length) return '<div class="empty">该时间范围内暂无数据</div>';
  const head = t.columns
    .map((c) => `<th class="${c.align === 'right' ? 'right' : ''}">${escapeHtml(c.label)}</th>`)
    .join('');
  const body = t.rows
    .map((row) => {
      const cells = t.columns
        .map((c) => {
          const v = row[c.key];
          if (v === null || v === undefined) return `<td class="right na">—</td>`;
          if (c.format === 'number') {
            const cls = [c.align === 'right' ? 'right' : '', c.signed ? (v > 0 ? 'pos' : v < 0 ? 'neg' : '') : ''].join(' ');
            return `<td class="${cls}">${num(v, c.digits ?? 1)}</td>`;
          }
          return `<td>${escapeHtml(v)}</td>`;
        })
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/* ---------------- 渲染：侧栏 ---------------- */

function renderEvents() {
  const events = state.snapshot.events || [];
  const host = $('events');
  if (!events.length) {
    host.innerHTML = `<li><div class="empty">暂无新数据发布事件。<br />平台每次巡检都会比对上一份快照，一旦数据源出现新期次或数值修订，会自动记录在这里。</div></li>`;
    return;
  }
  host.innerHTML = events
    .slice(0, 12)
    .map(
      (e) => `
    <li>
      <div class="event-title"><span class="event-level ${escapeHtml(e.level)}">${
        e.level === 'release' ? '新数据' : '修订'
      }</span>${escapeHtml(e.title)}</div>
      <div class="event-meta">${timeText(e.at)} · ${relativeText(e.at)}${e.detail ? ` · ${escapeHtml(e.detail)}` : ''}</div>
    </li>`,
    )
    .join('');
}

function renderModuleList() {
  const active = state.snapshot.modules || [];
  const planned = state.modulesMeta.planned || [];
  $('module-list').innerHTML = [
    ...active.map(
      (m) => `<li>${escapeHtml(m.title)}<span class="state ${m.status === 'ok' ? 'live' : ''}">${
        m.status === 'ok' ? '运行中' : '异常'
      }</span></li>`,
    ),
    ...planned.map((m) => `<li>${escapeHtml(m.title)}<span class="state">规划中</span></li>`),
  ].join('');
}

function renderRuntime() {
  const s = state.snapshot;
  const sched = s.scheduler || {};
  $('scheduler-state').textContent = sched.running ? '巡检中' : '待机';
  const rows = [
    ['数据快照', timeText(s.generatedAt)],
    ['距今', relativeText(s.generatedAt)],
    ['巡检间隔', `${Math.round((s.refreshIntervalMs ?? 0) / 60000)} 分钟`],
    ['本进程巡检次数', `${sched.runCount ?? 0} 次`],
    ['最近成功', timeText(sched.lastSuccessAt)],
    ['耗时', sched.lastDurationMs ? `${sched.lastDurationMs} ms` : '—'],
    ['模块', `${s.summary.modulesOk}/${s.summary.modules}`],
    ['数据源', `${s.summary.sourcesOk}/${s.summary.sources}`],
    ['事件记录', `${s.eventCount ?? 0}`],
  ];
  $('runtime-kv').innerHTML = rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('');
}

/* ---------------- 手机访问 ---------------- */

async function renderAccess() {
  const host = $('lan-body');
  if (!host) return;
  try {
    const res = await fetch('/api/access', { cache: 'no-store' });
    const info = await res.json();
    if (info.lanEnabled && info.urls.length > 0) {
      const url = info.urls[0];
      $('lan-state').textContent = info.tokenProtected ? '外网需密码' : '局域网已开启';
      host.innerHTML = `
        <div class="lan-qr">
          ${
            info.qrAvailable
              ? `<img src="/api/qr.png?u=${encodeURIComponent(url)}" alt="扫码在手机上打开" />`
              : '<div class="empty">二维码服务暂不可用，请手动输入下方地址</div>'
          }
          <a class="lan-url" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${escapeHtml(url)}</a>
        </div>
        <ol class="lan-steps">
          <li>手机连接与电脑相同的 Wi-Fi（<strong>内网免密码</strong>）</li>
          <li>用相机或微信扫上面的二维码</li>
          <li>或在手机浏览器中直接输入该地址</li>
        </ol>
        ${
          info.tokenProtected
            ? '<div class="lan-warn">外部网络（手机流量、异地 Wi-Fi）访问时会要求输入访问密码；密码保存在 <code>data/auth.json</code>，改完重启服务生效。</div>'
            : ''
        }
        ${
          info.publicUrl
            ? `<div class="lan-warn" style="background:var(--green-soft);border-color:rgba(5,150,105,.3)">
                 公网地址（隧道已开启，外部访问需输入密码）：<code><a href="${escapeHtml(info.publicUrl)}" target="_blank" rel="noreferrer">${escapeHtml(info.publicUrl)}</a></code>
               </div>`
            : ''
        }
        ${info.urls.length > 1 ? `<div class="lan-steps">其它网卡：${info.urls.slice(1).map((u) => escapeHtml(u)).join('、')}</div>` : ''}`;
    } else {
      $('lan-state').textContent = '仅本机可访问';
      host.innerHTML = `
        <div class="lan-warn">
          当前服务只监听本机（127.0.0.1），手机无法访问。用下面的命令重启即可开启局域网访问：
          <code>${escapeHtml(info.startCommand || 'node server/server.js --lan')}</code>
        </div>
        <ol class="lan-steps">
          ${info.urls.length ? `<li>开启后手机访问：<strong>${escapeHtml(info.urls[0])}</strong></li>` : ''}
          <li>手机需与电脑连接同一个 Wi-Fi</li>
        </ol>`;
    }
  } catch {
    $('lan-state').textContent = '检测失败';
    host.innerHTML = '<div class="empty">无法获取访问信息</div>';
  }
}

function startCountdown() {
  clearInterval(state.countdownTimer);
  const interval = Math.max(15000, state.snapshot?.clientPollMs ?? 60000);
  state.countdownTimer = setInterval(() => {
    const elapsed = Date.now() - new Date(state.lastFetchAt || Date.now()).getTime();
    const left = Math.max(0, Math.round((interval - elapsed) / 1000));
    $('next-refresh').textContent = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
    if (state.tick % 15 === 0) {
      $('snapshot-time').textContent = timeText(state.snapshot?.generatedAt);
      const rel = relativeText(state.snapshot?.generatedAt);
      $('brand-sub').textContent = `公开数据源 · 快照${rel} · 每 ${Math.round((state.snapshot?.refreshIntervalMs ?? 300000) / 60000)} 分钟巡检`;
    }
    state.tick += 1;
  }, 1000);
}

/* ---------------- 图表渲染 ---------------- */

const svgEsc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function niceTicks(min, max, count = 5) {
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  const rawStep = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  // 标准刻度阶梯：1 / 2 / 2.5 / 5 / 10，取与目标步长最接近的一档
  const ladder = [1, 2, 2.5, 5, 10];
  const step =
    ladder.reduce((best, c) =>
      Math.abs(Math.log(c / norm)) < Math.abs(Math.log(best / norm)) ? c : best,
    ) * mag;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = start; v <= end + step * 0.001; v += step) ticks.push(Number(v.toFixed(10)));
  return { ticks, start, end };
}

function renderChart(holder, spec) {
  holder.innerHTML =
    `<div class="chart-title">${escapeHtml(spec.title)}</div>` +
    `<div class="chart-sub">${escapeHtml(spec.subtitle || '')}</div>` +
    `<div class="series-selector"></div>` +
    `<div class="chart-body"></div>` +
    `<div class="chart-foot"></div>`;
  const body = holder.querySelector('.chart-body');
  const foot = holder.querySelector('.chart-foot');
  const n = Array.isArray(spec.x) ? spec.x.length : 0;
  const windowable = Boolean(spec.windowable) && n > 12 && spec.kind !== 'donut';

  if (!windowable) {
    const draw = () => {
      body.innerHTML = '';
      const visibleSpec = applySeriesSelection(spec);
      if (spec.kind === 'donut') renderDonut(body, visibleSpec);
      else if (spec.kind === 'bar-line') renderBarLine(body, visibleSpec);
      else renderLine(body, visibleSpec);
    };
    setupSeriesSelector(holder, spec, draw);
    draw();
    return;
  }

  // ---- 可左右拉动的视窗 ----
  let win = state.chartWindows[spec.id]
    ? clampWindow(state.chartWindows[spec.id], n)
    : defaultWindow(spec);
  state.chartWindows[spec.id] = win;
  const presets = windowPresets(spec);
  foot.innerHTML = `
    <div class="win-bar">
      <span class="win-presets">
        <button class="win-btn win-shift" data-shift="-1" type="button" title="向前平移">◀</button>
        <button class="win-btn win-shift" data-shift="1" type="button" title="向后平移">▶</button>
        ${presets
          .map((p) => `<button class="win-btn" data-size="${p.size}" type="button">${escapeHtml(p.label)}</button>`)
          .join('')}
      </span>
      <span class="win-info"></span>
    </div>
    <div class="win-slider">
      <input class="win-start" type="range" min="0" max="${n - 2}" step="1" value="${win.start}" aria-label="视窗起点" />
      <input class="win-end" type="range" min="1" max="${n - 1}" step="1" value="${win.end}" aria-label="视窗终点" />
    </div>`;
  const startInput = foot.querySelector('.win-start');
  const endInput = foot.querySelector('.win-end');
  const info = foot.querySelector('.win-info');

  const refreshChrome = () => {
    startInput.value = String(win.start);
    endInput.value = String(win.end);
    const size = win.end - win.start + 1;
    info.textContent = `${spec.x[win.start]} – ${spec.x[win.end]} · ${size}/${n} 期 · 拖动图表可左右平移`;
    foot.querySelectorAll('.win-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.size) === size));
  };

  const setWindow = (next) => {
    win = clampWindow(next, n);
    state.chartWindows[spec.id] = win;
    refreshChrome();
    draw();
  };

  const draw = () => {
    const view = applySeriesSelection(applyWindow(spec, win), spec);
    body.innerHTML = '';
    if (spec.kind === 'bar-line') renderBarLine(body, view);
    else renderLine(body, view);
    attachPan(body, () => win, setWindow);
  };

  startInput.addEventListener('input', () => setWindow({ start: Number(startInput.value), end: win.end }));
  endInput.addEventListener('input', () => setWindow({ start: win.start, end: Number(endInput.value) }));
  foot.querySelectorAll('.win-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.shift) {
        const span = win.end - win.start + 1;
        const step = Math.max(1, Math.round(span / 2)) * Number(btn.dataset.shift);
        setWindow({ start: win.start + step, end: win.end + step });
        return;
      }
      const size = Math.min(n, Number(btn.dataset.size));
      setWindow({ start: n - size, end: n - 1 });
    });
  });

  setupSeriesSelector(holder, spec, draw);
  refreshChrome();
  draw();
}

function seriesNames(spec) {
  return (spec.series || []).map((s) => s.name);
}

function selectedSeriesNames(spec) {
  const names = seriesNames(spec);
  const saved = state.seriesSelections[spec.id];
  if (!Array.isArray(saved)) return names;
  const valid = saved.filter((name) => names.includes(name));
  return valid.length ? valid : names;
}

function applySeriesSelection(spec, sourceSpec = spec) {
  if (!supportsSeriesSelector(sourceSpec) || !spec.series) return spec;
  const selected = new Set(selectedSeriesNames(sourceSpec));
  const chosen = spec.series.filter((s) => selected.has(s.name));
  const isSingle = chosen.length === 1;
  const series = chosen.map((s) => {
    if (isSingle || !s.normalizeWhenMultiple) return { ...s, unit: isSingle ? s.priceUnit || '' : '' };
    const base = s.normalizationBase;
    return {
      ...s,
      unit: '',
      values: s.values.map((value) =>
        Number.isFinite(value) && Number.isFinite(base) && base !== 0
          ? Number(((value / base) * 100).toFixed(2))
          : null,
      ),
    };
  });
  return { ...spec, series, unit: isSingle ? chosen[0].priceUnit || '' : '' };
}

function supportsSeriesSelector(spec) {
  return Boolean(spec.seriesSelector) || /^metals-(daily|monthly)-/.test(spec.id || '');
}

function setupSeriesSelector(holder, spec, onChange) {
  const host = holder.querySelector('.series-selector');
  if (!host || !supportsSeriesSelector(spec) || (spec.series || []).length < 2) {
    host?.remove();
    return;
  }

  const refresh = () => {
    const allNames = seriesNames(spec);
    const selected = new Set(selectedSeriesNames(spec));
    const allSelected = selected.size === allNames.length;
    const singleSelected = selected.size === 1 ? [...selected][0] : '';
    const selectedSeries = singleSelected ? spec.series.find((s) => s.name === singleSelected) : null;
    const selectionText = allSelected
      ? '当前显示全部 8 种金属 · 归一化指数'
      : selectedSeries
        ? `当前仅显示 ${singleSelected} · 真实价格（${selectedSeries.priceUnit || '单位未提供'}）`
        : `当前显示 ${selected.size} 种金属 · 归一化指数`;
    host.innerHTML =
      `<span class="series-selector-label">走势显示</span>` +
      `<button class="series-toggle series-all${allSelected ? ' active' : ''}" data-series-all="1" type="button" aria-pressed="${allSelected}">全部金属</button>` +
      `<label class="series-dropdown-wrap"><span>单一金属</span><select class="series-dropdown" data-series-picker aria-label="选择单一金属">` +
      `<option value=""${singleSelected ? '' : ' selected'}>请选择一种金属</option>` +
      spec.series
        .map(
          (s) =>
            `<option value="${escapeHtml(s.name)}"${singleSelected === s.name ? ' selected' : ''}>${escapeHtml(
              s.selectorName || s.name,
            )}</option>`,
        )
        .join('') +
      `</select></label>` +
      `<span class="series-sub-label">或直接点选</span>` +
      spec.series
        .map(
          (s) =>
            `<button class="series-toggle${selected.has(s.name) ? ' active' : ''}" data-series-name="${escapeHtml(
              s.name,
            )}" type="button" aria-pressed="${selected.has(s.name)}" style="--series-color:${escapeHtml(
              s.color || COLORS_FALLBACK,
            )}" title="点击单选；已选多种时点击可切换显示">` +
            `<span class="sw" style="background:${escapeHtml(s.color || COLORS_FALLBACK)}"></span>${escapeHtml(
              s.selectorName || s.name,
            )}</button>`,
        )
        .join('') +
      `<span class="series-hint">${selectionText}</span>`;
  };

  host.addEventListener('change', (event) => {
    const picker = event.target.closest('[data-series-picker]');
    if (!picker || !host.contains(picker) || !picker.value) return;
    const name = picker.value;
    if (!seriesNames(spec).includes(name)) return;
    state.seriesSelections[spec.id] = [name];
    refresh();
    onChange();
  });

  host.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || !host.contains(button)) return;
    const allNames = seriesNames(spec);
    if (button.dataset.seriesAll) {
      delete state.seriesSelections[spec.id];
    } else {
      const name = button.dataset.seriesName;
      if (!allNames.includes(name)) return;
      const current = selectedSeriesNames(spec);
      let next;
      if (current.length === allNames.length) {
        next = [name];
      } else if (current.includes(name)) {
        next = current.filter((item) => item !== name);
      } else {
        next = [...current, name];
      }
      if (next.length === 0) next = [name];
      if (next.length === allNames.length) delete state.seriesSelections[spec.id];
      else state.seriesSelections[spec.id] = allNames.filter((item) => next.includes(item));
    }
    refresh();
    onChange();
  });

  refresh();
}

const COLORS_FALLBACK = '#64748b';

/** 默认视窗：取最后 N 期，避免长期序列挤在一起 */
function defaultWindow(spec) {
  const n = spec.x.length;
  const size = Math.min(n, spec.defaultWindow || 36);
  return { start: n - size, end: n - 1 };
}

function windowPresets(spec) {
  const n = spec.x.length;
  const years = new Set();
  for (const label of spec.x) {
    const m = String(label).match(/(\d{4})/);
    if (m) years.add(m[1]);
  }
  // 用「期数 / 年数」估计每年的期数（月度 12 期、财政部累计口径约 11 期）
  const perYear = years.size > 1 ? Math.max(1, Math.round(n / years.size)) : Math.min(n, 12);
  const presets = [];
  for (const mult of [1, 3, 5]) {
    const size = perYear * mult;
    if (size < n && !presets.some((p) => p.size === size)) presets.push({ size, label: `近 ${mult} 年` });
  }
  presets.push({ size: n, label: '全部' });
  return presets;
}

function clampWindow(w, n) {
  const minSpan = Math.min(n, 6);
  let start = Math.max(0, Math.min(Math.round(w.start), n - 1));
  let end = Math.max(0, Math.min(Math.round(w.end), n - 1));
  if (end < start) [start, end] = [end, start];
  if (end - start + 1 < minSpan) {
    end = Math.min(n - 1, start + minSpan - 1);
    start = Math.max(0, end - minSpan + 1);
  }
  return { start, end };
}

function applyWindow(spec, win) {
  if (!win) return spec;
  const { start, end } = win;
  const cut = (arr) => arr.slice(start, end + 1);
  const next = { ...spec, x: cut(spec.x), windowed: true };
  if (spec.series) next.series = spec.series.map((s) => ({ ...s, values: cut(s.values) }));
  if (spec.bars) next.bars = { ...spec.bars, values: cut(spec.bars.values) };
  if (spec.line) next.line = { ...spec.line, values: cut(spec.line.values) };
  if (spec.markers) {
    const visible = new Set(next.x);
    next.markers = spec.markers.filter((mk) => visible.has(mk.x));
  }
  return next;
}

/** 在图表上按住拖动即可左右平移视窗 */
function attachPan(body, getWindow, setWindow) {
  const svg = body.querySelector('svg');
  const innerW = Number(svg?.dataset?.innerW || 0);
  if (!svg || !innerW) return;
  svg.classList.add('windowable');
  let dragging = false;
  let lastX = 0;

  const applyMove = (clientX) => {
    if (!dragging) return;
    const win = getWindow();
    const pxPerPoint = innerW / Math.max(1, win.end - win.start);
    const dx = clientX - lastX;
    lastX = clientX;
    const shift = Math.round(-dx / pxPerPoint);
    if (shift !== 0) setWindow({ start: win.start + shift, end: win.end + shift });
  };
  const onMouseMove = (event) => applyMove(event.clientX);
  const onTouchMove = (event) => {
    if (event.touches.length === 1) applyMove(event.touches[0].clientX);
  };
  const onUp = () => {
    dragging = false;
    svg.classList.remove('dragging');
    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('mouseup', onUp);
    document.removeEventListener('touchmove', onTouchMove);
    document.removeEventListener('touchend', onUp);
  };

  svg.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    dragging = true;
    lastX = event.clientX;
    svg.classList.add('dragging');
    event.preventDefault();
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onUp);
  });

  // 手机触屏拖动（SVG 上已设 touch-action: none，不会与页面滚动冲突）
  svg.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length !== 1) return;
      dragging = true;
      lastX = event.touches[0].clientX;
      svg.classList.add('dragging');
      document.addEventListener('touchmove', onTouchMove, { passive: true });
      document.addEventListener('touchend', onUp);
    },
    { passive: true },
  );
}

function lastValue(values) {
  for (let i = values.length - 1; i >= 0; i -= 1) if (values[i] !== null && values[i] !== undefined) return values[i];
  return null;
}

function legendHtml(spec) {
  const items =
    spec.kind === 'bar-line'
      ? [spec.bars, spec.line]
      : (spec.series || []).map((s) => ({ ...s, unit: spec.unit }));
  return `<ul class="legend">${items
    .map((s) => {
      const v = lastValue(s.values || []);
      return `<li><span class="sw" style="background:${s.color}"></span>${escapeHtml(s.name)}${
        v === null ? '' : ` <span class="val">${num(v, s.digits ?? spec.digits ?? 1)}${escapeHtml(s.unit || spec.unit || '')}</span>`
      }</li>`;
    })
    .join('')}</ul>`;
}

function tooltipHtml(spec, index) {
  const items =
    spec.kind === 'bar-line' ? [spec.bars, spec.line] : (spec.series || []).map((s) => ({ ...s, unit: spec.unit }));
  const rows = items
    .map((s) => {
      const v = s.values?.[index];
      if (v === null || v === undefined) return '';
      return `<div class="tooltip-row"><span class="key"><span class="sw" style="background:${s.color}"></span>${escapeHtml(
        s.name,
      )}</span><span class="n">${num(v, s.digits ?? spec.digits ?? 1)}${escapeHtml(s.unit || spec.unit || '')}</span></div>`;
    })
    .join('');
  return `<h4>${svgEsc(spec.x[index])}</h4>${rows}`;
}

function attachHover(body, svg, spec, geom) {
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  body.appendChild(tip);
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line.setAttribute('class', 'hover-line');
  line.setAttribute('y1', geom.pad.t);
  line.setAttribute('y2', geom.height - geom.pad.b);
  line.style.display = 'none';
  svg.appendChild(line);

  const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  overlay.setAttribute('x', geom.pad.l);
  overlay.setAttribute('y', geom.pad.t);
  overlay.setAttribute('width', Math.max(1, geom.innerW));
  overlay.setAttribute('height', Math.max(1, geom.height - geom.pad.t - geom.pad.b));
  overlay.setAttribute('fill', 'transparent');
  svg.appendChild(overlay);

  const move = (event) => {
    const rect = svg.getBoundingClientRect();
    const scale = geom.width / rect.width;
    const x = (event.clientX - rect.left) * scale;
    let index = geom.centered
      ? Math.floor((x - geom.pad.l) / (geom.stepX || 1))
      : Math.round((x - geom.pad.l) / (geom.stepX || 1));
    index = Math.max(0, Math.min(spec.x.length - 1, index));
    if (!Number.isFinite(index)) return;
    const px = geom.pad.l + index * geom.stepX;
    line.setAttribute('x1', px);
    line.setAttribute('x2', px);
    line.style.display = '';
    tip.innerHTML = tooltipHtml(spec, index);
    tip.style.left = `${(px / geom.width) * 100}%`;
    tip.style.top = `${(geom.pad.t / geom.height) * 100}%`;
    tip.classList.add('show');
  };
  overlay.addEventListener('mousemove', move);
  overlay.addEventListener('mouseleave', () => {
    tip.classList.remove('show');
    line.style.display = 'none';
  });
}

function renderLine(body, spec) {
  const width = Math.max(360, body.clientWidth || 720);
  const height = 300;
  const pad = { t: 24, r: 46, b: 34, l: 58 };
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;

  const all = (spec.series || []).flatMap((s) => s.values.filter((v) => v !== null && v !== undefined));
  if (!all.length) {
    body.innerHTML = '<div class="empty">暂无数据</div>';
    return;
  }
  const hasSeries = (spec.series || []).some((s) => s.values.some((v) => v !== null && v !== undefined));
  if (!hasSeries) {
    body.innerHTML = '<div class="empty">暂无数据</div>';
    return;
  }
  const suppressZero = Math.min(...all) > 0 && Math.min(...all) > Math.max(...all) * 0.35;
  const dataMin = suppressZero ? Math.min(...all) - (Math.max(...all) - Math.min(...all)) * 0.15 : Math.min(...all);
  const { ticks, start, end } = niceTicks(Math.min(dataMin, Math.max(...all)) * 0.999, Math.max(...all), 5);

  const n = spec.x.length;
  const stepX = n > 1 ? innerW / (n - 1) : innerW;
  const xAt = (i) => pad.l + i * stepX;
  const yAt = (v) => pad.t + innerH - ((v - start) / (end - start || 1)) * innerH;

  const labelEvery = Math.max(1, Math.ceil(n / Math.max(4, Math.floor(innerW / 62))));
  const gridSvg = ticks
    .map((t) => `<line class="gridline" x1="${pad.l}" x2="${pad.l + innerW}" y1="${yAt(t)}" y2="${yAt(t)}" />
      <text class="axis-text right" x="${pad.l - 8}" y="${yAt(t) + 3.5}">${num(t, Math.abs(end - start) >= 1000 ? 0 : 1)}</text>`)
    .join('');
  const unitSvg = spec.unit
    ? `<text class="axis-unit" x="${pad.l + innerW}" y="12" text-anchor="end">${svgEsc(spec.unit)}</text>`
    : '';
  const xLabels = spec.x
    .map((label, i) => (i % labelEvery === 0 || i === n - 1 ? `<text class="axis-text" x="${xAt(i)}" y="${height - 10}" text-anchor="middle">${svgEsc(label)}</text>` : ''))
    .join('');

  const paths = (spec.series || [])
    .map((s) => {
      let d = '';
      let open = false;
      s.values.forEach((v, i) => {
        if (v === null || v === undefined) {
          open = false;
          return;
        }
        d += `${open ? 'L' : 'M'}${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)} `;
        open = true;
      });
      return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" stroke-linejoin="round" stroke-linecap="round" ${s.dash ? `stroke-dasharray="${s.dash}"` : ''} />`;
    })
    .join('');

  const markerSvg = (spec.markers || [])
    .map((mk) => {
      const i = spec.x.indexOf(mk.x);
      if (i < 0) return '';
      const x = xAt(i);
      const anchor = i > n * 0.8 ? 'end' : 'start';
      const dx = anchor === 'end' ? -6 : 6;
      return `<line x1="${x}" x2="${x}" y1="${pad.t - 14}" y2="${pad.t + innerH}" stroke="${mk.color || '#94a3b8'}" stroke-width="1.4" ${
        mk.dash ? 'stroke-dasharray="4 4"' : ''
      } opacity="0.75" />
        <text class="axis-text" x="${x + dx}" y="${pad.t - 18}" text-anchor="${anchor}" fill="${mk.color || '#94a3b8'}" style="font-weight:700">${svgEsc(mk.label)}</text>`;
    })
    .join('');

  const guideSvg = (spec.guides || [])
    .map((g) => {
      if (g.value === null || g.value === undefined || g.value < start || g.value > end) return '';
      const y = yAt(g.value);
      return `<line x1="${pad.l}" x2="${pad.l + innerW}" y1="${y}" y2="${y}" stroke="${
        g.color || '#94a3b8'
      }" stroke-width="1.2" stroke-dasharray="6 4" opacity="0.85" />
        <text class="axis-text" x="${pad.l + innerW - 4}" y="${y - 5}" text-anchor="end" fill="${
          g.color || '#94a3b8'
        }" style="font-weight:700">${svgEsc(g.label || '')}</text>`;
    })
    .join('');

  const svg = `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${svgEsc(spec.title)}">
      ${unitSvg}${gridSvg}${guideSvg}${xLabels}${markerSvg}${paths}
    </svg>`;

  body.innerHTML = legendHtml(spec) + svg;
  const svgEl = body.querySelector('svg');
  svgEl.dataset.innerW = String(Math.round(innerW));
  svgEl.dataset.stepX = String(stepX.toFixed(2));
  if (spec.windowable) svgEl.classList.add('windowable');
  attachHover(body, svgEl, spec, { pad, width, height, innerW, stepX });
}

function renderBarLine(body, spec) {
  const containerWidth = Math.max(360, body.clientWidth || 720);
  const labelSpace = spec.rotateLabels || spec.wrapLabels ? spec.labelSpace || 58 : 36;
  const height = 320 + Math.max(0, labelSpace - 58);
  const pad = { t: 24, r: 58, b: labelSpace, l: 58 };
  const requiredWidth = spec.minBandWidth > 0
    ? pad.l + pad.r + spec.minBandWidth * (spec.x?.length || 0)
    : 0;
  const width = Math.max(containerWidth, requiredWidth);
  const horizontalScroll = width > containerWidth + 1;
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;

  const barVals = (spec.bars.values || []).filter((v) => v !== null && v !== undefined);
  const lineVals = (spec.line.values || []).filter((v) => v !== null && v !== undefined);
  if (!barVals.length && !lineVals.length) {
    body.innerHTML = '<div class="empty">暂无数据</div>';
    return;
  }

  const barTicks = niceTicks(Math.min(0, ...barVals), Math.max(0, ...barVals), 4);
  const lineMin = lineVals.length ? Math.min(...lineVals) : 0;
  const lineMax = lineVals.length ? Math.max(...lineVals) : 1;
  const lineTicks = niceTicks(Math.min(0, lineMin), lineMax, 4);

  const n = spec.x.length;
  const band = innerW / n;
  const barW = Math.max(4, band * 0.56);
  const xAt = (i) => pad.l + band * i + band / 2;
  // 纵轴可能包含负区间，必须按 [start, end] 线性映射，不能只除以最大值
  const barSpan = barTicks.end - barTicks.start || 1;
  const yBar = (v) => pad.t + innerH - ((v - barTicks.start) / barSpan) * innerH;
  const yLine = (v) => pad.t + innerH - ((v - lineTicks.start) / (lineTicks.end - lineTicks.start || 1)) * innerH;
  const yZero = yBar(0);

  const labelEvery = spec.labelAll ? 1 : Math.max(1, Math.ceil(n / Math.max(4, Math.floor(innerW / 46))));
  const gridSvg = barTicks.ticks
    .map(
      (t) =>
        `<line class="gridline" x1="${pad.l}" x2="${pad.l + innerW}" y1="${yBar(t)}" y2="${yBar(t)}" />
         <text class="axis-text right" x="${pad.l - 8}" y="${yBar(t) + 3.5}">${num(t, barTicks.end >= 100 ? 0 : barTicks.end >= 10 ? 1 : 2)}</text>`,
    )
    .join('');
  const rightSvg = lineTicks.ticks
    .map(
      (t) =>
        `<text class="axis-text" x="${pad.l + innerW + 8}" y="${yLine(t) + 3.5}">${num(t, Math.abs(lineTicks.end) >= 1000 ? 0 : 1)}</text>`,
    )
    .join('');
  const bars = (spec.bars.values || [])
    .map((v, i) => {
      if (v === null || v === undefined) return '';
      const y = yBar(v);
      // 兜底：任何情况下都不让柱子跑出绘图框
      const top = Math.max(pad.t, Math.min(y, yZero));
      const bottom = Math.min(pad.t + innerH, Math.max(y, yZero));
      const height = Math.max(1.2, bottom - top);
      const fill = v < 0 ? spec.bars.negativeColor || spec.bars.color : spec.bars.color;
      const opacity = v < 0 && !spec.bars.negativeColor ? 0.75 : 0.9;
      return `<rect x="${xAt(i) - barW / 2}" y="${top}" width="${barW}" height="${height}" rx="${
        barW > 8 ? 3 : 1.5
      }" fill="${fill}" opacity="${opacity}" />`;
    })
    .join('');

  const zeroLine =
    barTicks.start < 0 && barTicks.end > 0
      ? `<line x1="${pad.l}" x2="${pad.l + innerW}" y1="${yZero}" y2="${yZero}" stroke="${
          'var(--border-strong)'
        }" stroke-width="1" opacity="0.5" />`
      : '';
  let d = '';
  let open = false;
  (spec.line.values || []).forEach((v, i) => {
    if (v === null || v === undefined) {
      open = false;
      return;
    }
    d += `${open ? 'L' : 'M'}${xAt(i).toFixed(1)} ${yLine(v).toFixed(1)} `;
    open = true;
  });
  const linePath = `<path d="${d}" fill="none" stroke="${spec.line.color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />`;
  const xLabels = spec.x
    .map((label, i) => {
      if (i % labelEvery !== 0) return '';
      const x = xAt(i);
      if (spec.wrapLabels) {
        const chars = Array.from(String(label));
        const charsPerLine = Math.max(2, Math.floor(band / 11.5));
        const lines = [];
        for (let p = 0; p < chars.length; p += charsPerLine) {
          lines.push(chars.slice(p, p + charsPerLine).join(''));
        }
        const lineHeight = 12.5;
        const startY = pad.t + innerH + 15;
        return `<text class="axis-text axis-multiline" x="${x}" y="${startY}" text-anchor="middle">${lines
          .map((line, j) => `<tspan x="${x}" y="${startY + j * lineHeight}">${svgEsc(line)}</tspan>`)
          .join('')}</text>`;
      }
      if (spec.rotateLabels) {
        const y = height - 14;
        return `<text class="axis-text" x="${x}" y="${y}" text-anchor="end" transform="rotate(42 ${x} ${y})">${svgEsc(label)}</text>`;
      }
      return `<text class="axis-text" x="${x}" y="${height - 12}" text-anchor="middle">${svgEsc(label)}</text>`;
    })
    .join('');
  const markerSvg = (spec.markers || [])
    .map((mk) => {
      const i = spec.x.indexOf(mk.x);
      if (i < 0) return '';
      return `<line x1="${xAt(i)}" x2="${xAt(i)}" y1="${pad.t - 14}" y2="${pad.t + innerH}" stroke="${mk.color || '#94a3b8'}" stroke-width="1.4" ${
        mk.dash ? 'stroke-dasharray="4 4"' : ''
      } opacity="0.7" />
        <text class="axis-text" x="${xAt(i) + 5}" y="${pad.t - 18}" fill="${mk.color || '#94a3b8'}" style="font-weight:700">${svgEsc(mk.label)}</text>`;
    })
    .join('');

  const guideSvg = (spec.guides || [])
    .map((g) => {
      const onRight = g.axis === 'right';
      const lo = onRight ? lineTicks.start : Math.min(barTicks.start, 0);
      const hi = onRight ? lineTicks.end : barTicks.end;
      if (g.value === null || g.value === undefined || g.value < lo || g.value > hi) return '';
      const y = onRight ? yLine(g.value) : yBar(g.value);
      return `<line x1="${pad.l}" x2="${pad.l + innerW}" y1="${y}" y2="${y}" stroke="${
        g.color || '#94a3b8'
      }" stroke-width="1.2" stroke-dasharray="6 4" opacity="0.8" />
        <text class="axis-text" x="${pad.l + 4}" y="${y - 5}" fill="${g.color || '#94a3b8'}" style="font-weight:700">${svgEsc(
          g.label || '',
        )}</text>`;
    })
    .join('');

  const svg = `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${svgEsc(spec.title)}"${
    horizontalScroll ? ` style="width:${Math.ceil(width)}px;max-width:none"` : ''
  }>
      ${gridSvg}${guideSvg}${rightSvg}${xLabels}${markerSvg}${zeroLine}${bars}${linePath}
    </svg>`;

  body.innerHTML =
    legendHtml(spec) +
    svg +
    `<div class="card-hint" style="padding:2px 2px 8px">左轴：${escapeHtml(spec.leftUnit || '')}　·　右轴：${escapeHtml(spec.rightUnit || '')}</div>`;
  body.classList.toggle('h-scroll', horizontalScroll);

  const lineScaled = { ...spec, series: [{ ...spec.line, values: spec.line.values }] };
  const svgEl = body.querySelector('svg');
  svgEl.dataset.innerW = String(Math.round(innerW));
  svgEl.dataset.stepX = String(band.toFixed(2));
  if (spec.windowable) svgEl.classList.add('windowable');
  attachHover(
    body,
    svgEl,
    { ...lineScaled, kind: 'bar-line', bars: spec.bars, line: spec.line },
    { pad, width, height, innerW, stepX: band, centered: true },
  );
}

function renderDonut(body, spec) {
  const parts = (spec.parts || []).filter((p) => p.value);
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  if (!total) {
    body.innerHTML = '<div class="empty">暂无数据</div>';
    return;
  }
  const size = 190;
  const stroke = 26;
  const r = (size - stroke) / 2 - 4;
  const c = 2 * Math.PI * r;
  let offset = 0;
  const arcs = parts
    .map((p) => {
      const frac = p.value / total;
      const dash = `${(frac * c).toFixed(2)} ${(c - frac * c).toFixed(2)}`;
      const el = `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${p.color}" stroke-width="${stroke}"
        stroke-dasharray="${dash}" stroke-dashoffset="${(-offset * c).toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})" />`;
      offset += frac;
      return el;
    })
    .join('');
  const legend = parts
    .map(
      (p) => `<li><span class="sw" style="background:${p.color}"></span><span class="nm">${escapeHtml(p.label)}</span>
      <span class="vv">${num(p.value, spec.digits ?? 1)}</span><span class="pc">${num((p.value / total) * 100, 1)}%</span></li>`,
    )
    .join('');
  body.innerHTML = `<div class="donut-wrap">
      <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${svgEsc(spec.title)}">
        ${arcs}
        <text x="${size / 2}" y="${size / 2 - 4}" text-anchor="middle" class="axis-text" style="font-size:11px">合计</text>
        <text x="${size / 2}" y="${size / 2 + 16}" text-anchor="middle" style="font-size:15px;font-weight:700;fill:var(--text)">${num(
          total,
          0,
        )}</text>
      </svg>
      <ul class="donut-legend">${legend}</ul>
    </div>`;
}

/* ---------------- 启动 ---------------- */

$('refresh-btn').addEventListener('click', () => fetchSnapshot(true));

// 骨架屏占位（在首次抓取前渲染，避免白屏）
$('skeleton-cards').innerHTML = Array.from({ length: 6 }, () => '<div class="skeleton card shimmer"></div>').join('');

await fetchModuleMeta();
await fetchSnapshot(false);
