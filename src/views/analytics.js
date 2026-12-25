const growthTypes = [
  "新客户开发",
  "交叉销售",
  "扩大份额",
  "新用途",
  "流失恢复",
];
// Family rows are compared only when their prior-year amounts are on the same
// basis as the customer totals (meta.dataQuality.familyPrior, set by the server).
const familyPrior = () => hasPriorYear() && access.meta.dataQuality?.familyPrior !== false,
  familyBase = (text) => familyPrior() ? text : hasPriorYear() ? "暂无" : "无基期";
const mixOf = (r, old = false) =>
  old && !familyPrior() ? [] : r.familyPeriods[S.q][old ? "old" : "now"];
const opportunityFor = (r, j) => r.familyPeriods[S.q].opportunities[j];
const isCross = (r, j) => r.firstPurchase[j] && mixOf(r)[j] > 0;
function hasFamilyData(r) {
  const period = r.familyPeriods?.[S.q];
  return familyNames.length > 0 && period?.now?.length === familyNames.length && familyNames.every((_, j) =>
    Number.isFinite(period?.now?.[j]) && (!familyPrior() || Number.isFinite(period?.old?.[j])) &&
    typeof r.firstPurchase?.[j] === "boolean" && period.opportunities?.[j],
  );
}
function potential(r) {
  return range(familyNames.length)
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
    xPage: id===null?0:Math.max(0, Math.floor(scope().filter(hasFamilyData).findIndex(r=>r.id===id)/8)),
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
        cmd(() => goMatrix(r.id, o.j), esc(familyNames[o.j]), "link"),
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
  // Each view needs its own source; with only one of them there is nothing to switch.
  const views = [present("families"), present(d ? "dealerPlans" : "terminalUsage")];
  if (!views[S.dimension]) S.dimension = views.indexOf(true);
  const tabs = !views.every(Boolean) ? "" :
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
  const visible = scope();
  const rs = S.dimension?visible:visible.filter(hasFamilyData);
  if (!S.dimension && !rs.length)
    return planShell(d ? "经销商存量分析" : "终端客户存量分析", monthRange, panel("产品族渗透", "暂无"), tabs);
  if (!S.dimension)
    return planShell(
      d ? "经销商存量分析" : "终端客户存量分析",
      monthRange + amountLabel(" · 订单构成与应用机会", " · 净出库额构成与应用机会"),
      (visible.length===rs.length?"":`<p class="mut">${visible.length-rs.length} 户缺少产品族明细，未纳入统计</p>`)+crossGrid(rs) +
        panel(
          "产品族渗透",
          gridTable(
            [
              "产品族",
              "采购户数",
              amountLabel("本月订单额", "本月净出库额"),
              amountLabel("订单同比", "净出库额同比"),
              "首次跨购户数",
              "首次跨购金额",
            ],
            familyNames.map((f, j) => {
              const a = rs.filter((r) => mixOf(r)[j]),
                first = a.filter((r) => isCross(r, j)),
                value = sum(a, (r) => mixOf(r)[j]);
              return [
                esc(f),
                a.length + " 户",
                fmtWan(value / 10),
                familyBase(changeRate(
                  value,
                  familyPrior() ? sum(rs, (r) => mixOf(r, true)[j]) : null,
                )),
                first.length + " 户",
                fmtWan(sum(first, (r) => mixOf(r)[j]) / 10),
              ];
            }),
          ) + amountLabel("<p class=\"mut\">首次跨购指首次购入新产品族，已计入本月订单。</p>", "<p class=\"mut\">首次跨购指首次购入新产品族，相关净出库额已计入本月合计。</p>"),
        ),
      tabs,
    );
  const plans = new Map(d ? dealerScopePlans().map(x=>[x.r.id,x]) : []),
    items = rs.map((r) => ({
      r,
      x: (related.get(r.id)||[]).find((x) => x.type === (d ? 0 : 2) && x.p === r.p),
      p: plans.get(r.id),
    })),
    key = (o) => (d ? o.p?.area : o.x?.app) || "待确认",
    keys = [...new Set(items.map(key))],
    rows = items.filter((o) => !S.slice || key(o) === S.slice);
  return planShell(
    d ? "经销商存量分析" : "终端客户存量分析",
    monthRange + " · 已供货客户",
    panel(
      amountLabel("订单结构", "净出库额结构"),
      gridTable(
        [area, amountLabel("订单额", "净出库额"), "同比", "占比"],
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
        esc(S.slice || "客户明细"),
        gridTable(
          ["客户", "重点产品", area, amountLabel("订单额", "净出库额"), "经营状态", "下一步"],
          rows.map(({ r, x, p }) => [
            cmd(() => openPage("plans", S.track, r.id), esc(r.client), "link"),
            esc(prods[r.product]),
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
