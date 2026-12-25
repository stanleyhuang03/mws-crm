// A key account only opens an annual plan when the source provided one.
const tierLabels = ["大客户", "重点培育", "常规服务"];
// 大客户 is defined on last calendar year's net amount. When history does not
// cover that year the tier is unknown (暂无), not "nobody qualifies".
const tiersKnown = () => hasPriorCalendarYear();
const qualified = (r) =>
  tiersKnown() && Number.isFinite(r?.priorYearWan) && r.priorYearWan >= access.meta.policy.keyAccountWan;
const lastYearNet = (r, prefix = "") =>
  !tiersKnown() ? "无基期" : r.isNew ? "本年新增" : Number.isFinite(r.priorYearWan) ? prefix + fmtWan(r.priorYearWan) : "暂无";
const byTier = (a, b) => tiersKnown()
  ? tierOf(a) - tierOf(b) || b.priorYearWan - a.priorYearWan
  : b.now[0] - a.now[0];
function hasAccountPlan(r) {
  return qualified(r) && Number.isFinite(r.targets?.[1]) && Number.isFinite(r.annualTarget)
    && !!(r.ch===1?r.dealerPlan:r.terminalPlan);
}
function accountNavigation(r) {
  const origin = S.accountOrigin;
  const leave = () => {
    if (origin) Object.assign(S, freshPage(), origin, { page: "home" });
    else S.plan = null;
    draw(true);
  };
  return '<div class="wrap">' + flowLinks(["寄样申请", "报价申请"], { customer: r.id }) + catalogButton(r) +
    cmd(leave, origin ? "返回工作重点" : "返回客户列表", "act") + "</div>";
}
// Surface a real assignment or an existing system signal. Never create a
// maintenance task merely because an optional field was not collected.
function accountNext(r, fallback="") {
  const task=inboxItems().find(item=>item.account?.id===r.id && item.bucket===0);
  const signal=(access.signals??[]).filter(item=>item.salesId===r.id)
    .sort((a,b)=>b.severity-a.severity)[0];
  if (task) {
    const show=()=>{Object.assign(S,freshPage(),{page:'inbox',ticket:task.id});draw(true)};
    return panel('下一步','<h3>'+esc(task.next)+'</h3><p class="mut">'+esc([task.title,task.flow,task.due].join(' · '))+'</p>',cmd(show,'查看待办','link'));
  }
  if (signal) return panel('下一步','<h3>'+esc(signalAction(signal,(related.get(r.id)||[]).find(x=>x.type===0)))+'</h3><p>'+esc(signal.reason)+'</p><small>'+esc(signal.source)+'</small>',
    signal.flow?openFlow(signal.flow,{customer:r.id}):'');
  return fallback;
}
function betsFor(r) {
  if (r.ch === 1) {
    const x = (related.get(r.id) || []).find((t) => t.type === 0);
    const bet = x?.dealerBet;
    return bet?.name && bet.proof && bet.next && bet.due
      ? [{ ...bet, r, x }] : [];
  }
  return (related.get(r.id) || [])
    .filter((t) => t.type === 3 && !t.done && t.stage >= 1 && t.stage < 5)
    .map((x) => {
      const gain = x.incrementWan,
        days = x.supportDays;
      return {
        r,
        x,
        name: (x.app||"暂无")+" · "+productName(x.product),
        gain,
        days,
        proof: phase(x),
        next: advice(x),
        due: x.due?.slice(5).replace("-", "/")??"暂无",
      };
    });
}
function betEfficiency(b) {
  return Number.isFinite(b.gain) && b.days > 0 ? b.gain / b.days : 0;
}
function tierOf(r) {
  return qualified(r) ? 0 : betsFor(r).length ? 1 : 2;
}
function tierBadge(r) {
  if (!tiersKnown()) return '<span class="tier">分级暂无</span>';
  const i = tierOf(r);
  return '<span class="tier t' + i + '">' + tierLabels[i] + "</span>";
}
function roll(name, body, opened = false) {
  return (
    '<details class="fold"' +
    (opened ? " open" : "") +
    "><summary>" +
    name +
    '</summary><div class="stackPanels">' +
    body +
    "</div></details>"
  );
}
function tierRules() {
  return roll(
    "分级依据",
    amountLabel("<p>上年净采购额满 ", "<p>上年净出库额满 ") + access.meta.policy.keyAccountWan + " 万元列为大客户，制定年度计划。其余客户有已验证项目时列为重点培育，否则按常规服务跟进。</p><p>分级以公司审批为准。</p>" +
      (tiersKnown() ? "" : "<p>" + historyNote() + "，暂不分级，列表按" + amountLabel("本月订单", "本月净出库额") + "排序。</p>"),
    !tiersKnown(),
  );
}
// By tier, then last year's amount; this month's amount while tiers are unknown (byTier).
const rankedCustomers = () => scope().slice().sort(byTier);
function customerList() {
  const rs = rankedCustomers();
  if (!tiersKnown()) S.grade = 0;
  const tabs =
    '<div class="seg tierTabs">' +
    ["全部", ...(tiersKnown() ? tierLabels : [])]
      .map((l, k) =>
        cmd(
          () => {
            S.grade = k;
            S.search = "";
            draw();
          },
          l + " " + rs.filter((r) => !k || tierOf(r) === k - 1).length,
          S.grade === k ? "sel" : "",
        ),
      )
      .join("") +
    "</div>";
  const input =
    '<input class="customerFind" type="search" name="lookup" placeholder="搜索客户" aria-label="搜索客户" value="' +
    esc(S.search) +
    '">';
  return planShell(
    S.track === 1 ? "我的经销商" : "我的终端客户",
    rs.length + " 户",
    '<div class="spread wrap clientTools">' +
      tabs +
      input +
      '</div><div class="clientSheet" id="workRows">' +
      customersTable(rs) +
      "</div>" +
      tierRules(),
  );
}
function customersTable(rs) {
  const list = rs.filter(
    (r) =>
      (!S.grade || tierOf(r) === S.grade - 1) &&
      r.client.includes(S.search.trim()),
  );
  return gridTable(
    ["客户", "服务分级", amountLabel("上年净采购", "上年净出库额"), amountLabel("本月订单", "本月净出库额"), "当前重点", "查看"],
    list.map((r) => {
      const x = (related.get(r.id) || []).find((x) => x.p === r.p && x.type % 2 === 0),
        bets = betsFor(r);
      if (feature("betRanking"))
        bets.sort((a, b) => betEfficiency(b) - betEfficiency(a));
      const b = bets[0];
      const open = () => {
        S.plan = r.id;
        draw(true);
      };
      return [
        cmd(open, esc(r.client), "link"),
        tierBadge(r),
        lastYearNet(r),
        money(r.now[0]) + " 万",
        x && actionable(x) ? block(x) : b ? esc(b.name) : "常规跟进",
        cmd(
          open,
          hasAccountPlan(r) ? "年度计划" : b ? "项目跟进" : "客户详情",
          "link",
        ),
      ];
    }),
  );
}
// Catalog queries and UI live in their own module. Keep the original
// screen state while inspecting an application and release stale requests.
let unmountCatalog = null;
function catalogButton(r) {
  if (!r || r.rd || !present("catalog")) return "";
  return cmd(
    () => {
      S.catalogId = r.id;
      draw(true);
    },
    icon("grid") + "成品 × 我方产品",
    "matrixOpen",
  );
}
function catalogScreen() {
  return '<section class="matches" id="productMatches"><p>正在打开应用矩阵…</p></section>';
}
async function showCatalog() {
  const node = root.querySelector("#productMatches");
  if (!node) return;
  const customer = S.catalogId;
  try {
    if (!document.getElementById("matchStyle")) {
      const style = document.createElement("link");
      style.id = "matchStyle";
      style.rel = "stylesheet";
      style.href = "/crm/matches.css";
      style.onerror = () => style.remove();
      document.head.append(style);
    }
    const { mount } = await import("/crm/matches.js");
    if (!node.isConnected || S.catalogId !== customer) return;
    unmountCatalog = mount(node, {
      customer,
      preview: access.preview,
      downstreamNames: feature("downstreamNames"),
      redirectUnauthorized,
      close: () => {
        S.catalogId = null;
        draw(true);
      },
    });
  } catch {
    if (node.isConnected)
      node.innerHTML =
        "矩阵模块暂时不可用。" +
        cmd(() => draw(), "重试", "link") +
        cmd(
          () => {
            S.catalogId = null;
            draw(true);
          },
          "返回上一页",
          "link",
        );
  }
}
function customerPage() {
  const r = scope().find((x) => x.id === S.plan);
  if (!r) return customerList();
  if (hasAccountPlan(r)) return r.ch === 1 ? dealerPlans() : keyPlans();
  const x = (related.get(r.id) || []).find((t) => t.p === r.p && t.type % 2 === 0),
    projects =
      r.ch === 1 ? [] : opportunities(r);
  const base = x
    ? panel(
        "供货情况",
        gridTable(
          ["重点产品", "当前状态", "说明", "下一步"],
          [
            [
              esc(prods[x.product]),
              block(x),
              esc(reason(x)),
              cmd(() => detail(x), advice(x), "link"),
            ],
          ],
        ),
        openFlow("拜访记录", { customer: r.id }),
      )
    : "";
  const jobs = projects.length
    ? panel(
        "关联项目",
        gridTable(
          ["应用", "产品", "阶段", "下一步"],
          projects.map((t) => [
            dealLink(t, t.app),
            esc(prods[t.product]),
            phase(t),
            t.next,
          ]),
        ),
      )
    : "";
  const grow =
    r.ch === 1 && betsFor(r).length
      ? panel(
          "重点跟进",
          betsFor(r)
            .map(
              (b) =>
                "<b>" +
                esc(b.name) +
                "</b> · " +
                esc(b.proof) +
                "<p>" +
                esc(b.next) +
                " · " +
                esc(b.due) +
                "</p>",
            )
            .join(""),
          openFlow("拜访记录", { customer: r.id }),
        )
      : "";
  if (r.orderBook) return orderBookPage(r, grow + jobs + base);
  return planShell(
    esc(r.client),
    tierBadge(r) + "　" + chs[r.ch] + " · " + esc(owners[r.p]),
    accountNext(r) + facts([
      [amountLabel("本月订单", "本月净出库额"), fmtWan(r.now[0] / 10), baselineAt(0, "去年同期 " + fmtWan(r.old?.[0] / 10))],
      [
        amountLabel("订单同比", "净出库额同比"),
        baselineAt(0, changeRate(r.now[0], r.old?.[0])),
        lastYearNet(r, amountLabel("上年净采购 ", "上年净出库额 ")),
      ],
    ]) +
      grow +
      jobs +
      base,
    accountNavigation(r),
  );
}
