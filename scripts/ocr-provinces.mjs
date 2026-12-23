/**
 * OCR 年鉴「3-9 地区生产总值」图片，提取 31 个省级行政区 GDP（亿元）。
 * 依赖：tesseract.js + @tesseract.js-data/chi_sim（本地 npm 包，无需外网）
 * 输出：data/nbs-yearbook/provinces/province-gdp.csv
 */
import fs from 'node:fs';
import path from 'node:path';
import { createWorker } from 'tesseract.js';

const ROOT = path.resolve(process.cwd());
const BASE = path.join(ROOT, 'data', 'nbs-yearbook', 'provinces');
const LANG = path.join(ROOT, 'node_modules', '@tesseract.js-data', 'chi_sim', '4.0.0_best_int');
const CACHE = path.join(ROOT, 'data', 'ocr-cache');

const PROVINCES = [
  '北京','天津','河北','山西','内蒙古','辽宁','吉林','黑龙江','上海','江苏','浙江','安徽','福建','江西','山东',
  '河南','湖北','湖南','广东','广西','海南','重庆','四川','贵州','云南','西藏','陕西','甘肃','青海','宁夏','新疆',
];

// 2025 版 → 2024 年数据；依次往前
const EDITIONS = [2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018, 2017, 2016, 2015];

const findImage = (edition) => {
  const pre = path.join(BASE, 'preprocessed', `${edition}.png`);
  if (fs.existsSync(pre)) return pre;
  const dir = path.join(BASE, String(edition));
  if (!fs.existsSync(dir)) return null;
  const file = fs.readdirSync(dir).find((f) => /\.jpg$/i.test(f));
  return file ? path.join(dir, file) : null;
};

/** 从一行 OCR 文本里取第一个 4-7 位的数字（GDP 亿元） */
function firstAmount(line) {
  const m = line.match(/(\d{4,7})(?:\.(\d{1,2}))?/);
  if (!m) return null;
  let value = Number(m[1] + (m[2] ? '.' + m[2] : ''));
  if (!Number.isFinite(value) || value < 300) return null;
  // OCR 常丢失小数点（如 32612.7 → 326127），按量级修正
  while (value > 220000) value /= 10;
  return Number(value.toFixed(1));
}

/** 从 blocks 结构里取出所有词 + 坐标 */
function flattenWords(data) {
  const words = [];
  for (const block of data.blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        for (const w of line.words || []) {
          const text = (w.text || '').trim();
          if (!text) continue;
          words.push({ text, x0: w.bbox.x0, x1: w.bbox.x1, y: (w.bbox.y0 + w.bbox.y1) / 2 });
        }
      }
    }
  }
  return words;
}

/**
 * 按行分组，并锁定「地区生产总值」列：
 * 取「北京」行的第一个数字词的 x 位置作为该列基准，再在竖直方向的同一列取数。
 * 这样不受年份版式（列顺序、附加列）影响。
 */
