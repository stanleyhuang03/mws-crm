function inboxItems() {
  let m = new Map();
  for (let r of portfolio.filter((x) => x.p === S.person && !x.done)) {
    let a = sales.find((x) => x.id === r.baseId && x.client === r.client),
      put = (b, t, o, f, n) => m.set(r.id, { r, a, b, t, o, f, n });
    if (r.type % 2 === 0 && actionable(r))
      put(2, block(r), "未派单", "拜访记录", advice(r));
    if (r.type % 2 && r.stage < 6)
      put(
        0,
        block(r),
        owners[S.person],
        r.type === 3
          ? [
              "拜访记录",
              "寄样申请",
              "试样反馈",
              "报价申请",
              "试产反馈",
              "首单跟进",
            ][r.stage]
          : "拜访记录",
        advice(r),
      );
    if (r.type === 0 && r.stock == null)
      put(0, "定期拜访", owners[S.person], "拜访记录", "核实库存与在途量");
    if (r.type === 0 && a?.id % 8 === 1)
      m.set("promo" + r.id, {
        r: { ...r, id: "P" + r.id },
        a,
        b: 0,
        t: "退回补充",
        o: owners[S.person],
        f: "促销活动费用申请",
        n: "财务退回，需补充门店清单及费用明细",
      });
    if (r.type === 2 && a && qualified(a)) {
      const i = (a.id % 8) - 4;
      m.set("plan" + r.id, {
        r: { ...r, id: "K" + r.id, due: "2026-12-" + [15, 17, 18, 22][i] },
        a,
        b: i === 2 ? 1 : 0,
        t: "经营计划节点",
        o: i === 2 ? "研发协调人" : owners[S.person],
        f: "飞书任务",
        n: [
          "核实用量下降，确认复产日期",
          "确认下一批用量和交期",
          "协调门店试菜",
          "确认复购日期和数量",
        ][i],
      });
    }
    if (r.type === 1 && r.stage === 3)
      put(
        0,
        "首批铺货确认",
        owners[S.person],
        "飞书任务",
        "确认实际铺货网点和数量",
      );
    if (r.type === 3 && r.stage === 3)
      put(1, "报价复核", "项目负责人", "报价申请", "复核后回复客户");
    if (r.type === 3 && r.stage === 4)
      put(
        1,
        "等待试产或试菜结果",
        "研发协调人",
        "试样反馈",
        "验证后确认首单安排",
      );
  }
  return [...m.values()].sort((x, y) => x.r.due.localeCompare(y.r.due));
}
function inboxCount() {
  return inboxItems().filter((x) => !x.b).length;
}
function inboxPage() {
  const all = inboxItems().filter(
      (x) =>
        !S.todayOnly ||
        (x.b === 0 &&
          x.r.due <= day &&
          (S.track === 1 ? x.r.ch === 1 : x.r.ch !== 1)),
    ),
    labels = ["待我处理", "等待他人", "需要关注"],
    b = S.bucket || 0,
    rows = all.filter((x) => x.b === b),
    item = rows.find((x) => x.r.id === S.ticket),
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
              l + " " + all.filter((x) => x.b === i).length,
              b === i ? "sel" : "",
            ),
          )
          .join("") +
        "</div>";
  if (item) {
    let { r, a, t, o, f, n } = item;
    return planShell(
      t,
      esc(r.client) + " · " + prods[r.product],
      panel(
        labels[b],
        facts([
          ["当前责任人", o, f],
          ["当前节点", t, "XS-" + r.id],
          ["关联渠道", chs[r.ch], b === 2 ? "未派单" : r.due],
        ]) +
          '<p class="ins">' +
          n +
          '</p><div class="overviewActions">' +
          demoFlow(f) +
          (a
            ? cmd(
                () => openPage("plans", r.ch === 1 ? 1 : 2, a.id),
                qualified(a) ? "查看年度计划" : "查看客户",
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
          rows.map(({ r, t, o, n }) => [
            cmd(() => show(r.id), t, "link"),
            esc(r.client) +
              " · " +
              esc(r.type === 3 ? r.app : prods[r.product]),
            o,
            b === 2
              ? "未派单"
              : b === 1
                ? "预计 " + r.due
                : r.due < day
                  ? '<span class="neg">逾期 ' +
                    (Date.parse(day) - Date.parse(r.due)) / 86400000 +
                    " 天</span>"
                  : r.due,
            n,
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
    (r.due.startsWith("2026") ? r.due.slice(5).replace("-", "/") : r.due) +
    " 跟进"
  );
}
function frontline(rows) {
  const d = S.track === 1,
    orders = scope(),
    amount = total(orders),
    last = prev(orders);
  const linked = new Map(orders.map((x) => [x.id, x]));
  const base = rows.filter((x) => x.type % 2 === 0),
    withOrder = base.filter((x) => linked.has(x.baseId));
  const order = (x) => linked.get(x.baseId),
    diff = (x) => cur(order(x)) - pre(order(x));
  const risk = base.filter((x) =>
    d ? x.gap > 0 && stockClass(x) === 0 : x.usage < x.base * 0.8,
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
      label + "本月订单额",
      orders.length ? money(amount) : "暂无",
      "万元",
      orders.length
        ? "成交 " + orders.filter((x) => cur(x) > 0).length + " 户"
        : "暂无订单数据",
      withOrder
        .filter((x) => cur(order(x)) > 0)
        .sort((a, b) => cur(order(b)) - cur(order(a))),
    ],
    [
      "订单额同比",
      last ? sign((amount / last - 1) * 100) + "%" : "暂无",
      "",
      last ? "去年同期 " + money(last) + " 万" : "去年同期无订单",
      withOrder
        .filter((x) => cur(order(x)) || pre(order(x)))
        .sort((a, b) => diff(a) - diff(b)),
    ],
    [
      d ? "应补未补" : "用量下降",
      risk.length,
      "户",
      d ? "补货超期且库存不足 10 天" : "近 28 天降幅超过 20%",
      sortCases(risk),
    ],
    [
      d ? "首单转复购率" : "试样转订单率",
      pct(converted.length, pool.length),
      "",
      d
        ? `已复购 ${converted.length} / 首单 ${pool.length} 家`
        : `已下单 ${converted.length} / 寄样 ${pool.length} 项`,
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
            (i === 2 && value ? " attention" : ""),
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
  const tasks = new Map(inboxItems().map((x) => [x.r.id, x]));
  const list = arr.filter((r) =>
    [r.client, r.app, prods[r.product], r.note || "", block(r), chs[r.ch]]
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
  }<div class="deskRow deskHead"><span>客户 / 产品</span><span>${metric && S.queue < 10 ? "订单额 / 同比" : d ? "库存或铺货进度" : "应用或项目阶段"}</span><span>下一步</span><span>跟进状态</span><span>操作</span></div>${
    list.length
      ? list
          .map((r) => {
            let urgent =
              !tasks.get(r.id)?.b &&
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
                (pre(sale)
                  ? sign((cur(sale) / pre(sale) - 1) * 100) + "%"
                  : "同期无订单");
              subtitle = block(r) + " · 去年同期 " + money(pre(sale)) + " 万";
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
              `<span class="customerName"><span class="monogram ${d ? "blueMark" : "jadeMark"}">${esc(r.client.replace(/^(汕头|广州|深圳|佛山|东莞|杭州|宁波|南京|苏州|厦门)/, "").slice(0, 2) || r.client.slice(0, 2))}</span><span><strong>${esc(r.client)}</strong><small>${prods[r.product]} · ${d ? (stages ? "新商" : "在售") : chs[r.ch]}</small></span></span><span class="signal"><strong style="color:${color}">${title}</strong>${indicator}<small>${esc(subtitle)}</small></span><span class="nextStep">${esc(tasks.get(r.id)?.n || r.note || advice(r))}</span><span class="when"><span class="${urgent ? (r.due < day ? "tag bad" : "tag today") : r.done ? "tag ok" : "mut"}">${tasks.get(r.id)?.b === 1 ? "等待他人" : tasks.get(r.id)?.b === 2 ? "需要关注" : urgency(r)}</span></span><span class="openCase">${"查看详情"}</span>`,
              "deskRow rec " + (stages ? "development" : "existing"),
            );
          })
          .join("")
      : '<div class="empty">没有符合条件的记录</div>'
  }</div>`;
}
