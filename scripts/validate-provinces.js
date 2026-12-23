/**
 * 校验省级 GDP 转录：各省合计应约等于全国 GDP（差额来自未分配/统计误差，通常 <1%）。
 * 模板：data/nbs-yearbook/provinces/template.csv
 * 结果：data/nbs-yearbook/provinces/province-gdp.csv（同样的列结构）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'data', 'nbs-yearbook', 'provinces', 'province-gdp.csv');
const PROVINCES = ['北京','天津','河北','山西','内蒙古','辽宁','吉林','黑龙江','上海','江苏','浙江','安徽','福建','江西','山东','河南','湖北','湖南','广东','广西','海南','重庆','四川','贵州','云南','西藏','陕西','甘肃','青海','宁夏','新疆'];

function readCsvText(file) {
  const buf = fs.readFileSync(file);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  const utf8 = buf.toString('utf8');
  return utf8.includes('\uFFFD') ? new TextDecoder('gbk').decode(buf) : utf8;
}

if (!fs.existsSync(FILE)) {
  console.log('未找到 data/nbs-yearbook/provinces/province-gdp.csv');
  console.log('请复制 template.csv 为 province-gdp.csv，对照 data/nbs-yearbook/provinces/<年鉴版本>/C03-09.jpg 填入各省 GDP（亿元）。');
  process.exit(0);
}

const lines = readCsvText(FILE).replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
const header = lines[0].split(',').map((h) => h.trim());
const years = header.slice(1).map(Number);
const rows = new Map();
for (const line of lines.slice(1)) {
  const cells = line.split(',');
  rows.set(cells[0].trim(), cells.slice(1).map((c) => (c.trim() === '' ? null : Number(c))));
}

let national = new Map();
try {
  const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'snapshot.json'), 'utf8'));
  const gdp = snap.modules?.find((m) => m.id === 'cn-gdp');
  national = new Map((gdp?.dataset?.annual || []).map((r) => [r.year, r.gdpYi]));
} catch {}

let problems = 0;
console.log('省级 GDP 转录校验（单位：亿元）\n');
years.forEach((year, i) => {
  const values = PROVINCES.map((p) => rows.get(p)?.[i]).filter((v) => v !== null && Number.isFinite(v));
  if (values.length === 0) return;
  const sum = values.reduce((a, b) => a + b, 0);
  const nat = national.get(year);
  const diff = nat ? ((sum - nat) / nat) * 100 : null;
  const ok = values.length === PROVINCES.length && (diff === null || Math.abs(diff) < 1);
  if (!ok) problems += 1;
  console.log(
    `  ${ok ? '✓' : '✗'} ${year}: 已填 ${values.length}/31 省，合计 ${sum.toFixed(1)}` +
      (nat ? `，全国 ${nat.toFixed(1)}，偏差 ${diff.toFixed(2)}%` : '，无全国对照'),
  );
});
console.log(problems === 0 ? '\n全部通过 ✅' : `\n有 ${problems} 个年度未通过 ❌，请回原图复核。`);
