/* A 股行情（不含创业板）：筛选、排序、导出与单股 K 线 */

const state = {
  page: 1,
  pageSize: 50,
  sort: 'amount',
  order: 'desc',
  meta: null,
  rows: [],
  selected: null,
  period: 'day',
  adjust: 'qfq',
  limit: 250,
  pollTimer: null,
  loading: false,
  industriesFilled: false,
  boardsFilled: false,
};

const $ = (id) => document.getElementById(id);
const FILTER_IDS = ['q', 'board', 'industry', 'change', 'minPrice', 'maxPrice', 'minTurnover', 'excludeSt'];
const UP = '#e11d48';
const DOWN = '#059669';

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);

const number = (value, digits = 2) => {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
};

const signedPct = (value) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
};

const signed = (value, digits = 2) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}`;
};

const money = (value, digits = 2) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${(n / 1e12).toFixed(digits)} 万亿`;
  if (abs >= 1e8) return `${(n / 1e8).toFixed(digits)} 亿`;
  if (abs >= 1e4) return `${(n / 1e4).toFixed(digits)} 万`;
  return number(n, 0);
};

const yi = (value, digits = 2) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return `${number(value, digits)} 亿`;
};

const hands = (shares) => {
  if (shares === null || shares === undefined || !Number.isFinite(Number(shares))) return '—';
  const value = Number(shares) / 100;
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)} 亿手`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(2)} 万手`;
  return `${number(value, 0)} 手`;
};

const trendClass = (value) => (value > 0 ? 'stock-up' : value < 0 ? 'stock-down' : 'stock-flat');

const timeText = (iso) => {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 3200);
}

function setStatus(mode, text) {
  $('status-badge').dataset.mode = mode;
  $('status-text').textContent = text;
}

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

