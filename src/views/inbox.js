// The customer's own follow-up (sales.next / due): in the pilot base, the next
// step and date the rep entered in the latest visit record.
const visitFollowUp = (row) => row.p === S.person && !row.done && !!row.next && !!row.due;
function hasInboxData() {
  return portfolio.some((r) => r.p === S.person && Array.isArray(r.tasks)) || sales.some(visitFollowUp);
}
let taskIndexSnapshot, taskIndexPerson, indexedTasks;
function inboxItems() {
  if(taskIndexSnapshot===access && taskIndexPerson===S.person)return indexedTasks;
  const accounts=new Map(sales.map(row=>[row.id,row]));
  const items = [];
  for (const r of portfolio) {
    if (r.p !== S.person || r.done) continue;
    const linked = accounts.get(r.baseId);
    const account = linked?.client===r.client?linked:undefined;
    for (const task of r.tasks ?? []) {
      const { id, due, bucket, title, assignee, flow, next } = task;
      if (!feature("customerStrategy") && title === "经营计划节点") continue;
      if (id == null || !due || bucket == null || !title || !assignee || !flow || !next)
        continue;
      items.push({ ...task, r, account });
    }
  }
  // The customer's follow-up is a to-do as well. Where the source supplies
  // case tasks for a customer, those are the to-do list and it is not repeated.
  const covered = new Set(items.map((x) => x.r.baseId));
  for (const row of sales) {
    if (!visitFollowUp(row) || covered.has(row.id)) continue;
    items.push({
      id: "visit-" + row.id, visit: true, bucket: 0, title: row.reason || "客户跟进", flow: "拜访记录",
      due: row.due, next: row.next, assignee: row.owner, r: row, account: row,
    });
  }
  taskIndexSnapshot=access;taskIndexPerson=S.person;
  indexedTasks=items.sort((x, y) => x.due.localeCompare(y.due));
  return indexedTasks;
}
function inboxCount() {
  if (!hasInboxData()) return "暂无";
  return inboxItems().filter((x) => x.bucket === 0).length;
}
function inboxPage() {
  if (!hasInboxData()) return planShell("我的待办", "全部渠道", panel("待办事项", "暂无"));
  const all = inboxItems().filter(
      (x) =>
        !S.todayOnly ||
        (x.bucket === 0 &&
          x.due <= day &&
          (S.track === 1 ? x.r.ch === 1 : x.r.ch !== 1)),
    ),
    labels = ["待我处理", "等待他人", "需要关注"],
    b = S.bucket || 0,
    rows = all.filter((x) => x.bucket === b),
    item = rows.find((x) => x.id === S.ticket),
    show = (i) => {
      S.ticket = i;
      draw(true);
    },
    tabs = S.todayOnly
      ? cmd(
          () => {
            S.todayOnly = false;
            show(null);
          },
          "查看全部待办",
          "link",
        )
      : '<div class="seg">' +
        labels
          .map((l, i) =>
            cmd(
              () => {
                S.bucket = i;
                show(null);
              },
              l + " " + all.filter((x) => x.bucket === i).length,
              b === i ? "sel" : "",
            ),
          )
          .join("") +
        "</div>";
  if (item?.visit) {
    const { r, due, title, assignee, flow, next } = item;
    return planShell(
      esc(title),
      esc(r.client),
      panel(
        labels[b],
        facts([
          ["当前责任人", esc(assignee), "来自客户跟进记录"],
          ["下次跟进日期", esc(due), due < day ? "已逾期" : ""],
          ["关联渠道", chs[r.ch], ""],
        ]) +
          '<p class="ins">' +
          esc(next) +
          '</p><div class="overviewActions">' +
          openFlow(flow, { customer: r.id }) +
          cmd(() => openPage("plans", r.ch === 1 ? 1 : 2, r.id), "查看客户", "link") +
          "</div>",
      ),
      cmd(() => show(null), "返回待办", "act"),
    );
  }

  if (item) {
    const { r, id, due, account, title, assignee, flow, next } = item;
    return planShell(
      esc(title),
      esc(r.client) + " · " + prods[r.product],
      panel(
        labels[b],
        facts([
          ["当前责任人", esc(assignee), esc(flow)],
          ["当前节点", esc(title), "XS-" + esc(id)],
          ["关联渠道", chs[r.ch], b === 2 ? "未派单" : esc(due)],
        ]) +
          '<p class="ins">' +
          esc(next) +
          '</p><div class="overviewActions">' +
          openFlow(flow, { customer: r.baseId, task: id }) +
          (account
            ? cmd(
                () => openPage("plans", r.ch === 1 ? 1 : 2, account.id),
                qualified(account) ? "查看年度计划" : "查看客户",
                "link",
              )
            : "") +
          "</div>",
      ),
      cmd(() => show(null), "返回待办", "act"),
    );
  }
  return planShell(
    "我的待办",
    S.todayOnly ? frontLabel[S.track - 1] + " · 今天到期及已逾期" : "全部渠道",
    tabs +
      panel(
        labels[b],
        gridTable(
          ["事项", "客户", "当前责任人", "期限", "下一步"],
          rows.map(({ r, id, due, title, assignee, next, visit }) => [
            cmd(() => show(id), esc(title), "link"),
            visit ? esc(r.client) : esc(r.client) +
              " · " +
              esc(r.type === 3 ? r.app : prods[r.product]),
            esc(assignee),
            b === 2
              ? "未派单"
              : b === 1
                ? "预计 " + esc(due)
                : due < day
                  ? '<span class="neg">逾期 ' +
                    (Date.parse(day) - Date.parse(due)) / 86400000 +
                    " 天</span>"
                  : esc(due),
            esc(next),
          ]),
        ),
      ),
  );
}

