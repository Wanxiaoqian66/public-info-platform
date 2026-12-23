import { config } from '../server/config.js';
import { readJson } from '../server/lib/store.js';
import { buildSnapshot } from '../server/pipeline.js';

const started = Date.now();
const previous = await readJson(config.paths.snapshot, null);
const snapshot = await buildSnapshot({ previous, log: (l) => console.log(`  · ${l}`) });

console.log('\n抓取完成');
console.log(`  模式：${snapshot.mode}`);
console.log(`  模块：${snapshot.summary.modulesOk}/${snapshot.summary.modules} 正常`);
console.log(`  数据源：${snapshot.summary.sourcesOk}/${snapshot.summary.sources} 正常（必需源 ${snapshot.summary.requiredSourcesOk}/${snapshot.summary.requiredSources}）`);
for (const m of snapshot.modules) {
  console.log(
    `  [${m.status}] ${m.title} — 最新期次 ${m.asOf?.periodLabel || m.asOf?.quarterLabel || m.asOf?.quarter || 'n/a'}（${(m.cards || []).length} 卡片 / ${(m.charts || []).length} 图表 / ${(m.tables || []).length} 表格）`,
  );
}
console.log(`  事件记录：${snapshot.eventCount} 条`);
console.log(`  用时：${Date.now() - started}ms`);
