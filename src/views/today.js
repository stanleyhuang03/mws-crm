function betList(rs, manager = false, inbox = [], signals = []) {
  if (!feature("betRanking")) return "";
  // Compare project IDs, never customer names. A dealer's promotion approval
  // and the dealer's product trial can be separate jobs on the same account.
  const blocked = new Set(signals.filter(s => s.kind === "sampleStall").map(s => s.caseId));
  for (const item of inbox) {
    if (item.r.type === 3 && (item.bucket === 1 || (item.bucket === 0 && item.due <= day)))
      blocked.add(item.r.id);
  }
  const list = rs
    .flatMap(betsFor)
    .filter((b) => b.gain > 0 && b.days > 0 && !blocked.has(b.x.id))
    .sort((a, b) =>
      S.bySize
        ? b.gain - a.gain || a.days - b.days
        : betEfficiency(b) - betEfficiency(a) || b.gain - a.gain,
    );
  const rows = S.allBets ? list : list.slice(0, 3);
  const more =
    '<div class="wrap">' +
    (manager
      ? cmd(
          () => {
            S.bySize = !S.bySize;
            draw();
          },
          S.bySize ? "按投入效率排序" : "按增量金额排序",
          "link",
        )
      : "") +
    (list.length > 3
      ? cmd(
          () => {
            S.allBets = !S.allBets;
            draw();
          },
          S.allBets ? "收起" : "全部 " + list.length + " 项",
          "link",
        )
      : "") +
    "</div>";
  if (!list.length) return "";
  if (!manager) return opportunityList(rows, more);
  return panel(
    "优先配置资源",
    gridTable(
      ["客户与机会", "验证进度", "预计年增量", "所需支持", "下一步"],
      rows.map((b) => {
        const open = () => {
          S.focusItem = b;
          draw(true);
        };
        return [
          cmd(open, esc(b.r.client), "link") +
            "　" +
            tierBadge(b.r) +
            '<small class="lineHint">' +
            esc(b.name) +
            "</small>",
          esc(b.proof),
          fmtWan(b.gain),
          b.days +
            ' 人日<small class="lineHint">' +
            num(b.gain / b.days) +
            " 万 / 人日</small>",
          esc(b.next) +
            '<small class="lineHint">' +
            esc(owners[b.r.p]) +
            " · " +
            esc(b.due) +
            "</small>",
        ];
      }),
    ) +
      '<p class="mut">' +
      (S.bySize
        ? "按预计年新增订单额排序。"
        : "按预计年新增订单额 ÷ 所需支持人日排序。") +
      "估算值不计入业绩。</p>",
    more,
  );
}
function monthlyGoal() {
  const amount = sum(
      sales.filter((x) => x.p === S.person),
      (r) => r.now[0],
    ),
    plan = goal[S.person];
  if (!plan) return "";
  const progress = amount / plan,
    elapsed = periods[0].elapsed / periods[0].days;
  return `<section class="monthGoal">
 <div class="spread"><h2>个人月目标</h2><small>全部渠道</small></div>
 <div class="completion">${num(progress * 100)}<span>%</span></div>
 <div class="goalScale" aria-hidden="true"><i style="width:${Math.min(100, progress * 100)}%"></i><b style="left:${elapsed * 100}%"></b></div>
 <div class="goalLegend"><span>时间进度 ${pct(elapsed)}</span><span>100%</span></div>
 <div class="amounts"><div>${amountLabel("已完成", "本月净出库额")}<strong>${money(amount)} <span>万</span></strong></div><div>目标<strong>${money(plan)} <span>万</span></strong></div></div>
 </section>`;
}
function agenda(items) {
  if (!inboxSource()) return "";
  if (!hasInboxData()) return panel("今天要办", "暂无待办数据。");
  const open = (ticket = null) => {
    Object.assign(S, freshPage(), { page: "inbox", todayOnly: true, ticket });
    draw(true);
  };
  const actionsToday = items
    .slice(0, 3)
    .map(({ r, id, due: deadline, next, flow }) => {
      const due =
        deadline < day
          ? "逾期 " +
            Math.round((Date.parse(day) - Date.parse(deadline)) / 86400000) +
            " 天"
          : "今天";
      return cmd(
        () => open(id),
        `<span class="when ${deadline < day ? "behind" : ""}">${due}</span><span class="jobCopy"><strong>${esc(next)}</strong><small>${esc(r.client)}<em>/</em>${esc(flow)}</small></span>${icon("right")}`,
        "taskLine",
      );
    })
    .join("");
  return `<section class="agenda"><div class="spread listTitle"><h2>${cmd(() => open(), "今天要办 <span>" + items.length + "</span>", "titleLink")}</h2>${cmd(() => (items.length > 3 ? open() : openPage("inbox")), (items.length > 3 ? "查看全部 " + items.length + " 项" : "全部待办") + icon("right"), "quietLink")}</div>${actionsToday || '<p class="freeDay">今天暂无待办。</p>'}</section>`;
}
function openAccountFromHome(r) {
  const { track, channel, allBets, allSignals, riskOnly } = S;
  Object.assign(S, freshPage(), {
    page: "plans",
    plan: r.id,
    accountOrigin: { track, channel, allBets, allSignals, riskOnly },
  });
  draw(true);
}
function opportunityList(rows, more) {
  return `<section class="priority"><div class="spread listTitle"><h2>优先推进</h2>${more}</div>${rows
    .map((b) => {
      const account = () => openAccountFromHome(b.r);
      const next = () => {
        if (b.r.ch === 1) return account();
        S.deal = b.x.id;
        draw(true);
      };
      return `<article class="opportunity"><div>${cmd(account, esc(b.r.client), "clientJump")}<small>${esc(b.name)}</small></div>${cmd(next, "<span>" + esc(b.next) + "</span><small>" + esc(b.proof) + "</small>", "nextJump")}<time>${esc(b.due)}</time>${cmd(next, icon("right"), "goNext", 'aria-label="查看' + esc(b.r.client) + '的跟进依据"')}</article>`;
    })
    .join("")}</section>`;
}
function channelPulse(rs, risks) {
  const orders = total(rs),
    last = prev(rs);
  return `<section class="pulse">
 ${cmd(() => openPage("plans"), "<span>" + frontLabel[S.track - 1] + amountLabel(" · 本月订单</span>", " · 本月净出库额</span>") + icon("right") + "<strong>" + money(orders) + " <small>万</small></strong><small>同比 " + delta(orders, last) + "</small>", "orderLink")}
 ${!present(S.track === 1 ? "dealerStock" : "terminalUsage") ? "" : cmd(
   () => {
     S.riskOnly = !S.riskOnly;
     draw();
   },
   "<span>存量异常 <b>" +
     risks.length +
     "</b></span>" +
     (S.riskOnly ? "收起" : "展开"),
   "riskToggle",
   'aria-expanded="' + !!S.riskOnly + '"',
 )}
 ${S.riskOnly && present(S.track === 1 ? "dealerStock" : "terminalUsage") ? (risks.map((r) => cmd(() => detail(r), "<span>" + esc(r.client) + "</span><small>" + esc(block(r)) + "</small>", "riskLine")).join("") || "<small>暂无异常</small>") : ""}
 </section>`;
}
function contactToday(customers, signals) {
  if (!signals.length) return "";
  const due = new Map([...portfolio, ...samples].map((r) => [r.id, r.due]));
  const deadline = (s) =>
    s.due ?? due.get(s.caseId) ?? customers.get(s.salesId).due ?? "9999";
  signals.sort((a, b) => b.severity - a.severity || deadline(a).localeCompare(deadline(b)));
  const more = signalExpansion(signals.length);
  const cards = (S.allSignals ? signals : signals.slice(0, 3)).map((s) => {
    const r = customers.get(s.salesId);
    const button = s.flow
      ? openFlow(s.flow, { customer: r.id })
      : cmd(() => openAccountFromHome(r), "查看客户", "act mainbtn");
    const stock = s.kind === "replenish" ? portfolio.find((x) => x.type === 0 && x.baseId === s.salesId) : undefined;
    const action = signalAction(s, stock);
    const cue = action !== s.action ? "补货到期 · 库存积压"
      : {cliff:sourceWords("出库下滑"), replenish:"补货到期", sampleStall:"试样停滞", rdReply:"研发待回复"}[s.kind];
    return `<article class="contactCard"><h3>${esc(r.client)}</h3><details><summary>${esc(cue || "跟进提醒")} · 查看依据</summary><p>${esc(s.reason)}</p><small>${esc(s.source)}</small></details><div class="spread wrap"><span>${esc(action)}</span>${button}</div></article>`;
  });
  return `<section><div class="spread listTitle"><h2>今天先联系</h2>${more}</div>${cards.join("")}</section>`;
}
function frontPage() {
  const d = S.track === 1,
    rs = scope(),
    records = mine();
  const customers = new Map(rs.map(r=>[r.id,r]));
  const signals = (access.signals ?? []).filter(s=>customers.has(s.salesId));
  const inbox = inboxItems();
  const urgent = inbox.filter(
    (x) => x.bucket === 0 && x.due <= day && (d ? x.r.ch === 1 : x.r.ch !== 1),
  );
  const risks = records
    .filter((x) => !x.done && x.type % 2 === 0 && actionable(x))
    .sort((x, y) => y.impact - x.impact);
  const title = `<header class="todayHead"><div><small>${frontLabel[S.track - 1]} <span>/</span> ${shortDate}　${weekday}</small><h1>工作重点</h1></div>${cmd(
    () => {
      openPage("plans");
      root.querySelector(".customerFind")?.focus();
    },
    icon("search") + "查找客户",
    "findClient",
  )}</header>`;
  return (
    title +
    '<div class="daily"><div class="workList">' +
    contactToday(customers, signals) +
    agenda(urgent) +
    betList(rs, false, inbox, signals) +
    '</div><aside class="context">' +
    monthlyGoal() +
    channelPulse(rs, risks) +
    "</aside></div>" +
    roll(
      "我的数据",
      // The rep's own 指标口径: what each card below counts (reports.js metricNotes).
      cmd(
        () => {
          S.info = !S.info;
          draw(true);
        },
        S.info ? "收起口径" : "指标口径",
        "quietLink",
        'aria-expanded="' + Boolean(S.info) + '"',
      ) +
      performance(records) +
        seg("queue", ["待跟进", "存量", "新增", "今天到期及逾期", "已处理"]) +
        '<div id="workRows">' +
        quickRows(records) +
        "</div>",
      root.querySelector(".daily + .fold")?.open ?? false,
    )
  );
}
root.addEventListener("input", (e) => {
  if (e.target.name !== "lookup") return;
  S.search = e.target.value;
  const node = root.querySelector("#workRows");
  if (!node) return;
  if (S.searchStart != null) actions.length = S.searchStart;
  else S.searchStart = actions.length;
  node.innerHTML = customersTable(rankedCustomers());
});
