/**
 * OCR 年鉴「3-6 分行业增加值」并拼接成 行业 × 年份 面板。
 * 验证：每张表首行「国内生产总值」必须与平台全国 GDP 序列对上，否则跳过该表。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createWorker } from 'tesseract.js';

const ROOT = process.cwd();
const BASE = path.join(ROOT, 'data', 'nbs-yearbook');
const PRE = path.join(ROOT, 'data', 'ocr-preprocessed');
const LANG = path.join(ROOT, 'node_modules', '@tesseract.js-data', 'chi_sim', '4.0.0_best_int');
const PY = process.env.PYTHON || 'python';

const INDUSTRIES = [
  '农林牧渔业','采矿业','制造业','电力、热力、燃气及水生产和供应业','建筑业','批发和零售业',
  '交通运输、仓储和邮政业','住宿和餐饮业','信息传输、软件和信息技术服务业','金融业','房地产业',
  '租赁和商务服务业','科学研究和技术服务业','水利、环境和公共设施管理业','居民服务、修理和其他服务业',
  '教育','卫生和社会工作','文化、体育和娱乐业','公共管理、社会保障和社会组织',
];

const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'snapshot.json'), 'utf8'));
const national = new Map(snap.modules.find((m) => m.id === 'cn-gdp').dataset.annual.map((r) => [r.year, r.gdpYi]));

fs.mkdirSync(PRE, { recursive: true });
// 预处理所有行业表
const pyCode = `
from PIL import Image, ImageOps, ImageFilter
from pathlib import Path
base = Path(r"${BASE}")
out = Path(r"${PRE}")
for d in sorted(base.iterdir()):
    if not d.is_dir() or not d.name.isdigit(): continue
    imgs = list(d.glob("C03-06.jpg")) + list(d.glob("C0306.jpg")) + list(d.glob("CH0306.jpg")) + list(d.glob("0306CH.jpg"))
    if not imgs: continue
    img = Image.open(imgs[0]).convert("L"); w,h = img.size
    img = img.resize((w*2,h*2), Image.LANCZOS)
    img = ImageOps.autocontrast(img, cutoff=1)
    img = img.filter(ImageFilter.SHARPEN)
    img.save(out / (d.name + "-ind.png"))
`;
execFileSync(PY, ['-c', pyCode], { stdio: 'inherit' });

const worker = await createWorker('chi_sim', 1, { langPath: LANG, cachePath: path.join(ROOT, 'data', 'ocr-cache'), logger: () => {} });
await worker.setParameters({ tessedit_pageseg_mode: '6' });

const panel = new Map(); // industry -> {year: value}
let tables = 0;
let matched = 0;

for (const file of fs.readdirSync(PRE).filter((f) => f.endsWith('-ind.png')).sort()) {
  const edition = Number(file.split('-')[0]);
  const { data } = await worker.recognize(path.join(PRE, file));
  tables += 1;

  const lines = data.text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const rows = [];
  for (const line of lines) {
    // 同时接受带小数与不带小数的数值（部分年份在年鉴中以整数呈现）
    const nums = [...line.matchAll(/\d[\d,]{3,}(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, '')));
    if (nums.length >= 4) rows.push({ line, nums });
  }
  if (rows.length < 18) { console.log(`${edition} 版: 只找到 ${rows.length} 行，跳过`); continue; }

  // 年鉴 3-6 的列固定为「本版倒数第 5 至倒数第 2 个年度」，直接用版号推年份，
  // 再用全国 GDP 做 ±10% 的宽松校验（旧版为修订前口径，与现行序列有 2-3% 差异）。
  const total = rows[0].nums;
  const years = [edition - 5, edition - 4, edition - 3, edition - 2];
  const sane = years.every((y, i) => {
    const g = national.get(y);
    return g ? Math.abs(total[i] / g - 1) < 0.1 : true;
  });
  if (!sane) { console.log(`${edition} 版: 合计 ${total.join('/')} 与全国序列偏差过大，跳过`); continue; }

  const dataRows = rows.slice(1, 1 + INDUSTRIES.length);
  if (dataRows.length < INDUSTRIES.length) { console.log(`${edition} 版: 行业行不足，跳过`); continue; }

  dataRows.forEach((row, i) => {
    if (!panel.has(INDUSTRIES[i])) panel.set(INDUSTRIES[i], {});
    years.forEach((y, j) => { if (y && row.nums[j]) panel.get(INDUSTRIES[i])[y] = row.nums[j]; });
  });
  matched += 1;
  console.log(`${edition} 版: 通过校验，年份 ${years.join(', ')}（合计 ${total.join(' / ')}）`);
}
await worker.terminate();

const allYears = [...new Set([...panel.values()].flatMap((o) => Object.keys(o).map(Number)))].sort((a, b) => a - b);
const out = path.join(BASE, 'industry-gdp.csv');
const lines = ['行业,' + allYears.join(','), ...INDUSTRIES.map((ind) => ind + ',' + allYears.map((y) => panel.get(ind)?.[y] ?? '').join(','))];
fs.writeFileSync(out, '\uFEFF' + lines.join('\r\n'), 'utf8');
console.log(`\n处理 ${tables} 张表，${matched} 张通过校验；输出 ${allYears.length} 个年份：${allYears.join(', ')}`);