function fillOptions(select, items, placeholder, preserve) {
  const current = preserve ? select.value : '';
  select.innerHTML =
    `<option value="">${escapeHtml(placeholder)}</option>` +
    items.map((item) => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.name)} (${item.count})</option>`).join('');
  if (current && [...select.options].some((option) => option.value === current)) select.value = current;
}

function showWarnings(meta) {
  const panel = $('warn-panel');
  if (!meta?.warnings?.length) {
    panel.style.display = 'none';
    return;
  }
  panel.style.display = '';
  $('warn-source').textContent = meta.quoteSource || '东方财富';
  $('warn-list').innerHTML = meta.warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('');
}

function renderMeta(meta, total) {
  state.meta = meta;
  const stats = meta.stats || {};
  $('trade-date').textContent = meta.tradeDate || '—';
  $('quote-time').textContent = meta.quoteAt ? timeText(meta.quoteAt) : '收盘快照';
  $('hero-count').textContent = number(stats.total || total || 0, 0);
  $('hero-caption').textContent = meta.quoteAt
    ? `${meta.trading ? '盘中行情' : '最近交易日'} · ${meta.quoteSource || '东方财富'}`
    : '最近交易日收盘数据 · 盘中行情暂未连接';
  $('up-count').textContent = number(stats.advancers, 0);
  $('down-count').textContent = number(stats.decliners, 0);
  $('flat-count').textContent = `平盘 ${number(stats.unchanged, 0)} 只 · 停牌 ${number(stats.suspended, 0)} 只`;
  $('turnover').textContent = stats.totalAmountYi === null ? '—' : yi(stats.totalAmountYi, 0);
  $('market-cap').textContent = stats.totalMarketCapYi === null ? '—' : yi(stats.totalMarketCapYi, 0);
  $('coverage').textContent = stats.total
    ? `${number(stats.realtimeCoverage, 0)} / ${number(stats.total, 0)}`
    : '—';
  $('source-caption').textContent = meta.quoteSource || '东方财富行情中心';
  $('footer-meta').textContent = `股票池 ${number(stats.total, 0)} 只 · 交易日 ${meta.tradeDate || '—'} · 行情 ${meta.quoteAt ? timeText(meta.quoteAt) : '收盘'}`;
  $('brand-sub').textContent = `${meta.trading ? '盘中实时更新' : '最近交易日收盘'} · 沪深主板 / 科创板 / 北交所 · 不含创业板`;

  if (meta.quoteError) setStatus('stale', '行情延迟 · 使用收盘快照');
  else if (meta.trading) setStatus('live', '盘中 · 实时行情');
  else setStatus('partial', '已收盘 · 最近交易日');
}

function summaryText(summary) {
  if (!summary?.total) return '没有符合当前条件的股票';
  return `筛选结果 ${number(summary.total, 0)} 只 · 上涨 ${number(summary.advancers, 0)} · 下跌 ${number(summary.decliners, 0)} · 成交额 ${summary.totalAmountYi === null ? '—' : yi(summary.totalAmountYi, 0)}`;
}

function renderTable(data) {
  state.rows = data.rows;
  $('result-title').textContent = data.total ? `A 股行情（${number(data.total, 0)} 只）` : 'A 股行情';
  $('page-info').textContent = data.total
    ? `第 ${data.page} / ${data.pages} 页 · 每页 ${data.pageSize} 条 · ${summaryText(data.summary)}`
    : summaryText(data.summary);

  if (!data.rows.length) {
    $('result-table').innerHTML = '<div class="empty">没有符合当前条件的股票，试着放宽筛选条件。</div>';
    return;
  }

  const sortArrow = (key) =>
    state.sort === key ? `<span class="arrow">${state.order === 'asc' ? '↑' : '↓'}</span>` : '';
  const columns = [
    ['code', '代码', 'left'],
    ['name', '名称', 'left'],
    ['', '板块', 'left'],
    ['', '行业', 'left'],
    ['price', '最新价', 'right'],
    ['changePct', '涨跌幅', 'right'],
    ['change', '涨跌额', 'right'],
    ['', '今开', 'right'],
    ['', '最高', 'right'],
    ['', '最低', 'right'],
    ['volume', '成交量', 'right'],
    ['amount', '成交额', 'right'],
    ['turnover', '换手率', 'right'],
    ['peTtm', 'PE(TTM)', 'right'],
    ['pb', 'PB', 'right'],
    ['marketCapYi', '总市值', 'right'],
    ['floatCapYi', '流通市值', 'right'],
  ];

  const head = columns
    .map(([key, label, align]) => {
      const sortable = key ? ` data-sort="${key}" class="sort-head ${align === 'right' ? 'right' : ''}"` : ` class="${align === 'right' ? 'right' : ''}"`;
      return `<th${sortable}>${label}${key ? sortArrow(key) : ''}</th>`;
    })
    .join('');

  const body = data.rows
    .map((row) => {
      const pctClass = trendClass(row.changePct);
      const selected = state.selected?.code === row.code ? ' class="selected-row"' : '';
      const stTag = /^[*]?ST|\u9000/.test(row.name) ? '<span class="tag warn">ST</span>' : '';
      const statusTag =
        row.status === 'suspended'
          ? '<span class="tag neg">停牌</span>'
          : row.intraday
            ? ''
            : '<span class="tag">收盘</span>';
      return `<tr${selected} data-code="${escapeHtml(row.code)}" tabindex="0" title="点击查看 ${escapeHtml(row.name)} 的 K 线">
        <td class="code">${escapeHtml(row.code)}</td>
        <td class="name">${escapeHtml(row.name)} ${stTag}${statusTag}</td>
        <td><span class="tag">${escapeHtml(row.board)}</span></td>
        <td class="industry-cell">${escapeHtml(row.industry)}</td>
        <td class="right ${pctClass}">${number(row.price, 2)}</td>
        <td class="right ${pctClass}"><strong>${signedPct(row.changePct)}</strong></td>
        <td class="right ${pctClass}">${signed(row.change, 2)}</td>
        <td class="right">${number(row.open, 2)}</td>
        <td class="right">${number(row.high, 2)}</td>
        <td class="right">${number(row.low, 2)}</td>
        <td class="right">${hands(row.volumeShares)}</td>
        <td class="right">${row.amount === null ? '—' : money(row.amount)}</td>
        <td class="right">${row.turnover === null ? '—' : `${number(row.turnover, 2)}%`}</td>
        <td class="right">${row.peTtm === null ? '—' : number(row.peTtm, 2)}</td>
        <td class="right">${row.pb === null ? '—' : number(row.pb, 2)}</td>
        <td class="right">${row.marketCapYi === null ? '—' : yi(row.marketCapYi, 0)}</td>
        <td class="right">${row.floatCapYi === null ? '—' : yi(row.floatCapYi, 0)}</td>
      </tr>`;
    })
    .join('');

  $('result-table').innerHTML = `<table class="sortable market-table">
    <thead><tr>${head}</tr></thead>
    <tbody>${body}</tbody>
  </table>`;

  $('result-table').querySelectorAll('.sort-head').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sort === key) state.order = state.order === 'desc' ? 'asc' : 'desc';
      else {
        state.sort = key;
        state.order = ['code', 'name', 'peTtm', 'pb'].includes(key) ? 'asc' : 'desc';
      }
      state.page = 1;
      loadSnapshot();
    });
  });

  $('result-table').querySelectorAll('tbody tr').forEach((tr) => {
    const open = () => {
      const row = state.rows.find((item) => item.code === tr.dataset.code);
      if (row) openDetail(row);
    };
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
  });
}

function renderPager(data) {
  const page = data.page;
  const pages = data.pages;
  const options = [50, 100, 200]
    .map((size) => `<option value="${size}" ${size === data.pageSize ? 'selected' : ''}>每页 ${size} 条</option>`)
    .join('');
  $('pager').innerHTML = `
    <button type="button" data-page="1" ${page <= 1 ? 'disabled' : ''}>首页</button>
    <button type="button" data-page="${Math.max(1, page - 1)}" ${page <= 1 ? 'disabled' : ''}>上一页</button>
    <span class="page-now">第 ${page} / ${pages} 页</span>
    <button type="button" data-page="${Math.min(pages, page + 1)}" ${page >= pages ? 'disabled' : ''}>下一页</button>
    <button type="button" data-page="${pages}" ${page >= pages ? 'disabled' : ''}>末页</button>
    <select id="page-size" aria-label="每页条数">${options}</select>`;
  $('pager').querySelectorAll('button[data-page]').forEach((button) => {
    button.addEventListener('click', () => {
      state.page = Number(button.dataset.page);
      loadSnapshot();
    });
  });
  $('page-size').addEventListener('change', (event) => {
    state.pageSize = Number(event.target.value);
    state.page = 1;
    loadSnapshot();
  });
}

function scheduleRefresh(delay) {
  clearTimeout(state.pollTimer);
  const wait = Math.max(15000, Math.min(Number(delay) || 60000, 10 * 60 * 1000));
  state.pollTimer = setTimeout(() => loadSnapshot({ silent: true }), wait);
}

async function loadSnapshot({ silent = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  if (!silent) {
    $('result-table').classList.add('is-loading');
  }
  try {
    const response = await fetch(`/api/market/snapshot?${collectParams()}`, { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    renderMeta(body.meta, body.total);
    showWarnings(body.meta);
    if (!state.boardsFilled && body.boards?.length) {
      fillOptions($('board'), body.boards, '全部板块', false);
      state.boardsFilled = true;
    }
    if (!state.industriesFilled && body.industries?.length) {
      fillOptions($('industry'), body.industries, '全部行业', false);
      state.industriesFilled = true;
    }
    renderTable(body);
    renderPager(body);
    scheduleRefresh(body.meta.refreshAfterMs);
  } catch (err) {
    setStatus('error', '行情加载失败');
    $('result-table').innerHTML = `<div class="empty">加载失败：${escapeHtml(err.message)}。请稍后重试。</div>`;
    if (!silent) toast(`行情加载失败：${err.message}`);
    scheduleRefresh(60000);
  } finally {
    state.loading = false;
    $('result-table').classList.remove('is-loading');
  }
}

async function refreshMarket() {
  const button = $('refresh-btn');
  button.disabled = true;
  $('refresh-label').textContent = '刷新中…';
  try {
    const response = await fetch('/api/market/refresh', { method: 'POST' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    state.page = 1;
    await loadSnapshot();
    toast('行情已刷新');
  } catch (err) {
    toast(`刷新失败：${err.message}`);
  } finally {
    button.disabled = false;
    $('refresh-label').textContent = '刷新行情';
  }
}

/* ---------------- 个股与 K 线 ---------------- */

function statusLabel(row) {
  if (row.status === 'suspended') return '停牌';
  if (row.status === 'trading') return '交易中';
  return row.intraday ? '已收盘' : '收盘快照';
}

function openDetail(row) {
  state.selected = row;
  $('detail-panel').style.display = '';
  $('detail-title').textContent = `${row.name} · ${row.code}`;
  $('detail-sub').textContent = `${row.board} · ${row.industry} · ${statusLabel(row)} · 点击下方周期切换 K 线`;
  const items = [
    ['最新价', number(row.price, 2), trendClass(row.changePct)],
    ['涨跌幅', signedPct(row.changePct), trendClass(row.changePct)],
    ['涨跌额', signed(row.change, 2), trendClass(row.change)],
    ['今开', number(row.open, 2), ''],
    ['最高', number(row.high, 2), ''],
    ['最低', number(row.low, 2), ''],
    ['昨收', number(row.prevClose, 2), ''],
    ['成交量', hands(row.volumeShares), ''],
    ['成交额', row.amount === null ? '—' : money(row.amount), ''],
    ['换手率', row.turnover === null ? '—' : `${number(row.turnover, 2)}%`, ''],
    ['振幅', row.amplitude === null ? '—' : `${number(row.amplitude, 2)}%`, ''],
    ['PE(TTM)', row.peTtm === null ? '—' : number(row.peTtm, 2), ''],
    ['PB', row.pb === null ? '—' : number(row.pb, 2), ''],
    ['总市值', row.marketCapYi === null ? '—' : yi(row.marketCapYi), ''],
    ['流通市值', row.floatCapYi === null ? '—' : yi(row.floatCapYi), ''],
    ['年初至今', signedPct(row.ytdChangePct), trendClass(row.ytdChangePct)],
  ];
  $('detail-quote').innerHTML = items
    .map(
      ([label, value, cls]) =>
        `<div class="quote-cell"><span>${escapeHtml(label)}</span><strong class="${cls}">${value}</strong></div>`,
    )
    .join('');
  document.querySelectorAll('.market-table tbody tr').forEach((tr) => {
    tr.classList.toggle('selected-row', tr.dataset.code === row.code);
  });
  $('detail-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  loadKline();
}

async function loadKline() {
  const row = state.selected;
  if (!row) return;
  $('kline-chart').innerHTML = '<div class="empty">正在从东方财富载入 K 线…</div>';
  const params = new URLSearchParams({
    code: row.code,
    market: row.market,
    period: state.period,
    adjust: state.adjust,
    limit: String(state.limit),
  });
  drawKlineLegend([], '');
  $('kline-export').href = `/api/market/kline.csv?${params}`;
  try {
    const response = await fetch(`/api/market/kline?${params}`, { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    if (!body.rows?.length) throw new Error('该周期没有 K 线数据');
    renderKline(body);
    renderKlineTable(body);
    if (body.fallbackReason && state.lastKlineSource !== body.source) {
      toast('东方财富历史行情暂有限流，已切换备用行情源');
      state.lastKlineSource = body.source;
    }
  } catch (err) {
    $('kline-chart').innerHTML = `<div class="empty">K 线加载失败：${escapeHtml(err.message)}</div>`;
    $('kline-table').innerHTML = '';
    toast(`K 线加载失败：${err.message}`);
  }
}

function movingAverage(rows, period) {
  const out = [];
  let sum = 0;
  for (let index = 0; index < rows.length; index += 1) {
    sum += rows[index].close;
    if (index >= period) sum -= rows[index - period].close;
    out.push(index >= period - 1 ? sum / period : null);
  }
  return out;
}

function drawKlineLegend(rows, source) {
  const ma = (period) => {
    if (!rows.length) return '—';
    const line = movingAverage(rows, period);
    const last = line[line.length - 1];
    return last === null ? '—' : last.toFixed(2);
  };
  $('kline-legend').innerHTML = `
    <span><i style="background:${UP}"></i>上涨</span>
    <span><i style="background:${DOWN}"></i>下跌</span>
    <span><i style="background:#f59e0b"></i>MA5 ${ma(5)}</span>
    <span><i style="background:#2563eb"></i>MA10 ${ma(10)}</span>
    <span><i style="background:#7c3aed"></i>MA20 ${ma(20)}</span>
    ${source ? `<span class="kline-source">来源：${escapeHtml(source)}</span>` : ''}`;
}

function renderKline(data) {
  const rows = data.rows;
  state.klineRows = rows;
  drawKlineLegend(rows, data.source);

  const width = 1180;
  const height = 490;
  const pad = { l: 64, r: 72, t: 18, b: 28 };
  const priceHeight = 320;
  const volumeTop = pad.t + priceHeight + 30;
  const volumeHeight = 82;
  const plotWidth = width - pad.l - pad.r;
  const step = plotWidth / rows.length;
  const bodyWidth = Math.max(1.2, Math.min(9.5, step * 0.62));
  const highs = rows.map((row) => row.high).filter(Number.isFinite);
  const lows = rows.map((row) => row.low).filter(Number.isFinite);
  let maxPrice = Math.max(...highs);
  let minPrice = Math.min(...lows);
  if (maxPrice === minPrice) {
    maxPrice += 1;
    minPrice -= 1;
  }
  const margin = (maxPrice - minPrice) * 0.06;
  maxPrice += margin;
  minPrice -= margin;
  const maxVolume = Math.max(1, ...rows.map((row) => row.volume || 0));

  const xAt = (index) => pad.l + step * (index + 0.5);
  const yPrice = (value) => pad.t + ((maxPrice - value) / (maxPrice - minPrice)) * priceHeight;
  const yVolume = (value) => volumeTop + volumeHeight - (value / maxVolume) * volumeHeight;

  let svg = `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeHtml(data.name)} K 线图">`;
  for (let index = 0; index <= 4; index += 1) {
    const value = maxPrice - ((maxPrice - minPrice) * index) / 4;
    const y = yPrice(value);
    svg += `<line x1="${pad.l}" y1="${y.toFixed(2)}" x2="${width - pad.r}" y2="${y.toFixed(2)}" class="gridline"/>`;
    svg += `<text x="${width - pad.r + 8}" y="${(y + 4).toFixed(2)}" class="axis-text">${value.toFixed(2)}</text>`;
  }
  svg += `<line x1="${pad.l}" y1="${volumeTop}" x2="${width - pad.r}" y2="${volumeTop}" class="gridline"/>`;
  svg += `<text x="${width - pad.r + 8}" y="${volumeTop + 4}" class="axis-text">量</text>`;

  const labelEvery = Math.max(1, Math.ceil(rows.length / 8));
  rows.forEach((row, index) => {
    if (index % labelEvery !== 0 && index !== rows.length - 1) return;
    const label = row.date.length > 10 ? row.date.slice(5, 16) : row.date.slice(2);
    svg += `<text x="${xAt(index).toFixed(2)}" y="${height - 8}" class="axis-text" text-anchor="middle">${escapeHtml(label)}</text>`;
  });

  rows.forEach((row, index) => {
    const up = row.close >= row.open;
    const color = up ? UP : DOWN;
    const x = xAt(index);
    const yHigh = yPrice(row.high);
    const yLow = yPrice(row.low);
    const yOpen = yPrice(row.open);
    const yClose = yPrice(row.close);
    svg += `<line x1="${x.toFixed(2)}" y1="${yHigh.toFixed(2)}" x2="${x.toFixed(2)}" y2="${yLow.toFixed(2)}" stroke="${color}" stroke-width="1"/>`;
    const top = Math.min(yOpen, yClose);
    const bodyHeight = Math.max(1, Math.abs(yClose - yOpen));
    svg += `<rect x="${(x - bodyWidth / 2).toFixed(2)}" y="${top.toFixed(2)}" width="${bodyWidth.toFixed(2)}" height="${bodyHeight.toFixed(2)}" fill="${up ? color : color}" opacity="${up ? 0.9 : 0.9}"/>`;
    const volY = yVolume(row.volume || 0);
    svg += `<rect x="${(x - bodyWidth / 2).toFixed(2)}" y="${volY.toFixed(2)}" width="${bodyWidth.toFixed(2)}" height="${(volumeTop + volumeHeight - volY).toFixed(2)}" fill="${color}" opacity="0.66"/>`;
  });

  const drawMa = (period, color) => {
    const line = movingAverage(rows, period);
    let path = '';
    line.forEach((value, index) => {
      if (value === null) return;
      path += `${path ? 'L' : 'M'}${xAt(index).toFixed(2)},${yPrice(value).toFixed(2)}`;
    });
    if (path) svg += `<path d="${path}" fill="none" stroke="${color}" stroke-width="1.5" opacity="0.9"/>`;
  };
  drawMa(5, '#f59e0b');
  drawMa(10, '#2563eb');
  drawMa(20, '#7c3aed');

  svg += `<rect id="kline-hover" x="${pad.l}" y="${pad.t}" width="${plotWidth}" height="${volumeTop + volumeHeight - pad.t}" fill="transparent" style="cursor:crosshair"/>`;
  svg += '</svg>';

  $('kline-chart').innerHTML = svg;
  const svgElement = $('kline-chart').querySelector('svg');
  const hover = svgElement.querySelector('#kline-hover');
  const tooltip = $('kline-tooltip');
  const wrap = svgElement.parentElement;

  hover.addEventListener('mousemove', (event) => {
    const rect = svgElement.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / rect.width;
    const index = Math.max(0, Math.min(rows.length - 1, Math.floor(((ratio * width) - pad.l) / step)));
    const row = rows[index];
    const up = row.close >= row.open;
    tooltip.innerHTML = `<h4>${escapeHtml(row.date)}</h4>
      <div class="tooltip-row"><span class="key">开 / 收</span><span class="n">${number(row.open, 2)} / <span style="color:${up ? UP : DOWN}">${number(row.close, 2)}</span></span></div>
      <div class="tooltip-row"><span class="key">高 / 低</span><span class="n">${number(row.high, 2)} / ${number(row.low, 2)}</span></div>
      <div class="tooltip-row"><span class="key">涨跌幅</span><span class="n" style="color:${(row.changePct || 0) >= 0 ? UP : DOWN}">${signedPct(row.changePct)}</span></div>
      <div class="tooltip-row"><span class="key">成交量</span><span class="n">${hands(row.volumeShares)}</span></div>
      <div class="tooltip-row"><span class="key">成交额</span><span class="n">${money(row.amount)}</span></div>
      <div class="tooltip-row"><span class="key">换手率</span><span class="n">${row.turnover === null ? '—' : `${number(row.turnover, 2)}%`}</span></div>`;
    const wrapRect = wrap.getBoundingClientRect();
    const left = Math.min(wrapRect.width - 150, Math.max(10, event.clientX - wrapRect.left + 14));
    const top = Math.min(wrapRect.height - 80, Math.max(15, event.clientY - wrapRect.top - 10));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
    tooltip.classList.add('show');
  });
  hover.addEventListener('mouseleave', () => tooltip.classList.remove('show'));
}

