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
const mixOf = (r, old = false) =>
  old && !hasPriorYear() ? [] : r.familyPeriods[S.q][old ? "old" : "now"];
const opportunityFor = (r, j) => r.familyPeriods[S.q].opportunities[j];
const isCross = (r, j) => r.firstPurchase[j] && mixOf(r)[j] > 0;
function hasFamilyData(r) {
  const period = r.familyPeriods?.[S.q];
  return familyNames.every((_, j) =>
    Number.isFinite(period?.now?.[j]) && (!hasPriorYear() || Number.isFinite(period?.old?.[j])) &&
    typeof r.firstPurchase?.[j] === "boolean" && period.opportunities?.[j],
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
  if (!hasFamilyData(r) || r.mainFamily == null) return "";
  const rows = potential(r);
  return panel(
    "交叉销售与应用拓展",
    gridTable(
      ["产品族", "增长方向", "判断依据", "下一步", "对接人"],
      rows.map((o) => [
        cmd(() => goMatrix(r.id, o.j), familyNames[o.j], "link"),
        esc(o.kind),
        esc(o.evidence),
        esc(o.action),
        esc(o.owner),
      ]),
    ) +
      '<p class="mut">' + month + ' 月至今 · 已购 ' +
      mixOf(r).filter(Boolean).length +
      " 个产品族。未核实的用途不计入商机。</p>",
    cmd(() => goMatrix(r.id, r.mainFamily), "查看采购矩阵", "link"),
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
  if (!S.dimension && !rs.every(hasFamilyData))
    return planShell(d ? "经销商存量分析" : "终端客户存量分析", monthRange, panel("产品族渗透", "暂无"), tabs);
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
                  hasPriorYear() ? sum(rs, (r) => mixOf(r, true)[j]) : null,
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
