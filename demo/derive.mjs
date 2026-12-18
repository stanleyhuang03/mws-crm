// All simulation is performed on a private copy at build time.
import { actionable, advice, block, phase, stockClass, stockSteps } from "../src/caseRules.js";

const sum = (rows, f) => rows.reduce((n, row) => n + f(row), 0);
const range = (n) => Array.from({ length: n }, (_, i) => i);

function part(t, i, weights) {
  let w = sum(weights, (x) => x),
    k = sum(weights.slice(0, i), (x) => x);
  return Math.round((t * (k + weights[i])) / w) - Math.round((t * k) / w);
}

const growthTypes = [
  "新客户开发",
  "交叉销售",
  "扩大份额",
  "新用途",
  "流失恢复",
];
const mainFamily = (r) => [4, 2, 1, 5, 0][r.product];
function growthFor(x) {
  const t = { 509: 1, 511: 4, 513: 2, 515: 0, 660: 1, 661: 3, 662: 1, 663: 0 };
  return growthTypes[t[x.id] ?? (x.baseId % 8 === 7 ? 0 : 1 + (x.id % 4))];
}
function familyOrder(r) {
  const i = r.id % 8,
    k = mainFamily(r);
  if (!r.p)
    return [
      [4, 2, 1, 0, 5],
      [2, 1, 0, 4],
      [1, 5, 0, 4],
      [5, 0, 4],
      [0],
      [4, 0],
      [2, 5],
      [1, 0, 5],
    ][i];
  const order = [
    k,
    ...range(8)
      .map((n) => (n + r.id) % 8)
      .filter((n) => n !== k),
  ];
  return order.slice(0, [5, 4, 4, 3, 1, 2, 2, 3][i]);
}
function isNewFamily(r, j) {
  return j === 5 || j === 7 || (r.id * 3 + j) % 17 === 1;
}
function firstFamily(r, j) {
  const order = familyOrder(r);
  return !r.isNew && [0, 2, 6].includes(r.id % 8) && order.at(-1) === j;
}
function mixOf(r, old, q) {
  const n = (old ? r.old : r.now)[q],
    order = familyOrder(r),
    weights = [
      [52, 21, 14, 8, 5],
      [79, 10, 7, 4],
      [49, 25, 16, 10],
      [61, 25, 14],
      [100],
      [74, 26],
      [80, 20],
      [52, 31, 17],
    ][r.id % 8];
  if (!old && q === 1 && order.some((j) => firstFamily(r, j))) {
    const month = mixOf(r, false, 0),
      extra = n - r.now[0],
      more = weights.map((v, i) => (firstFamily(r, order[i]) ? 0 : v));
    order.forEach((j, i) => (month[j] += part(extra, i, more)));
    return month;
  }
  const w = weights.map((v, i) =>
    old ? (firstFamily(r, order[i]) ? 0 : v + (i ? 1 : 5)) : v,
  );
  const out = range(8).map(() => 0);
  order.forEach((j, i) => (out[j] = part(n, i, w)));
  return out;
}
function downstream(r, { products: prods, demo: { cities: city } }) {
  const i = r.id % 4,
    area = city[r.p],
    app = ["团餐卤味", "鸭脖加工", "酸汤米线", "烧味拼盘"][i];
  return [
    {
      factory:
        area + ["禾谷中央厨房", "北园熟食厂", "青泉餐饮配送", "南苑食品厂"][i],
      app,
      product: prods[r.product],
      usage: [380, 240, 180, 95][i] + " 千克 / 月",
      status: "量产",
      action: "复核近三个月采购及实际用量",
    },
    {
      factory: area + ["河畔餐饮", "岭南卤味坊", "晴川餐饮", "新港配餐"][i],
      app: ["冷藏便当", "休闲肉制品", "连锁汤锅", "外卖套餐"][i],
      product: prods[r.product],
      usage: "待核实",
      status: i % 2 ? "试样" : "待验证",
      action: i % 2 ? "联合回访，确认试用结论" : "共同拜访采购与厨务负责人",
    },
    {
      factory: "尚未披露",
      app: ["连锁快餐", "熟食零售", "团餐供应", "便当配送"][i],
      product: "待确认",
      usage: "待核实",
      status: "仅有线索",
      action: "向经销商核实品类与供货路径",
    },
  ];
}
function opportunityFor(r, j, period, rows, { staff: owners, products: prods }) {
  const d = r.ch === 1,
    now = period.now[j],
    prior = period.old[j],
    owner = owners[r.p],
    i = r.id % 8;
  const app = d
    ? r.downstream[1].app
    : rows.find((x) => x.type === 2 && x.baseId === r.id)?.app ||
      "应用待确认";
  const at = (state, kind, evidence, action, use = app, who = owner) => ({
    state,
    kind,
    evidence,
    action,
    app: use,
    owner: who,
  });
  const deals = rows.filter(
    (x) => x.type === 3 && mainFamily(x) === j,
  );
  const deal = deals.find((x) => x.stage > 0 && x.stage < 5);
  if (now) {
    if (r.firstPurchase[j])
      return at(
        "已采购",
        "交叉销售",
        "本期首次采购该产品族。",
        "核对试用结果和第二笔付费订单",
      );
    if (r.isNew)
      return at(
        "已采购",
        "新客户开发",
        "客户在本年首次成交。",
        "确认首批使用及下一次采购安排",
      );
    if (j === mainFamily(r) && d)
      return at(
        "已采购",
        "新用途",
        "已有供货，第二家终端的应用尚待确认。",
        r.downstream[1].action,
      );
    if (deal)
      return at(
        "已采购",
        deal.growth,
        "已有供货，新增项目处于" + phase(deal) + "。",
        advice(deal),
        deal.app,
      );
    if (j === mainFamily(r))
      return at(
        "已采购",
        "扩大份额",
        "已稳定供货，其他供应商占比待核实。",
        "确认采购总量、供应商分配和扩供条件",
      );
    if (deals.find((x) => x.stage === 0))
      return at(
        "已采购",
        "新用途",
        "客户有新成品方向，需求尚在确认。",
        "确认试样规格和验收条件",
        deals.find((x) => x.stage === 0).app,
      );
    return at(
      "已采购",
      "待判断",
      prior
        ? "同期已有采购，尚无新增需求记录。"
        : "需查历史订单，不能据此认定首次采购。",
      "复核使用情况及补货节奏",
    );
  }
  if (deal)
    return at(
      deal.stage < 3 ? "试样中" : "已确认需求",
      deal.growth,
      "关联项目 · " + prods[deal.product] + " · " + phase(deal),
      advice(deal),
      deal.app,
      r.engineer,
    );
  if (prior > 0)
    return at(
      "待核实",
      "流失恢复",
      "去年同期采购，本期未购。",
      "先核对订货周期及替代情况，再判断是否流失",
    );
  if (j === 6)
    return at("不适用", "待判断", "暂无甜味应用。", "客户产品线变化后再评估");
  if (d && j === [3, 5, 2, 1][i])
    return at(
      "已确认需求",
      "交叉销售",
      "联访时终端提出" +
        ["弹性改善", "定制酱料", "肉感增强", "鸡汤底味"][i] +
        "需求。",
      "与经销商确认样品规格，安排终端对比测试",
      app,
      r.engineer,
    );
  if (!d && !r.isNew && j === 3 && r.ch === 2)
    return at(
      "竞品供应",
      "待判断",
      "已有其他供应商，未确认替代意愿。",
      "核实质构要求和更换供应商的条件",
    );
  return at(
    "待核实",
    "待判断",
    "当期未采购，暂缺适配依据。",
    "先确认成品及使用场景，不计入商机",
  );
}

