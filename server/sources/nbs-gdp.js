import { config } from '../config.js';
import { fetchText } from '../lib/fetch-json.js';

export const id = 'nbs-gdp';
export const name = '国家统计局 · 国家数据';
export const homepage = 'https://data.stats.gov.cn/';

/**
 * 备用源：国家统计局「国家数据」接口。
 * 说明：该接口对部分网络出口返回 403（需要浏览器 Cookie / 特定出口 IP），
 * 因此在本平台中作为可选源，默认关闭，失败不影响主流程。
 */
export async function fetchData() {
  const url =
    'https://data.stats.gov.cn/easyquery.htm?m=QueryData&dbcode=hgnd' +
    '&rowcode=zb&colcode=sj&wds=%5B%5D&dfwds=%5B%7B%22wdcode%22%3A%22sj%22%2C%22valuecode%22%3A%22LAST5%22%7D%5D';
  const { text, latencyMs, status } = await fetchText(url, {
    headers: {
      referer: homepage,
      accept: 'application/json, text/javascript, */*; q=0.01',
      'x-requested-with': 'XMLHttpRequest',
    },
    timeoutMs: config.request.timeoutMs,
    retries: 0,
  });
  const json = JSON.parse(text);
  if (!json?.returndata) throw new Error('国家统计局返回结构变化');
  return {
    records: json.returndata.datanodes || [],
    meta: { url, homepage, latencyMs, status, optional: true },
  };
}
