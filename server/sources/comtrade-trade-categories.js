import { fetchJson } from '../lib/fetch-json.js';

export const id = 'comtrade-trade-categories';
export const name = 'UN Comtrade · 中国 HS 商品章节进出口';
export const homepage = 'https://comtradeplus.un.org/';

const API = 'https://comtradeapi.un.org/public/v1/preview/C/A/HS';
const TO_YI_USD = 1e8;

const CATEGORY_DEFS = [
  { key: 'agriculture', name: '农产品与食品', chapters: 'HS 01–24', codes: range('01', '24') },
  { key: 'minerals-energy', name: '矿产品与能源', chapters: 'HS 25–27', codes: range('25', '27') },
  { key: 'chemicals', name: '化工产品', chapters: 'HS 28–38', codes: range('28', '38') },
  { key: 'plastics-rubber', name: '塑料及橡胶制品', chapters: 'HS 39–40', codes: range('39', '40') },
  { key: 'leather', name: '皮革及制品', chapters: 'HS 41–43', codes: range('41', '43') },
  { key: 'wood-paper', name: '木材、纸浆及纸制品', chapters: 'HS 44–49', codes: range('44', '49') },
  { key: 'textiles', name: '纺织原料及服装', chapters: 'HS 50–63', codes: range('50', '63') },
  { key: 'footwear', name: '鞋帽、羽毛及发制品', chapters: 'HS 64–67', codes: range('64', '67') },
  { key: 'stone-ceramic-glass', name: '石材、陶瓷及玻璃', chapters: 'HS 68–70', codes: range('68', '70') },
  { key: 'precious-metals', name: '贵金属及珠宝', chapters: 'HS 71', codes: ['71'] },
  { key: 'base-metals', name: '贱金属及制品', chapters: 'HS 72–83', codes: range('72', '83') },
  { key: 'machinery', name: '机械设备', chapters: 'HS 84', codes: ['84'] },
  { key: 'electronics', name: '电子及电气设备', chapters: 'HS 85', codes: ['85'] },
  { key: 'transport', name: '车辆及运输设备', chapters: 'HS 86–89', codes: range('86', '89') },
  { key: 'instruments', name: '光学、医疗及精密仪器', chapters: 'HS 90–92', codes: range('90', '92') },
  { key: 'arms', name: '武器及弹药', chapters: 'HS 93', codes: ['93'] },
  { key: 'furniture-misc', name: '家具、玩具及杂项制品', chapters: 'HS 94–96', codes: range('94', '96') },
  { key: 'art', name: '艺术品及收藏品', chapters: 'HS 97', codes: ['97'] },
  { key: 'special', name: '特殊交易及未分类', chapters: 'HS 99 等', codes: ['99'] },
];

function range(start, end) {
  const from = Number(start);
  const to = Number(end);
  return Array.from({ length: to - from + 1 }, (_, i) => String(from + i).padStart(2, '0'));
}

function categoryUrl(year) {
  return (
    `${API}?reporterCode=156&period=${year}&partnerCode=0&partner2Code=0` +
    '&cmdCode=AG2&flowCode=X%2CM&customsCode=C00&motCode=0&maxRecords=500'
  );
}

async function fetchYear(year) {
  const { json, latencyMs, url } = await fetchJson(categoryUrl(year), {
    headers: { 'user-agent': 'PublicInfoPlatform/0.1' },
    timeoutMs: 45000,
    retries: 2,
  });
  const rows = Array.isArray(json?.data) ? json.data : [];
  if (!rows.length) throw new Error(`UN Comtrade ${year} 年商品章节数据为空`);
  return { rows, latencyMs, url, year };
}

const sumCodes = (rows, flow, codes) => {
  const wanted = new Set(codes);
  return rows
    .filter((r) => r.flowCode === flow && wanted.has(String(r.cmdCode)))
    .reduce((sum, r) => sum + (Number(r.primaryValue) || 0), 0);
};

const pctChange = (current, previous) =>
  previous > 0 ? Number((((current - previous) / previous) * 100).toFixed(1)) : null;

export async function fetchData() {
  const latestYear = new Date().getFullYear() - 1;
  const previousYear = latestYear - 1;
  // 公共预览接口限制约 1 请求/秒，两个年度必须串行。
  const latest = await fetchYear(latestYear);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const previous = await fetchYear(previousYear);

  const categories = CATEGORY_DEFS.map((def) => {
    const exportsUsd = sumCodes(latest.rows, 'X', def.codes);
    const importsUsd = sumCodes(latest.rows, 'M', def.codes);
    const prevExportsUsd = sumCodes(previous.rows, 'X', def.codes);
    const prevImportsUsd = sumCodes(previous.rows, 'M', def.codes);
    return {
      key: def.key,
      name: def.name,
      chapters: def.chapters,
      exports: exportsUsd / TO_YI_USD,
      imports: importsUsd / TO_YI_USD,
      total: (exportsUsd + importsUsd) / TO_YI_USD,
      balance: (exportsUsd - importsUsd) / TO_YI_USD,
      exportsYoy: pctChange(exportsUsd, prevExportsUsd),
      importsYoy: pctChange(importsUsd, prevImportsUsd),
    };
  });

  const sum = (key) => categories.reduce((a, c) => a + c[key], 0);
  const totalExports = sum('exports');
  const totalImports = sum('imports');
  for (const c of categories) {
    c.exportShare = totalExports > 0 ? Number(((c.exports / totalExports) * 100).toFixed(2)) : null;
    c.importShare = totalImports > 0 ? Number(((c.imports / totalImports) * 100).toFixed(2)) : null;
    c.exports = Number(c.exports.toFixed(2));
    c.imports = Number(c.imports.toFixed(2));
    c.total = Number(c.total.toFixed(2));
    c.balance = Number(c.balance.toFixed(2));
  }

  return {
    latestYear,
    previousYear,
    categories,
    totals: {
      exports: Number(totalExports.toFixed(2)),
      imports: Number(totalImports.toFixed(2)),
      balance: Number((totalExports - totalImports).toFixed(2)),
    },
    meta: {
      url: latest.url,
      homepage,
      latencyMs: Math.max(latest.latencyMs, previous.latencyMs),
      latestYear,
      previousYear,
      chapterCount: new Set(latest.rows.map((r) => r.cmdCode)).size,
      unit: '亿美元',
      note: 'UN Comtrade 公开预览接口；一般贸易口径，CIF 进口、FOB 出口',
    },
  };
}