function familyPeriod(r, q, rows, meta) {
  const period = { now: mixOf(r, false, q), old: mixOf(r, true, q) };
  period.opportunities = range(8).map((j) =>
    opportunityFor(r, j, period, rows, meta),
  );
  return period;
}

function dealerBet(i) {
  if (i === 2) return null;
  const [name, gain, days, proof, next] = [
    [
      "团餐园区扩点",
      36,
      6,
      "两家食堂同意菜单测试",
      "安排应用工程师联访，确认试用量",
    ],
    ["卤味档口试销", 12, 4, "三个档口已首购", "核实实际售出量，确认二次补货"],
    [],
    [
      "便当配送导入",
      16,
      2,
      "配送方已确认试吃时间",
      "带标准样品联访，确认首批门店",
    ],
  ][i];
  const due = ["12/17", "12/18", "", "12/22"][i];
  return { name, gain, days, proof, next, due };
}

function dealerPlan(r, stock, prods) {
  const i = r.id % 4;
  const target = r.targets[1],
    actual = r.now[1],
    prior = r.old[1],
    base = Math.max(
      prior,
      Math.round(target * [0.72, 0.81, 0.74, 0.68][i]),
    );
  const quarters = [0.93, 1.12, 0.84, 1.04].map((t, j) =>
    j === 3 ? actual : Math.round(target * t * [0.96, 1, 0.91, 0.85][i]),
  );
  const policy = [
    "管理层共同复盘，应用工程师陪访重点工厂",
    "新品培训与联合试销，按终端补货复盘",
    "按区域组织联合路演，验证新用途",
    "标准工具包支持，优先跟踪异常",
  ][i];
  const launch = [31, 27, 18, 9][i],
    launchGoal = [48, 32, 30, 24][i],
    first = [24, 18, 12, 6][i],
    repeat = [16, 7, 5, 2][i],
    steady = [9, 3, 2, 1][i];
  const focus = [
    "北部团餐园区",
    "西部卤味档口",
    "新城连锁门店",
    "近郊集中供餐点",
  ][i];
  const weights = [
    [20, 45, 25, 10],
    [30, 25, 35, 10],
    [36, 32, 22, 10],
    [28, 25, 37, 10],
  ][i];
  const allocation = [
    [15, 33, 42, 10],
    [48, 22, 20, 10],
    [34, 36, 30, 0],
    [21, 18, 44, 17],
  ][i];
  const fresh = prods[(r.product + 1) % prods.length];
  const sources = ["新区域拓展", "新品导入", "流失品项恢复", "存量品项增长"];
  const moves = [
    "走访" + focus + "，确认首批铺货量",
    "核对" + fresh + "到店与二次订货",
    "复查停购清单，确认恢复采购条件",
    stock ? stockSteps[stockClass(stock)] : "核实库存和动销",
  ];
  const planned = [weights[2], weights[1], weights[3], weights[0]],
    credited = [allocation[2], allocation[1], allocation[3], allocation[0]];
  const inc = actual - prior;
  const dates = ["12/23", "12/21", "12/25", stock ? stock.due.slice(5).replace("-", "/") : "12/17"];
  return {
    policy,
    focus,
    priorQuarterTotal: base,
    quarterlyOrders: quarters,
    launchProduct: fresh,
    launchOutlets: launch,
    launchGoal,
    firstBuyers: first,
    repeatBuyers: repeat,
    thirdBuyers: steady,
    promotionBudget: [20, 16, 12, 8][i],
    promotionSpend: [13, 12, 9, 4][i],
    restoredItems: [2, 1, 0, 1][i],
    restoreGoal: 3,
    visitFactory: r.downstream[1].factory,
    visitAction: r.downstream[1].action,
    visitDue: ["12/17", "12/18", "12/21", "12/22"][i],
    coverageDue: "12/23",
    reviewDue: "12/29",
    reviewPartner: i === 0 ? r.sponsor : "大区经理",
    growth: moves.map((action, k) => ({
      source: sources[k],
      planned: part(target - base, k, planned),
      credited: part(inc, k, credited),
      action,
      due: dates[k],
    })),
    activeOutlets: [106, 83, 62, 37][i],
    shopGoal: [120, 90, 80, 60][i],
    activeItems: [13, 11, 8, 6][i],
    itemGoal: [16, 12, 12, 10][i],
    market: ["餐饮配送", "卤味熟食", "连锁餐饮", "团餐供应"][i],
    area: ["中心城区", "沿海片区", "城东片区", "城郊片区"][i],
  };
}

