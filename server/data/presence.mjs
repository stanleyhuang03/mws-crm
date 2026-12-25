// What the loaded dataset really contains, as booleans (meta.has).
//
// The pilot base supplies a fraction of the model: most optional tables and
// columns are absent by construction. A page, menu item, panel or tile whose
// source is absent must render nothing (constraint 8) instead of zeros or
// 暂无, and the browser must not guess that from an empty array: "this rep has
// no late dealers" and "the source has no replenishment interval at all" look
// the same in a scoped snapshot. So the server states the facts once, from the
// whole validated dataset, and the front end only reads them.
//
// Each entry is a fixed name and a pure test. Only booleans leave the server:
// no counts, no codes, no cell content. The names pass the same forbidden-word
// audit as the view-model shapes.
const some = (rows, test) => Array.isArray(rows) && rows.some(test);
const has = (v) => v !== undefined && v !== null;
const ofType = (types, test = () => true) => (ds) => some(ds.engagements, (e) => types.includes(e.type) && test(e));

export const PRESENCE = Object.freeze({
  // 金蝶出库（或订单汇总）月汇总：客户详情的出库节奏由它推导。
  shipments: (ds) => some(ds.shipments, () => true),
  // 待办事项、今天要办：跟进任务。
  caseTasks: (ds) => some(ds.caseTasks, () => true),
  // 客户级下一步（试点底座：拜访跟进记录）。
  customerTasks: (ds) => some(ds.customerTasks, () => true),
  // 成品 × 我方产品 矩阵。
  catalog: (ds) => some(ds.catalogLinks, () => true),
  // 产品族明细：经营分析的交叉销售、增长分析。
  families: (ds) => some(ds.families, () => true) && some(ds.customerFamilies, () => true),
  // 客户月/季目标：增长分析。
  customerTargets: (ds) => some(ds.customers, (c) => has(c.monthTarget) && has(c.quarterTarget)),
  dealerPlans: (ds) => some(ds.dealerPlans, () => true),
  terminalPlans: (ds) => some(ds.terminalPlans, () => true),
  // 指导价与成交价：价格实现率、价格偏差。
  price: (ds) => some(ds.customerMetrics, (m) => has(m.guidePrice) && has(m.price)),
  // 补货间隔与晚于惯例天数（客户级）。
  interval: (ds) => some(ds.customerMetrics, (m) => has(m.intervalDays) && has(m.lateDays)),
  // 逐日趋势点。
  trends: (ds) => some(ds.trendSeries, () => true) && some(ds.trendPoints, () => true),
  // 经销商存量跟进及其库存、动销（经销商填报）。
  dealerStock: ofType([0], (e) => has(e.stock) || has(e.sold)),
  // 终端存量跟进及其应用用量（客户反馈）。
  terminalUsage: ofType([2], (e) => has(e.usage) && has(e.base)),
  // 经销商开发、终端项目。
  dealerDev: ofType([1]),
  projects: ofType([3]),
  // 阶段停留天数、首次量产日期：业务员「本月新增」两张卡片。
  stageDays: ofType([1, 3], (e) => has(e.days)),
  production: ofType([3], (e) => has(e.production)),
  samples: (ds) => some(ds.samples, () => true),
  // 试样工时（任务登记）。
  sampleHours: (ds) => some(ds.samples, (s) => has(s.hours)),
  // 试样后的首单、复购出库：新品商业化。
  sampleOrders: (ds) => some(ds.samples, (s) => has(s.firstShipment) && has(s.repeatShipment)),
});

const FORBIDDEN = /cost|profit|margin|成本|利润|毛利/i;
for (const name of Object.keys(PRESENCE)) if (FORBIDDEN.test(name)) throw Error("禁止向销售界面输出字段 " + name);

/** @returns {Record<keyof typeof PRESENCE, boolean>} one boolean per fixed name, nothing else */
export function presenceOf(dataset) {
  return Object.fromEntries(Object.entries(PRESENCE).map(([name, test]) => [name, test(dataset) === true]));
}