function parseTable(data, nationalGdp) {
  const words = flattenWords(data);
  if (words.length === 0) return [];

  // 按 y 聚类成行（容差 8px）
  const rows = [];
  for (const w of words.sort((a, b) => a.y - b.y)) {
    const row = rows.find((r) => Math.abs(r.y - w.y) < 8);
    if (row) {
      row.words.push(w);
      row.y = (row.y + w.y) / 2;
    } else {
      rows.push({ y: w.y, words: [w] });
    }
  }
  rows.forEach((r) => r.words.sort((a, b) => a.x0 - b.x0));

  const isNum = (t) => /\d{3,}/.test(t.replace(/[^\d.]/g, ''));
  const toValue = (t) => {
    const cleaned = t.replace(/[^\d.]/g, '');
    let v = Number(cleaned);
    if (!Number.isFinite(v) || v < 300) return null;
    while (v > 220000) v /= 10;
    return Number(v.toFixed(1));
  };

  // 每行取出所有数字词（带 x）
  const numericRows = rows
    .map((r) => ({ y: r.y, nums: r.words.filter((w) => isNum(w.text)).map((w) => ({ x: w.x0, v: toValue(w.text) })).filter((n) => n.v !== null) }))
    .filter((r) => r.nums.length >= 2);
  if (numericRows.length < 25) return [];

  // 把所有数字词的 x 聚成列（按 25px 分桶）
  const bucket = new Map();
  for (const r of numericRows) for (const n of r.nums) {
    const key = Math.round(n.x / 25) * 25;
    bucket.set(key, (bucket.get(key) || 0) + 1);
  }
  const columns = [...bucket.entries()].filter(([, c]) => c >= 20).map(([x]) => x).sort((a, b) => a - b);

  // 逐列求和，选与全国 GDP 最接近的一列（±5% 内才算成功）
  let best = null;
  // 先严格匹配（±25px），不足 31 行时放宽到 ±60 / ±120，仍以全国 GDP 校验兜底
  for (const tol of [25, 60, 120]) {
    for (const col of columns) {
      const pairs = [];
      for (const r of numericRows) {
        const hit = r.nums.find((n) => Math.abs(n.x - col) < tol);
        if (!hit) continue;
        const nameWord = rows.find((row) => Math.abs(row.y - r.y) < 8)?.words.find((w) => /[\u4e00-\u9fa5]/.test(w.text));
        pairs.push({ v: hit.v, name: nameWord?.text || '' });
        if (pairs.length === PROVINCES.length) break;
      }
      if (pairs.length < 28) continue;
      const values = pairs.map((p) => p.v);
      const sum = values.reduce((a, b) => a + b, 0);
      const dev = nationalGdp ? Math.abs(sum / nationalGdp - 1) : Infinity;
      if (dev < 0.05 && (!best || pairs.length > best.pairs.length)) best = { pairs, sum, dev, col };
    }
    if (best && best.pairs.length === PROVINCES.length) break;
  }
  if (!best || best.dev > 0.05) return [];

  // 按省份名做模糊匹配（OCR 名称可能缺字），匹配不到再按顺序补齐
  const assigned = new Array(PROVINCES.length).fill(null);
  const used = new Set();
  const score = (a, b) => {
    const chars = [...b].filter((c) => a.includes(c));
    return chars.length / b.length;
  };
  for (const { v, name } of best.pairs) {
    let bestIdx = -1;
    let bestScore = 0;
    PROVINCES.forEach((p, i) => {
      if (used.has(i)) return;
      const s = score(name, p);
      if (s > bestScore) { bestScore = s; bestIdx = i; }
    });
    if (bestIdx >= 0 && bestScore >= 0.5) {
      assigned[bestIdx] = v;
      used.add(bestIdx);
    }
  }
  // 名称匹配不完整时，把剩余值按顺序填入空位
  const leftovers = best.pairs.map((p) => p.v).filter((v) => !assigned.includes(v));
  for (let i = 0; i < assigned.length && leftovers.length; i += 1) {
    if (assigned[i] === null) assigned[i] = leftovers.shift();
  }
  return assigned;
}

const worker = await createWorker('chi_sim', 1, { langPath: LANG, cachePath: CACHE, logger: () => {} });
await worker.setParameters({ tessedit_pageseg_mode: '6' });

const nationalGdp = new Map();
try {
  const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'snapshot.json'), 'utf8'));
  for (const r of snap.modules.find((m) => m.id === 'cn-gdp').dataset.annual) nationalGdp.set(r.year, r.gdpYi);
} catch {}

const results = {};
for (const edition of EDITIONS) {
  const img = findImage(edition);
  if (!img) continue;
  const { data } = await worker.recognize(img, {}, { blocks: true });
  const rows = parseTable(data, nationalGdp.get(edition - 1));
  const year = edition - 1;
  const values = rows;
  const filled = values.filter((v) => v !== null).length;
  const sum = values.reduce((a, b) => a + b, 0);
  results[year] = { edition, rows: filled, values, sum: Number(sum.toFixed(1)), confidence: Number(data.confidence.toFixed(1)) };
  console.log(`${year} 年（${edition} 版）: 识别 ${filled}/31 省，合计 ${sum.toFixed(0)} 亿元，置信度 ${data.confidence.toFixed(1)}`);
}
await worker.terminate();

// 写 CSV（省份行 × 年份列），只保留识别到 31 行的年份
const years = Object.keys(results)
  .map(Number)
  .filter((y) => results[y].rows === PROVINCES.length)
  .sort((a, b) => a - b);

if (years.length === 0) {
  console.error('没有识别完整 31 行的年份，未写 CSV');
  process.exit(1);
}

const header = ['省份', ...years].join(',');
const body = PROVINCES.map((p, i) => [p, ...years.map((y) => results[y].values[i] ?? '')].join(','));
fs.writeFileSync(path.join(BASE, 'province-gdp.csv'), '\uFEFF' + [header, ...body].join('\r\n'), 'utf8');
console.log(`\n已写入 province-gdp.csv（${years.length} 个年份：${years[0]}–${years[years.length - 1]}）`);