function terminalPlan(r, owner) {
  const i = (r.id % 8) - 4;
  const factory = r.ch === 2, lead = r.sponsor, techOwner = r.engineer;
  const focus = [
    "恢复熟食产线用量",
    "提高馅料供货份额",
    "推进门店试菜",
    "稳定首单后复购",
  ][i];
  const work = [
    "核实用量下降，确认复产日期",
    "确认下一批用量和交期",
    "协调门店试菜",
    "确认复购日期和数量",
  ][i];
  const direction = [
    "扩大熟食产能，试销小包装卤味",
    "向即烹馅料和肉丸延伸",
    "从单店试菜扩大到区域门店",
    "扩充团餐菜单，推进中央厨房标准化",
  ][i];
  const proposal = [
    "开发便携卤味的复热保香方案",
    "对比冻融前后的馅料汁水与弹性",
    "设计冬季锅底的分店盲测",
    "验证团餐长时保温后的风味稳定性",
  ][i];
  const contacts = [
    ["负责人", "采购决策", lead, "待引荐"],
    ["采购", "订单与交期", owner, "已对接"],
    [factory ? "研发主管" : "行政总厨", "产品验证", techOwner, "已对接"],
    [factory ? "生产主管" : "区域督导", "使用反馈", owner, "需复访"],
    ["品控", "验收口径", "品控主管", "需复访"],
  ].map(([role, topic, liaison, status]) => ({ role, topic, liaison, status }));
  const milestones = [
    [work, i === 2 ? "研发协调人" : owner, ["12-15", "12-17", "12-18", "12-22"][i], i === 2 ? "等待协同" : "待执行"],
    ["安排联合技术交流", techOwner, "12-23", "待确认"],
    ["评估扩供空间", owner, "12-24", "待执行"],
    ["高层互访，确认明年重点", lead, "12-28", "待确认"],
    ["复盘季度目标", "大区经理", "12-29", "待执行"],
  ].map(([action, owner, due, status]) => ({ action, owner, due, status }));
  return {
    focus, direction, proposal, contacts, milestones,
    categoryPurchasesWan: [72, 44, null, 38][i],
    hypothesis: ["预制卤味", "速冻面点", "外卖套餐", "企业食堂"][i],
    risk: [
      "复产时间是否推迟",
      "是否增加第二供应商",
      "菜单改版是否减少门店使用",
      "总部采购是否调整供应商准入条件",
    ][i],
  };
}