function renderKlineTable(data) {
  const rows = [...data.rows].slice(-20).reverse();
  $('kline-table').innerHTML = `<thead><tr>
      <th>日期</th><th class="right">开盘</th><th class="right">收盘</th><th class="right">最高</th><th class="right">最低</th>
      <th class="right">涨跌幅</th><th class="right">成交量</th><th class="right">成交额</th><th class="right">换手率</th>
    </tr></thead><tbody>${rows
      .map(
        (row) => `<tr>
          <td class="code">${escapeHtml(row.date)}</td>
          <td class="right">${number(row.open, 2)}</td>
          <td class="right ${trendClass(row.changePct)}">${number(row.close, 2)}</td>
          <td class="right">${number(row.high, 2)}</td>
          <td class="right">${number(row.low, 2)}</td>
          <td class="right ${trendClass(row.changePct)}">${signedPct(row.changePct)}</td>
          <td class="right">${hands(row.volumeShares)}</td>
          <td class="right">${money(row.amount)}</td>
          <td class="right">${row.turnover === null ? '—' : `${number(row.turnover, 2)}%`}</td>
        </tr>`,
      )
      .join('')}</tbody>`;
}

/* ---------------- 交互绑定 ---------------- */

function applyPreset(name) {
  $('change').value = '';
  $('board').value = '';
  $('industry').value = '';
  $('minPrice').value = '';
  $('maxPrice').value = '';
  $('minTurnover').value = '';
  $('q').value = '';
  $('excludeSt').checked = false;
  state.sort = 'amount';
  state.order = 'desc';
  if (name === 'active') {
    $('change').value = 'active';
    $('minTurnover').value = '3';
    state.sort = 'amount';
  } else if (name === 'gainers') {
    $('change').value = 'up';
    state.sort = 'changePct';
    state.order = 'desc';
  } else if (name === 'lowpe') {
    $('sort').value = 'peTtm:asc';
    state.sort = 'peTtm';
    state.order = 'asc';
    $('minPrice').value = '1';
    $('excludeSt').checked = true;
  } else {
    $('sort').value = 'amount:desc';
  }
  $('sort').value = `${state.sort}:${state.order}`;
  if (!$('sort').value) $('sort').value = 'amount:desc';
  state.page = 1;
  loadSnapshot();
}