function navTracks() {
  const my = S.role === 0,
    labels = my ? frontLabel : ["经营总览", "经销商", "终端客户"];
  return `<nav class="channelNav" aria-label="客户渠道">${labels
    .map((name, k) => {
      const i = my ? k + 1 : k;
      return cmd(
        () => chooseTrack(i),
        icon(["grid", "shop", "people"][i]) + name,
        S.track === i && S.page !== "inbox" && (my || S.page === "home")
          ? "current"
          : "",
        `aria-pressed="${S.track === i && S.page !== "inbox" && (my || S.page === "home")}"`,
      );
    })
    .join("")}</nav>`;
}
function changeRole(i) {
  if (!access.preview) i = access.role;
  Object.assign(S, freshPage(), {
    role: i,
    track: i === 0 ? 1 : 0,
    channel: i === 0 ? 1 : 0,
    queue: 0,
    kind: 0,
    mode: 0,
    form: false,
    search: "",
    confirm: false,
    region: access.region,
    person: access.person,
    q: 0,
  });
  back();
}
const mine = () =>
  portfolio.filter(
    (r) =>
      r.p === S.person &&
      (S.track === 1
        ? r.ch === 1
        : r.ch !== 1 && (!S.channel || r.ch === S.channel)),
  );
function urgency(r) {
  if (r.done) return "已处理";
  if (!actionable(r) && !r.note) return "常规跟进";
  if (r.due < day)
    return `逾期 ${Math.round((Date.parse(day) - Date.parse(r.due)) / 86400000)} 天`;
  if (r.due === day) return "今天";
  return (
    (r.due.startsWith(String(year)) ? r.due.slice(5).replace("-", "/") : r.due) +
    " 跟进"
  );
}
function frontline(rows) {
  const d = S.track === 1,
    orders = scope(),
    amount = total(orders),
    last = prev(orders);
  const linked = new Map(orders.map((x) => [x.id, x]));
  const base = rows.filter((x) => x.type % 2 === 0);
  // The two order cards count CUSTOMERS, so their lists hold one row per
  // customer: its supply case when it has one, otherwise the customer itself.
  const supply = new Map();
  for (const x of base)
    if (linked.has(x.baseId) && (!supply.has(x.baseId) || (x.p === linked.get(x.baseId).p && supply.get(x.baseId).p !== x.p)))
      supply.set(x.baseId, x);
  const withOrder = orders.map((sale) => supply.get(sale.id) ?? {
    id: "sale-" + sale.id, baseId: sale.id, saleOnly: true, client: sale.client, product: sale.product,
    ch: sale.ch, p: sale.p, due: sale.due, done: true,
  });
  const order = (x) => linked.get(x.baseId),
    diff = (x) => cur(order(x)) - pre(order(x));
  const risk = base.filter((x) =>
    d ? x.gap > 0 && stockClass(x) === 0 : x.usage < x.base * 0.8,
  );
  // Records that carry the inputs of that card; with none the count is unknown.
  const measured = base.filter((x) =>
    d ? Number.isFinite(x.gap) && stockClass(x) !== 2 : Number.isFinite(x.usage) && Number.isFinite(x.base),
  );
  const pool = rows.filter((x) => x.type % 2 && x.stage >= (d ? 3 : 1));
  const converted = pool.filter((x) => x.stage >= (d ? 6 : 5));
  const fresh = rows.filter((x) =>
    d
      ? x.type === 1 && x.stage === 6 && x.days < Number(day.slice(-2))
      : x.type === 3 &&
        x.production?.slice(0, 7) === day.slice(0, 7) &&
        x.production <= day,
  );
  const unit = d ? "家" : "项",
    label = d ? "经销" : S.channel ? chs[S.channel] : "终端";
  const cards = [
    [
      label + amountLabel("本月订单额", "本月净出库额"),
      orders.length ? money(amount) : "暂无",
      "万元",
      orders.length
        ? amountLabel("成交 ", "净出库额为正 ") + orders.filter((x) => cur(x) > 0).length + " 户"
        : amountLabel("暂无订单数据", "暂无出库数据"),
      withOrder
        .filter((x) => cur(order(x)) > 0)
        .sort((a, b) => cur(order(b)) - cur(order(a))),
    ],
    [
      amountLabel("订单额同比", "净出库额同比"),
      yearRate(amount, last, "暂无"),
      "",
      baseline(last ? "去年同期 " + money(last) + " 万" : amountLabel("去年同期无订单", "去年同期净出库额为零")),
      withOrder
        .filter((x) => cur(order(x)) || pre(order(x)))
        .sort((a, b) => diff(a) - diff(b)),
    ],
    [
      d ? "应补未补" : "用量下降",
      measured.length ? risk.length : "暂无",
      "户",
      measured.length
        ? d ? "补货超期且库存不足 10 天" : "近 28 天降幅超过 20%"
        : d ? "暂无库存记录" : "暂无用量记录",
      sortCases(risk),
    ],
    [
      d ? "经销商二次进货率" : "项目转首单率",
      pct(converted.length, pool.length),
      "",
      d
        ? `已复购 ${converted.length} / 首单 ${pool.length} 家`
        : `按项目阶段 · 首单 ${converted.length} / 寄样 ${pool.length} 项`,
      pool.slice().sort((a, b) => a.stage - b.stage),
    ],
    [
      d ? "本月新增有效经销商" : "本月新增量产项目",
      fresh.length,
      unit,
      d ? "以首次二购为准" : "按首次量产日期",
      fresh,
    ],
  ];
  return { cards, order };
}
function performance(rows) {
  return (
    '<section class="performance" aria-label="个人业绩">' +
    frontline(rows)
      .cards.map(([name, value, unit, note], i) => {
        if (kpiHidden(i, S.track === 1)) return "";
        const selected = S.queue === 8 + i;
        return cmd(
          () => {
            S.queue = selected ? 0 : 8 + i;
            S.search = "";
            draw();
          },
          `<span>${name}</span><strong>${value}<em>${value === "暂无" ? "" : unit}</em></strong><small>${note}</small>`,
          "kpi" +
            (selected ? " chosen" : "") +
            (i === 2 && value > 0 ? " attention" : ""),
          `aria-pressed="${selected}"`,
        );
      })
      .join("") +
    "</section>"
  );
}
function quickRows(all) {
  const report = frontline(all),
    metric = report.cards[S.queue - 8];
  const d = S.track === 1,
    arr = metric
      ? metric[4]
      : sortCases(all).filter(
          (r) =>
            [
              !r.done,
              r.type % 2 === 0 && !r.done,
              r.type % 2 === 1 && !r.done,
              !r.done && r.due <= day && (actionable(r) || r.note),
              r.done,
              !r.done && r.due < day && (actionable(r) || r.note),
              !r.done && r.due === day && (actionable(r) || r.note),
              !r.done && (!(actionable(r) || r.note) || r.due > day),
            ][S.queue],
        ),
    cut = S.search.trim().toLowerCase();
  const tasks = new Map(inboxItems().map((x) => [x.id, x]));
  const list = arr.filter((r) =>
    [r.client, r.app, prods[r.product], r.note || "", r.saleOnly ? "" : block(r), chs[r.ch]]
      .join(" ")
      .toLowerCase()
      .includes(cut),
  );
  return `<div class="deskTable">${
    S.queue >= 5
      ? cmd(
          () => {
            S.queue = 0;
            S.search = "";
            draw();
          },
          (metric
            ? metric[0] + " · " + metric[4].length + " 条 · " + metric[3]
            : ["已逾期", "今天到期", "后续跟进"][S.queue - 5]) + "　× 清除筛选",
          "clearFilter",
        )
      : ""
  }<div class="deskRow deskHead"><span>客户 / 产品</span><span>${metric && S.queue < 10 ? amountLabel("订单额 / 同比", "净出库额 / 同比") : d ? "库存或铺货进度" : "应用或项目阶段"}</span><span>下一步</span><span>跟进状态</span><span>操作</span></div>${
    list.length
      ? list
          .map((r) => {
            if (r.saleOnly) {
              // A customer with orders but no stock or usage record: still one row.
              const sale = report.order(r);
              return cmd(
                () => openPage("plans", sale.ch === 1 ? 1 : 2, sale.id),
                `<span class="customerName"><span class="monogram ${d ? "blueMark" : "jadeMark"}">${esc(r.client.slice(0, 2))}</span><span><strong>${esc(r.client)}</strong><small>${esc(prods[r.product])} · ${d ? "在售" : chs[r.ch]}</small></span></span><span class="signal"><strong style="color:var(--ink)">${money(cur(sale))} 万元 · ${yearRate(cur(sale), pre(sale))}</strong><small>${esc((d ? "暂无库存记录" : "暂无用量记录") + " · " + baseline("去年同期 " + money(pre(sale)) + " 万"))}</small></span><span class="nextStep">${esc(sale.next || "常规跟进")}</span><span class="when"><span class="mut">常规跟进</span></span><span class="openCase">查看客户</span>`,
                "deskRow rec existing",
              );
            }
            let urgent =
              !tasks.get(r.id)?.bucket &&
              !r.done &&
              (actionable(r) || r.note) &&
              r.due <= day;
            let title = block(r),
              subtitle = reason(r),
              stages = r.type % 2;
            let color =
              (r.type === 0 && stockClass(r) === 1) ||
              (r.type === 2 && actionable(r))
                ? "var(--red)"
                : r.type === 0 && stockClass(r) === 0
                  ? "var(--amber)"
                  : "var(--ink)";
            if (metric && S.queue < 10) {
              const sale = report.order(r);
              title =
                money(cur(sale)) +
                " 万元 · " +
                yearRate(cur(sale), pre(sale));
              subtitle = block(r) + " · " + baseline("去年同期 " + money(pre(sale)) + " 万");
              color = "var(--ink)";
            }
            if (S.queue === 12 && !d) subtitle = "首次量产 " + r.production;
            let indicator = stages
              ? `<span class="steps" aria-label="共七个阶段，当前第 ${r.stage + 1} 阶段">${range(
                  7,
                )
                  .map((i) => `<i class="${i <= r.stage ? "filled" : ""}"></i>`)
                  .join("")}</span>`
              : "";
            return cmd(
              () => detail(r),
              `<span class="customerName"><span class="monogram ${d ? "blueMark" : "jadeMark"}">${esc(r.shortName || r.client.slice(0, 2))}</span><span><strong>${esc(r.client)}</strong><small>${prods[r.product]} · ${d ? (stages ? (r.type === 3 ? "项目" : "新商") : "在售") : chs[r.ch]}</small></span></span><span class="signal"><strong style="color:${color}">${title}</strong>${indicator}<small>${esc(subtitle)}</small></span><span class="nextStep">${esc(tasks.get(r.id)?.next || r.note || advice(r))}</span><span class="when"><span class="${urgent ? (r.due < day ? "tag bad" : "tag today") : r.done ? "tag ok" : "mut"}">${tasks.get(r.id)?.bucket === 1 ? "等待他人" : tasks.get(r.id)?.bucket === 2 ? "需要关注" : urgency(r)}</span></span><span class="openCase">${"查看详情"}</span>`,
              "deskRow rec " + (stages ? "development" : "existing"),
            );
          })
          .join("")
      : '<div class="empty">没有符合条件的记录</div>'
  }</div>`;
}