function dealFields(x, r) {
  const sources = [
    "客户提出",
    "业务员提案",
    "应用工程师提案",
    "公司推广",
    "经销商引荐",
    "展会线索",
  ];
  const ids = [509, 511, 513, 515, 660, 661, 662, 663];
  const i = ids.indexOf(x.id);
  const mode = i < 0 ? x.id % 6 : [0, 1, 2, 5, 2, 1, 3, 4][i],
    proactive = [1, 2, 3].includes(mode);
  const proposer = [
    "客户采购",
    x.owner,
    r ? r.engineer : "应用工程师",
    "产品团队",
    "合作经销商",
    "展会来访客户",
  ][mode];
  const failure =
    {
      511: "上次报价超出预算，客户要求核对单吨使用成本",
      513: "首次试菜的批次稳定性未达标，已调整工艺",
      660: "首轮试样的卤香偏弱，已按客户反馈复样",
    }[x.id] || "";
  return {
    growth: growthFor(x),
    source: sources[mode],
    proposer,
    proactive,
    adopted: proactive && x.stage >= 1,
    failure,
    amount: x.amount ?? x.impact / 2,
  };
}

function inboxTasks(r, account, meta) {
  if (r.done) return [];
  const owner = meta.staff[r.p];
  const tasks = [];
  function add(bucket, title, assignee, flow, next, id = r.id, due = r.due) {
    tasks.push({ id, due, bucket, title, assignee, flow, next });
  }
  if (r.type === 0 && r.stock == null)
    add(0, "定期拜访", owner, "拜访记录", "核实库存与在途量");
  else if (r.type % 2 === 0 && actionable(r))
    add(2, block(r), "未派单", "拜访记录", advice(r));
  else if (r.type === 1 && r.stage === 3)
    add(0, "首批铺货确认", owner, "飞书任务", "确认实际铺货网点和数量");
  else if (r.type === 3 && r.stage === 3)
    add(1, "报价复核", "项目负责人", "报价申请", "复核后回复客户");
  else if (r.type === 3 && r.stage === 4)
    add(1, "等待试产或试菜结果", "研发协调人", "试样反馈", "验证后确认首单安排");
  else if (r.type % 2 && r.stage < 6)
    add(0, block(r), owner, r.type === 3 ? r.followUpFlow : "拜访记录", advice(r));

  if (account?.client !== r.client) return tasks;
  if (r.type === 0 && account.id % 8 === 1)
    add(0, "退回补充", owner, "促销活动费用申请",
      "财务退回，需补充门店清单及费用明细", "P" + r.id);
  if (r.type === 2 && account.priorYearWan >= meta.policy.keyAccountWan) {
    const m = account.terminalPlan.milestones[0];
    add(m.status === "等待协同" ? 1 : 0, "经营计划节点", m.owner,
      "飞书任务", m.action, "K" + r.id, "2026-" + m.due);
  }
  return tasks;
}

const addDays = (date, n) =>
  new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);

function sampleFields(r, day) {
  const first = r.won ? addDays(r.date, r.days) : null;
  const follow = first && r.id % 7 < 5 ? addDays(first, 18 + (r.id % 29)) : null;
  const repeat = follow && follow <= day ? follow : null;
  const lot = [24, 12, 9, 5, 3][r.product] || 3;
  const categories = r.ch === 1
    ? ["待下游试销", "待回收网点反馈", "标准品适配复核"]
    : ["待客户试样", "待改样复测", "待试产或试店"];
  return {
    sampleNumber: r.id + 1001,
    focusCategory: categories[r.id % 3],
    firstOrderDate: first,
    repeatOrderDate: repeat,
    firstShipment: first ? lot : 0,
    repeatShipment: repeat ? lot * 2 : 0,
  };
}

