// Quarterly plan and linked source records are a read-only simulation.
// Read-only simulation. No customer records, plans or assignments are persisted.
const familyNames = [
  "鲜香",
  "鸡类",
  "肉香",
  "高弹肉弹",
  "卤类",
  "食味研",
  "甜味香精",
  "其他",
];
const growthTypes = [
  "新客户开发",
  "交叉销售",
  "扩大份额",
  "新用途",
  "流失恢复",
];
const sponsor = (r) => ["周总", "陈总"][r.area],
  engineer = (r) => rdnames[r.id % rdnames.length];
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
function mixOf(r, old = false, q = S.q) {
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
function isCross(r, j) {
  return firstFamily(r, j) && mixOf(r)[j] > 0;
}
function downstream(r) {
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
function opportunityFor(r, j) {
  const d = r.ch === 1,
    now = mixOf(r)[j],
    prior = mixOf(r, true)[j],
    owner = owners[r.p],
    i = r.id % 8;
  const app = d
    ? downstream(r)[1].app
    : portfolio.find((x) => x.type === 2 && x.baseId === r.id)?.app ||
      "应用待确认";
  const at = (state, kind, evidence, action, use = app, who = owner) => ({
    state,
    kind,
    evidence,
    action,
    app: use,
    owner: who,
  });
  const deals = (related.get(r.id) || []).filter(
    (x) => x.type === 3 && mainFamily(x) === j,
  );
  const deal = deals.find((x) => x.stage > 0 && x.stage < 5);
  if (now) {
    if (isCross(r, j))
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
        downstream(r)[1].action,
      );
    if (deal)
      return at(
        "已采购",
        growthFor(deal),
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
      growthFor(deal),
      "关联项目 · " + prods[deal.product] + " · " + phase(deal),
      advice(deal),
      deal.app,
      engineer(r),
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
      engineer(r),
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
function potential(r) {
  return range(8)
    .map((j) => ({ j, ...opportunityFor(r, j) }))
    .filter(
      (o) =>
        ["已确认需求", "试样中"].includes(o.state) ||
        (o.state === "已采购" && ["新用途", "扩大份额"].includes(o.kind)),
    );
}
function goMatrix(id = null, index = null, filter = 0) {
  Object.assign(S, {
    page: "analysis",
    dimension: 0,
    plan: null,
    slice: null,
    deal: null,
    xPage: 0,
    xFilter: filter,
    xCell: id === null ? null : id + ":" + index,
  });
  draw(true);
}
function accountCross(r) {
  const rows = potential(r);
  return panel(
    "交叉销售与应用拓展",
    gridTable(
      ["产品族", "增长方向", "判断依据", "下一步", "对接人"],
      rows.map((o) => [
        cmd(() => goMatrix(r.id, o.j), familyNames[o.j], "link"),
        o.kind,
        o.evidence,
        o.action,
        o.owner,
      ]),
    ) +
      '<p class="mut">' + month + ' 月至今 · 已购 ' +
      mixOf(r).filter(Boolean).length +
      " 个产品族。未核实的用途不计入商机。</p>",
    cmd(() => goMatrix(r.id, mainFamily(r)), "查看采购矩阵", "link"),
  );
}
function channelAnalytics() {
  const d = S.track === 1,
    area = d ? "覆盖区域" : "应用场景";
  const tabs =
    '<div class="seg">' +
    ["交叉销售", area]
      .map((v, i) =>
        cmd(
          () => {
            S.dimension = i;
            S.slice = null;
            draw();
          },
          v,
          S.dimension === i ? "sel" : "",
        ),
      )
      .join("") +
    "</div>";
  const rs = scope();
  if (!S.dimension)
    return planShell(
      d ? "经销商存量分析" : "终端客户存量分析",
      monthRange + " · 订单构成与应用机会",
      crossGrid(rs) +
        panel(
          "产品族渗透",
          gridTable(
            [
              "产品族",
              "采购户数",
              "本月订单额",
              "订单同比",
              "首次跨购户数",
              "首次跨购金额",
            ],
            familyNames.map((f, j) => {
              const a = rs.filter((r) => mixOf(r)[j]),
                first = a.filter((r) => isCross(r, j)),
                value = sum(a, (r) => mixOf(r)[j]);
              return [
                f,
                a.length + " 户",
                fmtWan(value / 10),
                delta(
                  value,
                  sum(rs, (r) => mixOf(r, true)[j]),
                ),
                first.length + " 户",
                fmtWan(sum(first, (r) => mixOf(r)[j]) / 10),
              ];
            }),
          ) + '<p class="mut">首次跨购指首次购入新产品族，已计入本月订单。</p>',
        ),
      tabs,
    );
  const plans = d ? dealerScopePlans() : [],
    items = rs.map((r) => ({
      r,
      x: mine().find((x) => x.type === (d ? 0 : 2) && x.baseId === r.id),
      p: plans.find((x) => x.r.id === r.id),
    })),
    key = (o) => (d ? o.p?.area : o.x?.app) || "待确认",
    keys = [...new Set(items.map(key))],
    rows = items.filter((o) => !S.slice || key(o) === S.slice);
  return planShell(
    d ? "经销商存量分析" : "终端客户存量分析",
    monthRange + " · 已供货客户",
    panel(
      "订单结构",
      gridTable(
        [area, "订单额", "同比", "占比"],
        keys.map((k) => {
          const a = items.filter((o) => key(o) === k).map((o) => o.r);
          return [
            cmd(
              () => {
                S.slice = S.slice === k ? null : k;
                draw();
              },
              esc(k),
              "link",
            ),
            fmtWan(total(a) / 10),
            delta(total(a), prev(a)),
            pct(total(a), total(rs)) + meter(total(a) / (total(rs) || 1)),
          ];
        }),
      ),
    ) +
      panel(
        S.slice || "客户明细",
        gridTable(
          ["客户", "重点产品", area, "订单额", "经营状态", "下一步"],
          rows.map(({ r, x, p }) => [
            cmd(() => openPage("plans", S.track, r.id), esc(r.client), "link"),
            prods[r.product],
            esc(d ? p?.area : x?.app),
            fmtWan(r.now[0] / 10),
            x ? block(x) : "未采集",
            x ? cmd(() => detail(x), esc(advice(x)), "link") : "未采集",
          ]),
        ),
        cmd(
          () => {
            S.slice = null;
            draw();
          },
          "全部客户",
          "link",
        ),
      ),
    tabs,
  );
}
