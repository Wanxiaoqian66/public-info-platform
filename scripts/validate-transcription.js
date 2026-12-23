/**
 * 校验《中国统计年鉴》分行业 GDP 的人工转录结果。
 *
 * 用法：把转录结果保存为
 *   data/nbs-yearbook/transcribed/industry-value-added.csv   （单位：亿元）
 *   data/nbs-yearbook/transcribed/industry-contribution.csv  （单位：%）
 * 然后运行： node scripts/validate-transcription.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 注意：项目路径含中文，必须用 fileURLToPath 解码，不能直接取 URL.pathname
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'data', 'nbs-yearbook', 'transcribed');

const num = (v) => {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/[,\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/**
 * 读取 CSV 并自动识别编码：
 *  - 带 BOM 或能按 UTF-8 正常解码 → UTF-8
 *  - 否则回退 GBK（Excel 在中文 Windows 上另存 CSV 常用 GBK，否则行标签会变成乱码）
 */
function readCsvText(file) {
  const buf = fs.readFileSync(file);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: buf.subarray(3).toString('utf8'), encoding: 'UTF-8 (BOM)' };
  }
  const asUtf8 = buf.toString('utf8');
  if (!asUtf8.includes('\uFFFD')) return { text: asUtf8, encoding: 'UTF-8' };
  try {
    return { text: new TextDecoder('gbk').decode(buf), encoding: 'GBK' };
  } catch {
    return { text: asUtf8, encoding: 'UTF-8（含无法解码字符）' };
  }
}

function readCsv(file) {
  const { text: rawText, encoding } = readCsvText(file);
  const text = rawText.replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = lines[0].split(',').map((h) => h.trim());
  const years = header.slice(1).map((y) => Number(y));
  const rows = new Map();
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    const label = cells[0].trim();
    rows.set(
      label,
      cells.slice(1).map((c) => num(c)),
    );
  }
  return { years, rows, encoding };
}

const fmt = (v, d = 1) => (v === null || v === undefined ? '—' : v.toFixed(d));
const pct = (v, base) => (base ? Math.abs(v / base) * 100 : 0);

let problems = 0;
function check(label, ok, detail) {
  if (!ok) problems += 1;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ' —— ' + detail : ''}`);
}

/** 从平台快照里取年度 GDP（亿元），用于交叉校验 */
function platformAnnualGdp() {
  try {
    const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'snapshot.json'), 'utf8'));
    const gdp = snap.modules?.find((m) => m.id === 'cn-gdp');
    const rows = gdp?.dataset?.annual || [];
    return new Map(rows.map((r) => [r.year, r.gdpYi]));
  } catch {
    return new Map();
  }
}

function validateValueAdded() {
  const file = path.join(DIR, 'industry-value-added.csv');
  console.log('\n=== ① 分行业增加值（单位：亿元）===');
  if (!fs.existsSync(file)) {
    console.log('  未找到 ' + path.relative(ROOT, file) + '，跳过');
    return;
  }
  const { years, rows, encoding } = readCsv(file);
  console.log(`  文件编码：${encoding}`);
  const gdpMap = platformAnnualGdp();
  const INDUSTRIES = [...rows.keys()].filter((k) => k !== '合计');
  let checked = 0;

  years.forEach((year, i) => {
    const total = rows.get('合计')?.[i];
    const parts = INDUSTRIES.map((k) => rows.get(k)?.[i]);
    const filled = parts.filter((v) => v !== null && v !== undefined);
    if (total === null && filled.length === 0) return;
    checked += 1;

    const sum = filled.reduce((a, b) => a + b, 0);
    if (total !== null && filled.length === INDUSTRIES.length) {
      check(`${year} 行业合计 = 合计行`, pct(sum - total, total) < 0.1, `行业合计 ${fmt(sum)} vs 合计 ${fmt(total)}`);
    }
    const gdp = gdpMap.get(year);
    if (total !== null && gdp) {
      check(`${year} 合计 = 平台 GDP`, pct(total - gdp, gdp) < 0.5, `年鉴 ${fmt(total)} vs 平台 ${fmt(gdp)}`);
    }
    // 三次产业钩稽：第一产业≈农林牧渔业；第二产业≈工业+建筑业
    const agri = rows.get('农林牧渔业')?.[i];
    const ind = rows.get('工业')?.[i];
    const con = rows.get('建筑业')?.[i];
    if (total !== null && agri !== null && ind !== null && con !== null) {
      const third = total - agri - (ind + con);
      check(`${year} 第三产业推算为正`, third > 0, `一产 ${fmt(agri)} + 二产 ${fmt(ind + con)} → 三产 ${fmt(third)}`);
    }
  });
  console.log(`  共校验 ${checked} 个年度`);
}

function validateContribution() {
  const file = path.join(DIR, 'industry-contribution.csv');
  console.log('\n=== ② 行业贡献率（单位：%）===');
  if (!fs.existsSync(file)) {
    console.log('  未找到 ' + path.relative(ROOT, file) + '，跳过');
    return;
  }
  const { years, rows, encoding } = readCsv(file);
  console.log(`  文件编码：${encoding}`);
  const THREE = ['第一产业', '第二产业', '第三产业'];
  const INDUSTRIES = [...rows.keys()].filter((k) => k !== '国内生产总值' && !THREE.includes(k));
  let checked = 0;

  years.forEach((year, i) => {
    const three = THREE.map((k) => rows.get(k)?.[i]).filter((v) => v !== null && v !== undefined);
    const inds = INDUSTRIES.map((k) => rows.get(k)?.[i]).filter((v) => v !== null && v !== undefined);
    if (three.length === 0 && inds.length === 0) return;
    checked += 1;
    if (three.length === 3) {
      const sum = three.reduce((a, b) => a + b, 0);
      check(`${year} 三次产业贡献率合计≈100`, Math.abs(sum - 100) < 1.5, `合计 ${fmt(sum, 2)}%`);
    }
    if (inds.length === INDUSTRIES.length) {
      const sum = inds.reduce((a, b) => a + b, 0);
      check(`${year} 行业贡献率合计≈100`, Math.abs(sum - 100) < 1.5, `合计 ${fmt(sum, 2)}%`);
    }
  });
  console.log(`  共校验 ${checked} 个年度`);
}

console.log('《中国统计年鉴》分行业 GDP 转录校验');
console.log('模板：data/nbs-yearbook/templates/　结果：data/nbs-yearbook/transcribed/');
const hasAny = ['industry-value-added.csv', 'industry-contribution.csv'].some((f) => fs.existsSync(path.join(DIR, f)));
if (!hasAny) {
  console.log('\n尚未找到转录结果。请按 data/nbs-yearbook/INDEX.md 的步骤：');
  console.log('  1) 打开 data/nbs-yearbook/templates/*.csv');
  console.log('  2) 对照 data/nbs-yearbook/<版本>/C03-06.jpg、C03-07.jpg、C03-08.jpg 填入数字');
  console.log('  3) 另存为 data/nbs-yearbook/transcribed/ 下的同名文件后重新运行本脚本');
  process.exit(0);
}
validateValueAdded();
validateContribution();
console.log(
  problems === 0
    ? '\n全部检查通过 ✅'
    : `\n有 ${problems} 项未通过 ❌ —— 请对照 data/nbs-yearbook/<版本>/ 下的原图复核对应年份。`,
);