// The original chart rounds at the selected scope, not at account level.
// Store amounts for each selectable set of sales IDs to preserve that rounding.
function trends(sales, meta) {
  const scopes = new Map();
  const groups = (key) => [...Map.groupBy(sales, (r) => r[key]).values()];
  for (const rows of [sales, ...groups("area"), ...groups("p")]) {
    const channels = Map.groupBy(rows, (r) => r.ch);
    const terminals = rows.filter((r) => r.ch !== 1);
    for (const subset of [rows, terminals, ...channels.values()]) {
      if (!subset.length) continue;
      const salesIds = subset.map((r) => r.id).sort((a, b) => a - b);
      const key = salesIds.join(",");
      if (scopes.has(key)) continue;
      const periods = [0, 1].map((q) => {
        const weights = q ? [7, 9, 5, 8, 6, 10, 11, 6, 8, 7, 8, 2] : meta.demo.flow;
        const previous = q
          ? [5, 7, 10, 6, 7, 11, 10, 7, 6, 10, 8, 2]
          : [5, 6, 4, 7, 3, 8, 5, 5, 10, 7, 2, 9, 9, 4, 8];
        const { elapsed } = meta.periods[q];
        const now = sum(subset, (r) => r.now[q]);
        const old = sum(subset, (r) => r.old[q]);
        // The quarterly series ends with yesterday and today after weekly points.
        const offset = (i) => {
          if (i === weights.length - 1) return elapsed;
          if (!q) return i + 1;
          return i === weights.length - 2 ? elapsed - 1 : 7 * (i + 1);
        };
        return weights.map((_, i) => ({
          offset: offset(i),
          now: part(now, i, weights),
          old: part(old, i, previous),
        }));
      });
      scopes.set(key, { salesIds, periods });
    }
  }
  return [...scopes.values()];
}

export function derive(data, meta) {
  const result = structuredClone(data);
  const { sales, portfolio, samples } = result;
  const accounts = new Map(sales.map((r) => [r.id, r]));
  const related = Map.groupBy(portfolio, (r) => r.baseId);
  for (const r of sales) {
    const rows = related.get(r.id) || [];
    r.engineer = meta.engineers[r.id % meta.engineers.length];
    r.sponsor = r.ch !== 1 || r.id % 4 === 0 ? ["周总", "陈总"][r.area] : null;
    r.targets = [1, 3].map((n) =>
      part(n * meta.monthlyTargets[r.p], r.id % 8, meta.demo.shares),
    );
    r.annualTarget = r.targets[1] * 4;
    r.mainFamily = mainFamily(r);
    r.newFamily = range(8).map((j) => isNewFamily(r, j));
    r.firstPurchase = range(8).map((j) => firstFamily(r, j));
    r.referringTeam = range(8).map((j) =>
      r.firstPurchase[j] && (r.id + j) % 3 !== 1
        ? r.ch === 1 ? "工业团队" : "流通团队"
        : null,
    );
    if (r.ch === 1) {
      const stock = rows.find((x) => x.type === 0);
      r.downstream = downstream(r, meta);
      r.dealerPlan = dealerPlan(r, stock, meta.products);
      if (stock) stock.dealerBet = dealerBet(r.id % 4);
    } else {
      r.terminalPlan = terminalPlan(r, meta.staff[r.p]);
    }
  }
  for (const x of portfolio) {
    const account = accounts.get(x.baseId);
    const city = meta.demo.cities.find((c) => x.client.startsWith(c));
    x.shortName = x.client.slice(city?.length || 0).slice(0, 2) || x.client.slice(0, 2);
    if (x.type === 1) x.coverageArea = x.created ? x.app : meta.demo.cities[x.p];
    if (x.type === 3) {
      Object.assign(x, dealFields(x, account));
      x.followUpFlow = [
        "拜访记录", "寄样申请", "试样反馈", "报价申请", "试产反馈", "首单跟进", "拜访记录",
      ][x.stage];
    }
    x.tasks = inboxTasks(x, account, meta);
  }
  for (const r of sales)
    r.familyPeriods = [0, 1].map((q) =>
      familyPeriod(r, q, related.get(r.id) || [], meta),
    );
  for (const r of samples) Object.assign(r, sampleFields(r, meta.asOf));
  result.trends = trends(sales, meta);
  return result;
}
