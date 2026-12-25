const phases = [
  [
    "筛选经销商",
    "核查渠道",
    "谈首批货",
    "首批铺货",
    "核实动销",
    "确认二购",
    "已二购",
  ],
  [
    "确认需求",
    "寄样待评",
    "应用验证",
    "报价确认",
    "准入试产",
    "首单跟踪",
    "已复购",
  ],
];
const gates = [
  [
    "核实覆盖区域、下游类型和现有品牌",
    "确认仓配、业务团队和区域重叠",
    "敲定首批品项、数量和价格边界",
    "核实首批签收与实际铺货网点",
    "回收下游销量与剩余库存",
    "确认二次补货单和到货日期",
    "移交日常补货管理",
  ],
  [
    "确认应用场景、用量、目标价和决策人",
    "送达样品，约定测试和反馈日期",
    "取得客户应用测试结论",
    "确认报价、规格和预计用量",
    "完成采购准入及现场应用验证",
    "核对首批使用结果和二购日期",
    "转入常规用量跟踪",
  ],
];
// A dealer's own project has neither a production line nor a menu to trial on.
const tech = (r) => (r.ch === 2 ? "生产线试产" : r.ch === 1 ? "客户试用" : "门店试菜"),
  need = (r) => (r.ch === 2 ? "配方定型" : r.ch === 1 ? "应用方案" : "菜品定版");
export const stockTypes = [
    "优先补货",
    "库存积压",
    "库存未报",
    "动销放缓",
    "库存正常",
  ],
  stockSteps = [
    "核实在途量并确认补货单",
    "暂停追加铺货，核实滞销网点",
    "库存覆盖未报",
    "复盘门店动销和竞品替换",
    "确认下一次盘点日期",
  ];
function coverage(r) {
  return r.stock == null || r.transit == null || r.sold == null
    ? null
    : r.sold === 0
      ? r.stock + r.transit
        ? Infinity
        : null
      : ((r.stock + r.transit) * 28) / r.sold;
}
export function stockClass(r) {
  let n = coverage(r);
  return n === null
    ? 2
    : n < 10
      ? 0
      : n > 42
        ? 1
        : r.sold < r.norm * 0.8
          ? 3
          : 4;
}
/**
 * 补货信号只看出库节奏，不读自报库存；存量跟进页读自报库存。同一家经销商两边说法相反时，
 * 有库存数据的一方为准：库存积压时，补货卡让位，改为核实动销，不再提补货。
 * stock = 该经销商的存量跟进行（type 0），没有就传 undefined。
 */
export function signalAction(signal, stock) {
  return signal.kind === "replenish" && stock?.type === 0 && stockClass(stock) === 1
    ? "自报库存积压：" + stockSteps[1] + "，暂不补货。"
    : signal.action;
}
const kind = (r) => (r.ch === 1 ? 0 : 1);
// Stage names follow what the case is, not who the customer is: a project
// (type 3) on a dealer that already buys walks the project ladder, never the
// new-dealer onboarding one.
const ladder = (r) => (r.type === 3 ? 1 : kind(r));
// 「到期」的唯一口径，信号规则（server/data/signals.mjs）和所有页面共用这一个函数：
// 距上次出库（签收）的天数超过 惯常间隔 × 倍数 × 备货系数 才算到期，返回超出的整天数。
// 倍数来自主数据 policy.signals.lateRatio；没有倍数或没有间隔时不判断（返回 0）。
export function overdueDays(elapsed, interval, ratio, factor = 1) {
  if (![elapsed, interval, ratio, factor].every(Number.isFinite) || !(interval > 0) || !(ratio > 0)) return 0;
  return Math.max(0, elapsed - Math.floor(interval * ratio * factor + 1e-9));
}
let lateRatio = null;
/** 前端在读入主数据时调用一次；服务端规则不用这个状态，直接把倍数传给 overdueDays。 */
export function useLateRatio(ratio) {
  lateRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : null;
}
/** 页面用：按当前主数据的倍数判断一行是否到期，返回超期天数。 */
export const lateBy = (elapsed, interval) => overdueDays(elapsed, interval, lateRatio);
export function phase(r) {
  return r.type === 3 && r.stage === 4 ? tech(r) : phases[ladder(r)][r.stage];
}
export function block(r) {
  return r.type === 0
    ? stockTypes[stockClass(r)]
    : r.type === 2
      ? r.usage == null || r.base == null
        ? "用量未报"
        : r.usage < r.base * 0.8
          ? "用量下降"
          : "常规供货"
      : phase(r);
}
export function actionable(r) {
  return r.type === 0
    ? [0, 1, 3].includes(stockClass(r)) || lateBy(r.elapsed, r.interval) > 0
    : r.type === 2
      ? r.usage < r.base * 0.8
      : r.stage < 6;
}
export function advice(r) {
  if (r.type === 0)
    return [2, 4].includes(stockClass(r)) && lateBy(r.elapsed, r.interval) > 0
      ? "补货已到期，先核实订货节奏"
      : stockSteps[stockClass(r)];
  if (r.type === 2)
    return r.usage < r.base * 0.8
      ? r.ch === 2
        ? "核实产线开工、配方份额和替代情况"
        : "核实营业门店数、菜品销量和单份用量"
      : "确认下一批用量和交期";
  if (r.type === 3 && r.stage === 2) return "确认" + need(r) + "及应用结果";
  if (r.type === 3 && r.stage === 4) return "协调" + tech(r) + "并取得验收结论";
  return gates[ladder(r)][r.stage];
}