function resetFilters() {
  for (const id of FILTER_IDS) {
    const el = $(id);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = false;
    else el.value = '';
  }
  $('sort').value = 'amount:desc';
  state.sort = 'amount';
  state.order = 'desc';
  state.page = 1;
  loadSnapshot();
}

$('apply-btn').addEventListener('click', () => {
  state.page = 1;
  loadSnapshot();
});
$('refresh-btn').addEventListener('click', refreshMarket);
$('reset-btn').addEventListener('click', resetFilters);
$('export-btn').addEventListener('click', () => {
  window.location.href = `/api/market/export.csv?${collectParams(false)}`;
});
$('q').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    state.page = 1;
    loadSnapshot();
  }
});
$('change').addEventListener('change', () => {
  state.page = 1;
  loadSnapshot();
});
$('board').addEventListener('change', () => {
  state.page = 1;
  loadSnapshot();
});
$('industry').addEventListener('change', () => {
  state.page = 1;
  loadSnapshot();
});
$('sort').addEventListener('change', (event) => {
  const [sort, order] = String(event.target.value).split(':');
  state.sort = sort;
  state.order = order;
  state.page = 1;
  loadSnapshot();
});
document.querySelectorAll('[data-preset]').forEach((button) => {
  button.addEventListener('click', () => applyPreset(button.dataset.preset));
});
$('detail-close').addEventListener('click', () => {
  $('detail-panel').style.display = 'none';
  state.selected = null;
  document.querySelectorAll('.market-table tbody tr').forEach((tr) => tr.classList.remove('selected-row'));
});
$('period-group').addEventListener('click', (event) => {
  const button = event.target.closest('[data-period]');
  if (!button) return;
  state.period = button.dataset.period;
  $('period-group').querySelectorAll('[data-period]').forEach((item) => item.classList.toggle('active', item === button));
  loadKline();
});
$('adjust').addEventListener('change', (event) => {
  state.adjust = event.target.value;
  loadKline();
});
$('limit').addEventListener('change', (event) => {
  state.limit = Number(event.target.value);
  loadKline();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.meta) loadSnapshot({ silent: true });
});

loadSnapshot();
