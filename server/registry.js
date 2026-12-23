import * as cnGdp from './modules/cn-gdp.js';
import * as cnCpi from './modules/cn-cpi.js';
import * as cnPmi from './modules/cn-pmi.js';
import * as cnTrade from './modules/cn-trade.js';
import * as cnFiscal from './modules/cn-fiscal.js';
import * as cnIndustry from './modules/cn-industry.js';
import * as cnRetail from './modules/cn-retail.js';
import * as cnAuto from './modules/cn-auto.js';
import * as cnMoney from './modules/cn-money.js';
import * as cnMetals from './modules/cn-metals.js';

/**
 * 模块注册表 —— 平台的可扩展点。
 * 新增公共信息模块（CPI、PMI、财政、外贸、股票行情…）只需在此登记，
 * 服务端会自动巡检其数据源，前端会自动渲染其卡片 / 图表 / 表格。
 */
export const modules = [cnGdp, cnCpi, cnPmi, cnIndustry, cnRetail, cnTrade, cnFiscal, cnAuto, cnMoney, cnMetals];

export const plannedModules = [];

export const byId = new Map(modules.map((m) => [m.id, m]));
