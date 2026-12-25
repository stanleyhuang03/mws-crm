// Use only for measured amounts. Forecasts, conversion events and workflow names
// retain the business meaning of an order even in shipment-backed snapshots.
function amountLabel(orderText, shipmentText) {
  return access.meta.amountBasis === "net-shipments" ? shipmentText : orderText;
}
// Fixed copy written in shipment terms, reworded when the amounts are sales orders.
function sourceWords(text) {
  return access.meta.amountBasis === "orders"
    ? text.replaceAll("金蝶出库", "销售订单").replaceAll("未出库", "未下单").replaceAll("出库", "订单")
    : text;
}
function guideBox() {
  return `<div class="panel"><div class="spread"><h2>指标口径</h2>${cmd(
    () => {
      S.info = false;
      draw();
    },
    "收起",
    "link",
  )}</div>${metricNotes().map((t) => `<p class="rule">${t}</p>`).join("")}</div>`;
}
// 指标口径: one line per figure the role sees. Every sentence states what the
// code computes today, including where two screens use different rules; when
// a rule changes, its line changes with it (tests/metric-notes.test.mjs).
function metricNotes() {
  const amount = amountLabel("订单额", "净出库额"),
    lastDate = amountLabel("最近一次订单日期", "最近一次出库日期"),
    basis =
      amountLabel("订单额按有效订单计，单位为万元。", "净出库额按金蝶销售出库金额扣除退货汇总，单位为万元。") +
      "本期为月初或季初至数据日的累计。" +
      (access.meta.dataQuality?.baseline === "prorated"
        ? "同比的基期是上年同月金额乘以已过天数占比（季度另加上年同季度已过完的整月），不是逐日对比，月内出货不均时会有偏差。"
        : "同比对比去年相同日期区间。") +
      `只在本期有${amountLabel("订单", "净出库")}的客户同样计入合计和同比，同期为零的客户不计算百分比。`,
    stageRate =
      "项目转首单率 = 当前处于「首单跟踪」及以后阶段的项目数 ÷ 当前处于「寄样待评」及以后阶段的项目数。按项目现在所处的阶段统计，不按寄样时间，刚寄样的项目会拉低比率。",
    sampleRate =
      "试样转化率 = 标为已下单的试样记录数 ÷ 试样记录数，按试样记录所在月份分组。";
  if (isRD())
    return [
      "试样按记录月份分组。同一项目有多条试样记录时分别计数。",
      "前四个月的试样中，截至数据日标为已下单的记录占比即为转化率。本月试样单列。" + sampleRate +
        "业务员页面的「项目转首单率」按项目阶段统计，与此不是同一指标。",
      "工时为项目累计投入。未下单项目中的逾期承诺按当前约定日计算。",
    ];
  if (S.role === 0)
    return [
      `个人月目标取本人的月目标，不分渠道；已完成为名下全部客户月初至数据日的${amount}。时间进度 = 已过自然日 ÷ 当月天数，按出货均匀估计，仅作参照。`,
      "本月" + amount + "和同比按当前渠道的名下客户合计。「" + amountLabel("成交", "净出库额为正") + " N 户」为本月" + amount + "大于零的客户数。" + basis,
      "应补未补：有库存记录、补货晚于惯例且库存覆盖不足 10 天的经销商。用量下降：有用量记录、近 28 天用量比前 28 天低 20% 以上的终端。没有对应记录的客户不在这两个数里。",
      "经销商二次进货率 = 当前处于「已二购」阶段的新商数 ÷ 当前处于「首批铺货」及以后阶段的新商数。" + stageRate +
        "研发页面的「试样转化率」按试样记录统计，与项目转首单率不是同一指标。",
      "本月新增有效经销商：本月进入「已二购」阶段的新商。本月新增量产项目：首次量产日期在本月的项目。",
      "「今天先联系」的提示由系统按出库记录和审批、样品记录的日期计算，每条写明触发的数字和来源；它和上面的户数卡片各自计算，户数可能不同。",
    ];
  return [
    basis,
    `达成率 = 合计${amount} ÷ 合计目标。目标取当前范围内名下有客户的业务员的月目标之和，季度为月目标的 3 倍；只看单一渠道时不显示目标。时间进度 = 已过自然日 ÷ 期间天数，按出货均匀估计，仅作参照。增长分析页的目标是客户目标之和，与这里不是同一个数。`,
    `补货偏晚客户：距${lastDate}的天数超过到期线的经销客户，到期线 = 源数据给出的该客户补货间隔 × ${access.meta.policy?.signals?.lateRatio ?? "规定的"} 倍；数据中没有签收日期。倍数与业务员首页的「补货到期」提示相同，但首页提示的间隔由系统按出库月汇总推算，并对备货后的客户放宽，两处规则不完全相同，户数可能不一致。` +
      // A tile that changes its own rule states it here (defined beside the tile).
      (typeof lateTileNote === "function" ? lateTileNote() : ""),
    amountLabel("价格实现率以实际订单额除以按指导价计的同量金额。跟进涉及金额为估算值，不计入订单。", "价格实现率按净出库额及同量指导价金额比较。跟进估算不计入净出库额。"),
    "经销库存覆盖天数为可用库存加在途数量，除以近 28 天日均出货。库存、在途或出货未报时不计算覆盖天数。低于 10 天或超过 42 天提示异常。",
    "终端用量按连续两个 28 天比较，下降超过 20% 提醒。开发阶段停留超过 14 天提示核实。库存、阶段和用量均截至 " + shortDate + "。",
    amountLabel("订单趋势按接单节奏估算。期间筛选仅影响订单指标。", "净出库额按出库期间汇总。期间筛选不改变商机及审批状态。"),
  ];
}
// A disclosure stays open across a filter change, independent of its neighbours.
function boardFold(id, title, body, expanded = false) {
  if (!body) return "";
  const opened = root.querySelector("#" + id)?.open ?? expanded;
  return roll(title, body, opened).replace('<details ', '<details id="' + id + '" ');
}
function meter(v, mark = null, col = "var(--line)") {
  if (!Number.isFinite(v)) return "";
  return `<span class="meter"><i style="width:${Math.max(0, Math.min(v, 1)) * 100}%;background:${col}"></i>${mark === null ? "" : `<s style="left:${mark * 100}%"></s>`}</span>`;
}
function ring(v, col = "var(--line)") {
  if (!Number.isFinite(v)) return "";
  return `<svg class="dial" viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="17" fill="none" stroke="var(--track)" stroke-width="5"/><circle cx="22" cy="22" r="17" fill="none" stroke="${col}" stroke-linecap="round" stroke-width="5" pathLength="100" stroke-dasharray="${Math.min(100, 100 * v)} 100" transform="rotate(-90 22 22)"/></svg>`;
}
function spark(a, col = "var(--line)") {
  if (!a || a.length < 2) return "";
  let points = a
    .map(
      (v, i) =>
        `${(i * 88) / (a.length - 1)},${33 - (v * 29) / Math.max(...a, 1)}`,
    )
    .join(" ");
  return `<svg aria-hidden="true" class="spark" viewBox="0 0 88 36" preserveAspectRatio="none"><path d="M0,36 L${points} L88,36 Z" fill="${col}" opacity=".09"/><polyline points="${points}" fill="none" stroke="${col}" stroke-width="2.1" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
}
function tile(title, val, unit, note, vis, handler) {
  if (tileHidden(title)) return "";
  return cmd(
    handler,
    `<span class="metric">${title}</span><span class="spread"><span class="val">${val}${unit ? `<em>${unit}</em>` : ""}</span>${vis}</span><small>${note}</small>`,
    "tile",
  );
}
function groups(rs, field) {
  const result = new Map();
  for (const row of rs) {
    const key = row[field];
    if (!result.has(key)) result.set(key, { key, rs: [] });
    result.get(key).rs.push(row);
  }
  return [...result.values()];
}
function trendData(rs) {
  const ids = new Set(rs.map((r) => r.id));
  const points = access.trends?.find((t) =>
    t.salesIds?.length === ids.size && t.salesIds.every((id) => ids.has(id)),
  )?.periods?.[S.q];
  if (!points || points.length < 2 || points.some((p) =>
    !p || ![p.offset, p.now].every(Number.isFinite) || (hasPriorYear() && !Number.isFinite(p.old)),
  )) return null;
  const { elapsed, days } = periods[S.q],
    offsets = points.map((p) => p.offset),
    dateAt = (n) => new Date(Date.parse(day) + (n - elapsed) * 86400000)
      .toISOString().slice(5, 10).replace("-", "/"),
    labels = offsets.map(dateAt),
    a = points.map((p) => p.now / 10),
    b = hasPriorYear() ? points.map((p) => p.old / 10) : null,
    plan =
      target(rs) && !S.kind
        ? offsets.map((n) => ((target(rs) / 10) * n) / days)
        : null;
  const conv = (t) => {
    if (S.kind) return t;
    let value = 0;
    return t.map((v) => Math.round((value += v) * 1e6) / 1e6);
  };
  return { values: conv(a), prior: b && conv(b), plan, labels, start: dateAt(1), daily: a };
}
// Read by 指标口径 when present, so the note follows the tile's rule.
function lateTileNote() {
  const dealers = sales.filter((r) => r.ch === 1);
  return dealers.length && !dealers.some((r) => Number.isFinite(r.age) && Number.isFinite(r.interval))
    ? "当前源数据没有补货间隔字段，该卡片改为统计系统已给出「补货到期」提示的经销客户，与业务员首页的提示是同一批；没有提示数据时显示「暂无」。"
    : "";
}
function salesView(rs) {
  if (!rs.length) return panel(amountLabel("订单趋势", "净出库额趋势"), amountLabel("当前范围暂无订单记录。", "当前范围暂无出库记录。"));
  const compare = hasPriorYear();
  let a = total(rs),
    b = prev(rs),
    g = target(rs),
    diff = a - g * pace(),
    d = trendData(rs),
    dist = rs.filter((r) => r.ch === 1),
    // Only dealers whose source carries a replenishment interval can be late or
    // on time; without the field the count is unknown, not zero.
    timed = dist.filter((r) => Number.isFinite(r.age) && Number.isFinite(r.interval)),
    // No interval field at all (the pilot source): count what the reps' 补货到期
    // cards show, the server's replenish signals, so tile and cards cannot disagree.
    flagged = new Map((access.signals ?? []).filter((s) => s.kind === "replenish").map((s) => [s.salesId, s])),
    bySignal = !timed.length && Array.isArray(access.signals),
    late = bySignal
      ? dist.filter((r) => flagged.has(r.id)).map((r) => ({ ...r, reason: flagged.get(r.id).reason }))
      : timed.filter((r) => lateBy(r.age, r.interval) > 0).sort((x, y) => lateBy(y.age, y.interval) - lateBy(x.age, x.interval)),
    open = boardTasks(rs).filter((r) => !r.done),
    bad = open.filter(overdue),
    sold = rs.filter((r) => cur(r) > 0),
    under = sold.filter((r) => r.price < r.guide * 0.96),
    // One selling customer without a price makes the whole ratio unknown.
    priced = sold.length > 0 && sold.every((r) => r.price > 0 && r.guide > 0),
    real = priced ? total(sold) / sum(sold, (r) => (cur(r) * r.guide) / r.price) : null,
    fall = rs
      .filter((r) => compare && cur(r) < pre(r))
      .sort((x, y) => cur(x) - pre(x) - cur(y) + pre(y)),
    del = prev(fall) - total(fall);
  const period = S.q ? "季" : "月",
    peopleRank = groups(rs, "p")
      .map((o) => ({ ...o, v: total(o.rs), g: target(o.rs) }))
      // People without a target here (for example another region's rep) come
      // last and are shown as an amount: a rate list must not rank 万元 among %.
      .sort((x, y) => !x.g - !y.g || y.v / (y.g || 1) - x.v / (x.g || 1)),
    behind = peopleRank.filter((x) => x.g && x.v / x.g < pace());
  const cards =
    tile(
      amountLabel("有效订单额", "净出库额"),
      money(a),
      "万元",
      baseline("较去年同期 " + delta(a, b)),
      spark(d?.daily),
      () =>
        go(
          amountLabel("有效订单额", "净出库额"),
          rs,
          `本期 ${money(a)} 万元，${baseline(`去年同期 ${money(b)} 万元`)}。`,
        ),
    ) +
    (g
      ? tile(
          `${period}度目标达成率`,
          pct(a, g),
          "",
          `目标 ${money(g)} 万 · ${a > g ? "超出" : "还差"} ${money(Math.abs(g - a))} 万`,
          ring(a / g),
          () =>
            go(
              "目标进度",
              rs,
              `时间进度 ${pct(pace())}，按进度应${amountLabel("接单", "净出库")} ${money(g * pace())} 万元，实际${diff >= 0 ? "领先" : "落后"} ${money(Math.abs(diff))} 万元。`,
            ),
        )
      : tile(
          "同比增减额",
          baseline(sign((a - b) / 10)),
          compare ? "万元" : "",
          "渠道未分配独立目标",
          spark(d?.prior, "var(--prev)"),
          () => go(amountLabel("订单变动", "净出库额变动"), rs, baseline("渠道没有独立目标，仅比较本期和去年同期。")),
        )) +
    (S.role === 2
      ? tile(
          "价格实现率",
          priced ? pct(real) : "暂无",
          "",
          priced ? `低于指导价 4% 以上 · ${under.length} 户` : "成交价或指导价不全",
          ring(real, "var(--green)"),
          () =>
            go(
              "价格执行",
              rs
                .filter((r) => cur(r) > 0)
                .sort((x, y) => blankLast(x.price / x.guide) - blankLast(y.price / y.guide)),
              "按实际成交价与对应指导价比较。",
              "price",
            ),
        )
      : dist.length
        ? tile(
            "补货偏晚客户",
            timed.length || bySignal ? late.length : "暂无",
            timed.length || bySignal ? "户" : "",
            bySignal
              ? `占经销客户 ${pct(late.length, dist.length)} · 共 ${dist.length} 户 · 与业务员首页提示同源`
              : !timed.length
              ? `${dist.length} 户经销客户均无补货间隔数据`
              : timed.length === dist.length
                ? `占经销客户 ${pct(late.length, dist.length)} · 共 ${dist.length} 户`
                : `占有补货间隔的 ${timed.length} 户的 ${pct(late.length, timed.length)} · 另 ${dist.length - timed.length} 户暂无间隔`,
            timed.length || bySignal ? ring(late.length / (bySignal ? dist.length : timed.length), "var(--gold)") : "",
            () =>
              go(
                "补货偏晚客户",
                late,
                bySignal
                  ? "源数据没有补货间隔字段，这里列出系统按出库节奏给出「补货到期」提示的经销客户，与业务员首页的提示是同一批。"
                  : timed.length ? "距上次下单或出库的天数超过该客户补货间隔的到期线。" : "源数据暂无补货间隔，无法判断是否偏晚。",
                "stock",
              ),
          )
        : tile(
            amountLabel("订单下滑客户", "净出库额下滑客户"),
            baseline(fall.length),
            compare ? "户" : "",
            compare ? `合计减少 ${money(del)} 万元` : "",
            compare ? ring(fall.length / rs.length, "var(--gold)") : "",
            () => go(amountLabel("订单下滑客户", "净出库额下滑客户"), fall),
          )) +
    tile(
      ["我的待办", "待我介入", "待我决策"][S.role],
      open.length,
      "项",
      `<b class="${bad.length ? "neg" : "pos"}">${bad.length} 项逾期</b> · 占 ${pct(bad.length, open.length)}`,
      ring(bad.length / (open.length || 1), "var(--red)"),
      () => jump("待办事项", sortCases(open), "按约定日和涉及金额排序。"),
    );
  let title, legend, items, ins;
  if (S.role === 1) {
    title = g ? "团队目标达成率" : amountLabel("团队订单额", "团队净出库额");
    legend = g
      ? `<span style="display:inline-block;width:2px;height:11px;background:var(--gold);margin-right:var(--s4)"></span>时间进度 ${pct(pace())}`
      : "单位为万元";
    items = peopleRank.map((x) => [
      esc(owners[x.key]),
      x.g ? x.v / x.g : g ? 0 : x.v / peopleRank[0].v,
      x.g ? pct(x.v, x.g) : g ? money(x.v) + " 万 · 无目标" : money(x.v),
      () =>
        go(
          owners[x.key] + "的客户",
          compare ? x.rs.slice().sort((u, v) => cur(u) - pre(u) - cur(v) + pre(v)) : x.rs,
          `本期 ${money(x.v)} 万元${x.g ? "，目标 " + money(x.g) + " 万元" : ""}。${compare ? "按客户同比增减额排序。" : ""}`,
        ),
      x.g ? pace() : null,
      esc(owners[x.key][0]),
    ]);
    let lag = behind.sort((x, y) => x.v - x.g * pace() - y.v + y.g * pace())[0];
    ins = lag
      ? `<strong>${esc(owners[lag.key])}</strong> 落后进度 ${money(lag.g * pace() - lag.v)} 万元，${behind.length} 人低于时间进度。`
      : g
        ? "全员达到当前时间进度。"
        : `${amountLabel("订单额", "净出库额")}最高的${esc(owners[peopleRank[0].key])}贡献 ${pct(peopleRank[0].v, a)}。`;
  } else if (S.role === 0 && dist.length) {
    title = "经销补货间隔";
    legend = amountLabel("距上次订单 / 惯例（天）", "距上次出库 / 惯例（天）");
    items = dist
      .slice()
      .sort((a, b) => lateBy(b.age, b.interval) - lateBy(a.age, a.interval) || (b.late ?? 0) - (a.late ?? 0))
      .map((r) => [
        esc(r.client),
        r.age / 50,
        `${r.age} / ${r.interval}`,
        () => detail(r),
        r.interval / 50,
        false,
        lateBy(r.age, r.interval) > 0 ? "var(--gold)" : "var(--line)",
      ]);
    ins = late.length
      ? lateBy(late[0].age, late[0].interval) > 0
        ? `${esc(late[0].client)} 补货已超期 ${lateBy(late[0].age, late[0].interval)} 天，先核实库存。`
        : `${esc(late[0].client)} 有补货到期提示，先核实库存。`
      : !timed.length
        ? "暂无补货间隔数据。"
        : timed.length === dist.length
          ? "所有经销客户均未到补货到期线。"
          : `有补货间隔的 ${timed.length} 户均未到补货到期线。`;
  } else if (!compare) {
    title = "产品同比增减额";
    items = [];
    legend = "";
    ins = "无基期";
  } else {
    let arr = groups(rs, "product")
        .map((x) => ({ ...x, v: total(x.rs) - prev(x.rs) }))
        .sort((x, y) => y.v - x.v),
      mx = Math.max(...arr.map((x) => Math.abs(x.v)), 1);
    title = "产品同比增减额";
    legend = "单位为万元";
    items = arr.map((x) => [
      esc(prods[x.key]),
      x.v / mx,
      sign(x.v / 10),
      () =>
        go(
          productName(x.key),
          x.rs,
          `同比 ${sign(x.v / 10)} 万元。查看客户成交价与指导价。`,
          "price",
        ),
      null,
      false,
      null,
      true,
    ]);
    let low = arr.at(-1);
    ins =
      low.v < 0
        ? `${esc(prods[low.key])} 减少 ${money(-low.v)} 万元，优先核查下滑客户。`
        : `${esc(prods[arr[0].key])} 增量最大，贡献 ${money(arr[0].v)} 万元。`;
  }
  const side = `<div class="panel side"><div class="spread wrap"><h2>${title}</h2><small>${legend}</small></div><div class="ranks">${items.map(([label, v, txt, click, mark, av, c, div]) => cmd(click, `<span class="nm">${av ? `<span class="avatar">${av}</span>` : ""}${label}</span>${div ? `<span class="meter"><i style="position:absolute;left:${50 + Math.min(0, v) * 50}%;width:${Math.abs(v) * 50}%;background:var(--${v < 0 ? "red" : "line"})"></i><s style="left:50%;background:var(--prev)"></s></span>` : meter(v, mark, c || "var(--line)")}<b>${txt}</b>`, "rank")).join("")}</div><div class="ins">${ins}</div></div>`;
  const note = fall.length
    ? `${fall.length} 户${amountLabel("订单", "净出库额")}下滑，合计减少 <strong>${money(del)} 万元</strong>，其中${esc(fall[0].client)}减少 ${money(pre(fall[0]) - cur(fall[0]))} 万元。`
    : "没有同比下滑的客户。";
  if (!d && !present("trends")) return `<div class="tiles">${cards}</div>${side}`;
  if (!d) return `<div class="tiles">${cards}</div><div class="two">${panel(amountLabel("订单趋势", "净出库额趋势"), "暂无")}${side}</div>`;
  return `<div class="tiles">${cards}</div><div class="two"><div class="panel chart"><div class="spread wrap"><h2>${amountLabel("订单趋势", "净出库额趋势")} <small>万元</small></h2>${seg("kind", ["累计", S.q ? "分段" : "每日"])}</div><div class="legend"><span><i></i>本期</span>${compare ? '<span><i class="old"></i>去年同期</span>' : ""}${d.plan ? '<span><i class="plan"></i>目标进度</span>' : ""}<span>${d.start} 至 ${d.labels.at(-1)}${S.q && S.kind ? " · 按区间末日标示" : ""}</span></div><div class="plot"></div>${compare ? cmd(() => go("客户同比变化", fall.length ? fall : rs, `增长客户合计增加 ${money(a - b + del)} 万元，下降客户合计减少 ${money(del)} 万元。`), note, "ins") : '<div class="ins">无基期</div>'}</div>${side}</div>`;
}

function rdView(rs) {
  if (!rs.length) return panel("试样进展", "当前范围暂无试样记录。");
  const full = rs.filter(mature),
    wait = rs.filter((r) => !mature(r)),
    hit = full.filter((r) => r.won),
    work = rs.filter((r) => !r.won && !r.done),
    late = work.filter(overdue),
    hrs = sumKnown(rs, (r) => r.hours),
    low = full.filter((r) => !r.won),
    lowHours = sumKnown(low, (r) => r.hours);
  const cards =
    tile(
      "前四个月试样转化率",
      pct(hit.length, full.length),
      "",
      `已下单 ${hit.length} / 共 ${full.length} 项`,
      ring(hit.length / full.length),
      () => go("前四个月的试样", full, "按截至数据日的下单状态统计，本月试样单列。", "rd"),
    ) +
    tile(
      "本月试样",
      wait.length,
      "项",
      `其中 ${wait.filter((r) => r.won).length} 项已下单`,
      ring(wait.length / rs.length, "var(--prev)"),
      () => go("本月试样", wait, "不计入前四个月的试样转化率。", "rd"),
    ) +
    tile(
      "累计研发投入",
      hrs ?? "暂无",
      hrs === null ? "" : "小时",
      `前四个月未转化试样占 ${shareOf(lowHours, hrs)}`,
      ring(hrs === null ? null : lowHours / hrs, "var(--gold)"),
      () =>
        go(
          "项目工时",
          rs.slice().sort((x, y) => (y.hours ?? -1) - (x.hours ?? -1)),
          "按累计投入从高到低排列。",
          "rd",
        ),
    ) +
    tile(
      "逾期待跟进",
      late.length,
      "项",
      `占 ${work.length} 项待跟进的 ${pct(late.length, work.length)}`,
      ring(late.length / (work.length || 1), "var(--red)"),
      () => go("逾期待跟进", sorted(late), "", "action"),
    );
  let gg = groups(full, "group").map((x) => ({
      ...x,
      h: x.rs.filter((r) => r.won).length,
    })).sort((x, y) => x.key - y.key),
    lowest = gg
      .slice()
      .sort((x, y) => x.h / x.rs.length - y.h / y.rs.length)[0];
  let byproduct = groups(rs, "product")
    .map((x) => ({ ...x, h: sumKnown(x.rs, (r) => r.hours) }))
    .sort((a, b) => (b.h ?? -1) - (a.h ?? -1));
  const left = !lowest ? panel("各月试样转化率", "前四个月暂无试样。") : `<div class="panel chart"><div class="spread wrap"><h2>各月试样转化率</h2><small>按试样月份分组</small></div><div class="legend"><span><i></i>截至数据日已下单</span><span>已下单 / 试样总数</span></div><div class="ranks">${gg.map((x) => cmd(() => go(Number(sampleMonths[x.key].slice(-2)) + " 月试样", x.rs, `已转化 ${x.h} 项，尚未转化 ${x.rs.length - x.h} 项。`, "rd"), `<span>${Number(sampleMonths[x.key].slice(-2))} 月</span>${meter(x.h / x.rs.length)}<span class="mut end">${x.h} / ${x.rs.length}</span><b class="end">${pct(x.h, x.rs.length)}</b>`, "cohort")).join("")}</div>${cmd(
    () =>
      go(
        "尚未转化",
        lowest.rs.filter((r) => !r.won),
        "查看客户反馈与研发投入。",
        "rd",
      ),
    `${Number(sampleMonths[lowest.key].slice(-2))} 月转化率最低，${lowest.rs.length - lowest.h} 项尚未下单。`,
    "ins",
  )}</div>`;
  let right = `<div class="panel side"><div class="spread wrap"><h2>按产品看投入</h2><small>累计工时</small></div><div class="ranks">${byproduct.map((x) => cmd(() => go(productName(x.key) + "的研发投入", x.rs, `共 ${withUnit(x.h, " 小时")}。`, "rd"), `<span>${esc(prods[x.key])}</span>${x.h === null ? "" : meter(x.h / byproduct[0].h)}<b>${x.h ?? "暂无"}</b>`, "rank")).join("")}</div><div class="ins">${esc(prods[byproduct[0].key])} 占总工时 ${shareOf(byproduct[0].h, hrs)}，仍有 ${byproduct[0].rs.filter((r) => !r.won).length} 项未下单。</div></div>`;
  return `<div class="tiles">${cards}</div>` + (present("sampleHours")
    ? boardFold("rdBreakdown", "按月份看转化，按产品看工时", `<div class="two">${left + right}</div>`)
    : boardFold("rdMonths", "按月份看转化", left));
}
function sorted(rs) {
  return rs
    .slice()
    .sort((x, y) => byDue(x, y) || y.impact - x.impact);
}
function table(rs, mode = "action", home = false) {
  if (mode === "price" && !present("price")) mode = "sales";
  let rows = rs.slice();
  if (home)
    rows = sorted(
      rs.filter(
        (r) =>
          task(r) &&
          (S.tab === 0 ? !r.done : S.tab === 1 ? overdue(r) : r.done),
      ),
    );
  let h = {
    action: [
      isRD() ? "客户及产品" : "客户及涉及金额",
      "事项及下一步",
      "负责人",
      "约定日",
      "状态",
    ],
    sales: ["客户及产品", "渠道及区域", "业务员", amountLabel("本期 / 万", "本期净出库额 / 万"), "同比增减 / 万"],
    price: ["客户及产品", "区域及业务员", "成交价", "指导价", "价差率"],
    stock: ["客户及产品", "跟进事项", "业务员", amountLabel("距上次订单", "距上次出库"), "超期"],
    rd: ["客户及产品", "项目状态", "研发", "试样日期", "工时"],
  }[mode];
  const top = home
    ? ["我的跟进", "需要我介入", "待决策事项", "试样跟进"][S.role]
    : esc(S.list.title);
  const head = `<div class="spread tabletop"><div class="row"><h2>${top}</h2><span class="cap">${rows.length} 项</span></div>${home ? seg("tab", ["待处理", "仅逾期", "已处理"]) : `<small>${mode === "price" ? "元 / 千克" : mode === "action" ? "截至 " + shortDate : isRD() ? samplePeriod : (S.q ? quarterLabel : month + " 月") + "截至 " + dateNumber + " 日"}</small>`}</div>`;
  const line = (r) => {
    const priceCheck =
      !r.rd && S.role === 2 && r.price / r.guide < 0.96 && cur(r) > 0;
    const what = priceCheck ? "特价待复核" : r.reason,
      why =
        priceCheck && r.history.length === 0
          ? "核对客户承诺量与折扣条件"
          : r.next;
    const c1 = `<span><strong>${esc(r.client)}</strong><small>${esc(prods[r.product])}${mode === "action" && !r.rd ? " · 约 " + money(r.impact) + " 万" : ""}</small></span>`;
    const cells =
      mode === "action"
        ? [
            `${esc(what)}<small>${esc(why)}</small>`,
            esc(r.owner),
            `<span class="${overdue(r) ? "neg" : ""}">${dueText(r).replaceAll("-", "/")}</span>`,
            stat(r),
          ]
        : mode === "rd"
          ? [
              r.won
                ? pill("已下首单", false, true)
                : mature(r)
                  ? "尚未转化"
                  : "本月未转化",
              esc(r.owner),
              r.date.slice(5).replace("-", "/"),
              withUnit(r.hours, " 时"),
            ]
          : mode === "stock"
            ? [esc(r.reason), esc(owners[r.p]), withUnit(r.age, " 天"), lateBy(r.age, r.interval) > 0 ? lateBy(r.age, r.interval) + " 天" : "见原因"]
            : mode === "price"
              ? [
                  esc(areas[r.area]) + " · " + esc(owners[r.p]),
                  cur(r) ? priceText(r.price) : amountLabel("无订单", "净出库额为零"),
                  priceText(r.guide),
                  !cur(r)
                    ? amountLabel("无订单", "净出库额为零")
                    : `<b class="${r.price < r.guide * 0.96 ? "neg" : ""}">${growthRate(r.price, r.guide)}</b>`,
                ]
              : [
                  esc(areas[r.area]) + " · " + chs[r.ch],
                  esc(owners[r.p]),
                  money(cur(r)),
                  baseline(`<b class="${cur(r) < pre(r) ? "neg" : "pos"}">${sign((cur(r) - pre(r)) / 10)}</b>`),
                ];
    return cmd(
      () => detail(r),
      c1 +
        cells
          .map(
            (c, i) => `<span><span class="mob">${h[i + 1]}　</span>${c}</span>`,
          )
          .join("") +
        `<span class="link end">查看</span>`,
      "item",
    );
  };
  return `<div class="panel lines${home && isRD() ? " rdTasks" : ""}">${head}<div class="item th">${h
    .concat("操作")
    .map((t, i) => `<span class="${i === 5 ? "end" : ""}">${t}</span>`)
    .join(
      "",
    )}</div>${rows.length ? rows.slice(0, S.limit).map(line).join("") : '<div class="empty">暂无匹配记录</div>'}${
    rows.length > S.limit
      ? `<div style="text-align:center;padding:var(--s12)">${cmd(
          () => {
            S.limit += 10;
            draw();
          },
          `再看 ${Math.min(rows.length - S.limit, 10)} 项`,
          "link",
        )}</div>`
      : ""
  }</div>`;
}
const priceText = (n, unit = "") => (known(n) ? n.toFixed(2) + unit : "暂无");
function orderInfo(r) {
  let connected = (related.get(r.id) || []).filter((x) => x.type !== 1);
  return (
    '<div class="spread wrap"><h1>' +
    esc(r.client) +
    "</h1>" +
    catalogButton(r) +
    "<small>" +
    esc(areas[r.area]) +
    " · " +
    chs[r.ch] +
    " · " +
    esc(owners[r.p]) +
    '</small></div><div class="pair"><div class="panel paths"><h2>' +
    esc(prods[r.product]) +
    amountLabel(" · 订单记录</h2>", " · 净出库记录</h2>") +
    [
      [amountLabel("有效订单额", "净出库额"), money(cur(r)) + " 万元"],
      [hasPriorYear() ? "去年同期" : "对比基期", baseline(money(pre(r)) + " 万元")],
      ["同比增减", baseline(sign((cur(r) - pre(r)) / 10) + " 万元")],
      ["指导价", withUnit(r.guide, " 元 / 千克")],
      ["成交价", cur(r) ? priceText(r.price, " 元 / 千克") : amountLabel("无订单", "净出库额为零")],
      [
        "价格偏差",
        cur(r) ? growthRate(r.price, r.guide) : amountLabel("无订单", "净出库额为零"),
      ],
    ]
      .filter(([l]) => !rowHidden(l))
      .map(
        ([l, v]) =>
          '<div class="spread rule"><small>' +
          l +
          "</small><strong>" +
          v +
          "</strong></div>",
      )
      .join("") +
    '</div><div class="panel paths"><h2>关联业务</h2>' +
    connected
      .map(
        (x) =>
          '<div class="rule"><h3>' +
          block(x) +
          " · " +
          esc(prods[x.product]) +
          "</h3><p>" +
          esc(reason(x)) +
          "</p>" +
          cmd(
            () => detail(x),
            [x.type === 0 && stockClass(x) === 2 ? "查看供货情况" : "核对库存及动销", "跟进新商", "核对应用用量", "推进新增项目"][
              x.type
            ],
            "link",
          ) +
          "</div>",
      )
      .join("") +
    "</div></div>" +
    orderBookPanels(r)
  );
}
function detailView(r) {
  if (!r.rd) return orderInfo(r);
  const metrics = [
    ["试样日期", r.date],
    ["试样分组", mature(r) ? "前四个月" : "本月"],
    ["首单", r.won ? (known(r.days) ? `寄样后 ${r.days} 天下单` : "已下单") : "暂未下单"],
    ["累计工时", withUnit(r.hours, " 小时")],
    ["所属业务员", owners[r.p]],
  ];
  return `<div class="spread wrap"><div><h1>${esc(r.client)}</h1><small>${esc(areas[r.area])} · ${chs[r.ch]} · ${esc(prods[r.product])} · 试样编号 ${esc(r.sampleNumber)}</small></div>${r.won ? pill("已下首单", false, true) : stat(r)}</div>
 <div class="two"><div class="panel details"><h2>${esc(r.reason)}</h2><p class="ins">${esc(r.next)}</p>${readOnlyContext(r)}${openFlow("寄样申请", { customer: r.salesId ?? r.baseId })}</div>
 <div class="panel paths"><h2>项目明细</h2>${readOnlyMetrics(metrics)}</div></div>`;
}
function readOnlyMetrics(rows) {
  return rows
    .filter(([name]) => !rowHidden(name))
    .map(
      ([name, value]) =>
        `<div class="spread rule wrap"><small>${name}</small><strong>${esc(value)}</strong></div>`,
    )
    .join("");
}
function readOnlyContext(r) {
  return (
    readOnlyMetrics([
      ["跟进人", r.owner],
      ["约定日期", r.due],
    ]) +
    (r.history || [])
      .map(
        (h) =>
          `<div class="rule"><small>${h.at ? new Date(h.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : day} · ${esc(h.owner)} · ${esc(h.state || "跟进记录")}</small><p>${esc(h.note)}</p></div>`,
      )
      .join("")
  );
}

const routes = ["经营总览", "经销商经营", "终端客户经营"];
const fresh = ["新经销商", "终端新项目", "经销商项目"],
  held = ["存量经销商", "已供货终端"];
const rolesGuide = [
  [
    "逐户核库存、网点和下一次补货",
    "按区域查缺货与压货，安排陪访或调拨",
    "决定区域授权、价格例外与铺货投入",
    "验证标准品在下游的适用性，优先处理共性反馈",
  ],
  [
    "逐项目确认谁测试、缺哪个条件、何时采购",
    "按项目影响和停滞原因安排试产或陪访",
    "决定报价边界和重点客户资源",
    "按试样版本、应用验证和转化结果分配工时",
  ],
];
const stockDays = (r) =>
  coverage(r) === null
    ? "未报"
    : !isFinite(coverage(r))
      ? "无动销"
      : num(coverage(r)) + " 天";
function caseScope(rs) {
  let ids = new Set(rs.map((r) => r.id)),
    keys = new Set(rs.map((r) => r.p + "-" + r.ch));
  return portfolio.filter((r) =>
    r.created ? keys.has(r.p + "-" + r.ch) : ids.has(r.baseId),
  );
}
function chooseTrack(i) {
  if (S.role === 0) return openPage(["plans", "analysis"].includes(S.page) && pageAvailable(S.page, i) ? S.page : "home", i);
  const q = S.q;
  Object.assign(S, freshPage(), { track: i, channel: i === 1 ? 1 : 0, q });
  draw(true);
}
function overview(rs) {
  if (isRD() && !present("sampleHours")) return rdChannelSplit(rs);
  const routesHtml = `<div class="pair">${[0, 1]
    .map((i) => {
      let a = rs.filter((r) => kind(r) === i),
        b = caseScope(a),
        keep = b.filter((r) => r.type % 2 === 0),
        acq = b.filter((r) => r.type % 2),
        title = i ? "终端客户" : "经销商";
      let l1 = i
        ? `用量下降 ${keep.filter(actionable).length} 户`
        : `需补货 ${keep.filter((r) => stockClass(r) === 0).length} 户 · 积压 ${keep.filter((r) => stockClass(r) === 1).length} 户`;
      let l2 = i
        ? `首单前 ${acq.filter((r) => r.stage < 5).length} 项 · 首单后待复购 ${acq.filter((r) => r.stage === 5).length} 项`
        : `候选 ${acq.filter((r) => r.stage < 3).length} 家 · 首批后待二购 ${acq.filter((r) => r.stage === 3 || r.stage === 4 || r.stage === 5).length} 家`;
      if (isRD()) {
        l1 = i ? "客户应用验证与定制试产" : "标准品试销与下游反馈";
        l2 = `前四个月 ${a.filter(mature).length} 项 · 转化率 ${pct(a.filter((r) => mature(r) && r.won).length, a.filter(mature).length)}`;
      }
      return cmd(
        () => chooseTrack(i + 1),
        `<span class="spread"><strong>${title}</strong><span class="entry">${i ? "查看项目" : "查看渠道"}</span></span><span class="spread wrap"><span class="amt">${isRD() ? withUnit(sumKnown(a, (r) => r.hours), " 小时") : money(total(a)) + " 万元"}</span><span class="mut">${
          isRD()
            ? "项目工时占比 " +
              shareOf(
                sumKnown(a, (r) => r.hours),
                sumKnown(rs, (r) => r.hours),
              )
            : amountLabel("订单占比 ", "净出库额占比 ") +
              pct(total(a), total(rs)) +
              "　同比 " +
              delta(total(a), prev(a))
        }</span></span><span class="summaryLine"><span>${isRD() ? "重点" : "存量"}</span>${l1}</span><span class="summaryLine"><span>${isRD() ? "转化" : "新增"}</span>${l2}</span>`,
        "route " + (i ? "greenroute" : ""),
      );
    })
    .join("")}</div>`;
  return boardFold("rdChannels", "经销商和终端客户对比", routesHtml);
}
function jump(title, rs, desc = "") {
  go(title, rs, desc, "cases");
}
const sortCases = (rs) =>
  rs
    .slice()
    .sort(
      (a, b) =>
        Number(a.done) - Number(b.done) ||
        Number(actionable(b)) - Number(actionable(a)) ||
        byDue(a, b) ||
        b.impact - a.impact,
    );
function channelView(rs) {
  if (!rs.length) return panel("渠道经营", "当前范围暂无业务记录。");
  let i = S.track - 1,
    all = caseScope(rs),
    base = all.filter((r) => r.type % 2 === 0),
    newer = all.filter((r) => r.type % 2),
    active = newer.filter((r) => r.stage < 6),
    open = newer.filter((r) => r.stage < (i ? 5 : 3)),
    pending = newer.filter((r) => r.stage >= (i ? 5 : 3) && r.stage < 6),
    review = active.filter((r) => stageDays(r) > 14),
    down = base.filter(actionable),
    // Terminals whose usage was recorded for both 28-day windows; the others
    // cannot be called declining or stable.
    measured = i ? base.filter((r) => Number.isFinite(r.usage) && Number.isFinite(r.base)) : base,
    risk = base.filter((r) => (i ? false : stockClass(r) === 0)),
    high = base.filter((r) => (i ? false : stockClass(r) === 1)),
    missing = base.filter((r) => (i ? false : stockClass(r) === 2)),
    n = base.length;
  let cards = tile(
    i ? amountLabel("终端直供订单额", "终端直供净出库额") : amountLabel("经销进货额", "经销净出库额"),
    money(total(rs)),
    "万元",
    baseline("较去年同期 " + delta(total(rs), prev(rs))),
    spark(trendData(rs)?.daily),
    () => go(amountLabel("订单及同比变化", "净出库额及同比变化"), rs, amountLabel("仅统计已有订单，新增机会金额单列。", "只统计净出库额，新增机会金额单列。")),
  );
  function mk(title, rr, unit, note, size, color, detail) {
    return tile(
      title,
      rr.length,
      unit,
      note,
      ring(rr.length / (size || 1), `var(--${color})`),
      () => jump(title, sortCases(rr), detail),
    );
  }
  cards += i
    ? (measured.length || !n
        ? mk(
            "用量下降",
            down,
            "户",
            `降幅超过 20% · 占 ${pct(down.length, measured.length)}` +
              (measured.length < n ? ` · 另 ${n - measured.length} 户暂无用量` : ""),
            measured.length,
            "red",
            "最近 28 天实际用量与前 28 天对比。",
          )
        : tile("用量下降", "暂无", "", `${n} 户均无用量记录`, "", () =>
            jump("用量下降", [], "源数据暂无用量记录，无法判断是否下降。"))) +
      mk(
        "首单前项目",
        open,
        "项",
        `停留超 14 天 ${open.filter((r) => stageDays(r) > 14).length} 项`,
        newer.length,
        "line",
        "新应用项目单列，不与已供货产品混算。",
      ) +
      mk(
        "首单后待复购",
        pending,
        "项",
        `已复购 ${newer.length - active.length} 项`,
        newer.length,
        "green",
        "首单已落地，跟进同一应用的第二次采购。",
      )
    : (missing.length < n || !n
        ? mk(
            "需优先补货",
            risk,
            "户",
            `覆盖不足 10 天 · 共 ${n} 户`,
            n,
            "gold",
            "核实在途量和交期后再安排补货。",
          )
        : tile("需优先补货", "暂无", "", `${n} 户库存均未报`, "", () =>
            jump("需优先补货", [], "库存或出货未报，无法计算覆盖天数。"))) +
      mk(
        "库存积压",
        high,
        "户",
        `库存未报 ${missing.length} 户`,
        n,
        "red",
        "覆盖超过 42 天或有库存而无动销。",
      ) +
      mk(
        "首批后待二购",
        pending,
        "家",
        `候选 ${open.length} 家 · 已二购 ${newer.length - active.length} 家`,
        newer.length,
        "green",
        "已签收首批货，需回收铺货、动销或二购结果。",
      );
  let chartA = "",
    chartB = "";
  if (!i) {
    let cats = stockTypes.map((t, k) =>
        base.filter((r) => stockClass(r) === k),
      ),
      colors = ["gold", "red", "prev", "line", "green"];
    chartA = `<div class="spread wrap"><h2>存量 · 库存与动销</h2><small>${n} 家经销商</small></div><div class="stack" role="img" aria-label="各类库存状态占比">${cats.map((a, k) => (a.length ? `<span style="width:${(a.length * 100) / n}%;background:var(--${colors[k]})"></span>` : "")).join("")}</div><div class="diag">${cats.map((a, k) => cmd(() => jump(stockTypes[k], a, stockSteps[k]), `<span class="row"><i style="background:var(--${colors[k]})"></i>${stockTypes[k]}</span><small>${["不足 10 天", "超过 42 天", "未报", "动销下降超 20%", "覆盖充足"][k]}</small><strong>${a.length} 户</strong>`, "cat")).join("")}</div>${cmd(
      () =>
        jump(
          "补货已到期",
          base.filter((r) => lateBy(r.elapsed, r.interval) > 0),
          "签收间隔较长可能源于库存积压，先核实下游出货。",
        ),
      `补货已到期 ${base.filter((r) => lateBy(r.elapsed, r.interval) > 0).length} 户，其中 ${base.filter((r) => lateBy(r.elapsed, r.interval) > 0 && stockClass(r) === 1).length} 户库存积压。`,
      "ins",
    )}`;
  } else {
    let byUsage = (a, b) => blankLast(a.usage / a.base) - blankLast(b.usage / b.base),
      used = sumKnown(base, (r) => r.usage),
      lost = down.slice().sort(byUsage),
      shown = lost.length ? lost : base,
      ceiling = Math.max(
        ...shown.slice(0, 5).flatMap((r) => [r.base ?? 0, r.usage ?? 0]),
        1,
      );
    chartA = `<div class="spread wrap"><h2>存量 · 用量变化</h2><small>近 28 天与前 28 天</small></div><div class="legend"><span><i></i>近期用量</span><span><i class="old"></i>上期用量</span>千克</div><div class="ranks">${shown
      .slice(0, 5)
      .map((r) =>
        cmd(
          () => detail(r),
          `<span>${esc(r.client)}<small style="display:block">${esc(prods[r.product])}</small></span><span class="usage">${meter(r.usage / ceiling)}${meter(r.base / ceiling, null, "var(--prev)")}</span><b class="${r.usage < r.base ? "neg" : "pos"}">${growthRate(r.usage, r.base)}</b>`,
          "use",
        ),
      )
      .join("")}</div>${cmd(
      () =>
        jump(
          "已供货终端用量",
          base.slice().sort(byUsage),
          amountLabel("客户反馈的应用用量单独统计，不能直接用接单额替代。", "客户反馈的应用用量单独统计，不能直接用净出库额替代。"),
        ),
      `全部 ${n} 户用量合计 ${withUnit(used, " 千克")}，环比 ${growthRate(used, sumKnown(base, (r) => r.base))}。`,
      "ins",
    )}`;
  }
  let stages = phases[i].map((name, k) => ({
      name,
      rs: newer.filter((r) => r.stage === k),
    })),
    max = Math.max(...stages.map((s) => s.rs.length), 1);
  chartB = `<div class="spread wrap"><h2>新增 · ${i ? "项目推进" : "经销商开发"}</h2><small>当前阶段分布</small></div><div class="pipeline">${stages.map((s, k) => cmd(() => jump(s.name, s.rs, gates[i][k]), `<span>${s.name}</span>${meter(s.rs.length / max, null, k === 6 ? "var(--green)" : i ? "var(--line)" : "var(--ac)")}<strong>${s.rs.length} ${i ? "项" : "家"}</strong>`, "phase")).join("")}</div>${cmd(() => jump("停留超过 14 天", sortCases(review), "检查下一步和承诺日期，停留天数只作提醒。"), `有 ${review.length} ${i ? "个项目" : "家经销商"}停留超过 14 天，${review.filter(overdue).length} ${i ? "项" : "家"}已过约定日。`, "ins")}`;
  let mine = all.filter(inTray),
    q = [
      sortCases(mine.filter((r) => !r.done)),
      sortCases(base),
      sortCases(newer),
      sortCases(mine.filter(overdue)),
      sortCases(all.filter((r) => r.done)),
    ];
  const actionList = `<div class="panel lines"><div class="spread tabletop"><div class="row"><h2>${[["我的跟进", "区域行动", "项目决策"][S.role], "存量清单", "新增清单", "逾期事项", "处理记录"][S.queue]}</h2><span class="cap">${q[S.queue].length} 项</span></div>${seg("queue", ["待办", "全部存量", "全部新增", "逾期", "已处理"])}</div>${caseRows(q[S.queue])}</div>`;
  return `<div class="tiles">${cards}</div>` + actionList +
    (present(i ? "terminalUsage" : "dealerStock")
      ? boardFold("channelReview", i ? "用量变化与项目阶段" : "库存动销与新商进度",
      `<div class="pair"><div class="panel side">${chartA}</div><div class="panel side">${chartB}</div></div>`)
      : boardFold("channelStages", i ? "项目阶段" : "新商进度", `<div class="panel side">${chartB}</div>`))+
    boardFold("channelTeam", S.role === 1 ? "按业务员看待办" : "按产品看待办", teamBlock(mine, i));
}
function teamBlock(all, i) {
  let field = S.role === 2 ? "product" : "p";
  if (S.role === 0 || !all.length) return "";
  let group = groups(all, field)
    .map((g) => ({
      ...g,
      label: field === "product" ? productName(g.key) : owners[g.key],
      arr: g.rs.filter((r) => actionable(r) && !r.done),
    }))
    .sort((x, y) => y.arr.length - x.arr.length);
  return `<div class="panel side"><small>存量 / 新增</small><div class="groupGrid">${group.map((g) => cmd(() => jump(g.label + "的待办", sortCases(g.arr), rolesGuide[i][S.role]), `<strong>${esc(g.label)}</strong><span>${g.arr.filter((r) => r.type % 2 === 0).length} / ${g.arr.filter((r) => r.type % 2).length}</span><small>${g.arr.filter(overdue).length} 项逾期</small>`, "team")).join("")}</div></div>`;
}
// Plain text. Callers escape it.
function reason(r) {
  if (r.type === 0)
    return r.sold == null || !r.norm
      ? "库存覆盖 " + stockDays(r) + " · 动销未报"
      : `覆盖 ${stockDays(r)} · 动销 ${sign((r.sold / r.norm - 1) * 100)}%`;
  if (r.type === 2)
    return `${r.app || "暂无"} · 用量 ${withUnit(r.usage, " 千克")} · ${growthRate(r.usage, r.base)}`;
  return (
    (r.type === 3
      ? (r.app ? r.app + " · " : "")
      : r.stage >= 3
        ? `已铺 ${known(r.stores, r.launch) ? r.stores + "/" + r.launch + " 家" : "暂无"} · `
        : "") + `本阶段 ${withUnit(stageDays(r), " 天")}`
  );
}
function caseRows(rows) {
  return `<div class="caseLine ch"><span>客户及单品</span><span>当前情况</span><span>下一步</span><span>负责人及约定</span><span>操作</span></div>${
    rows.length
      ? rows
          .slice(0, S.limit)
          .map((r) =>
            cmd(
              () => detail(r),
              `<span><strong>${esc(r.client)}</strong><small>${r.type % 2 ? "新增" : "存量"} · ${esc(prods[r.product])}</small></span><span>${block(r)}<small>${esc(reason(r))}</small></span><span>${esc(r.note || (inTray(r) ? job(r) : advice(r)))}</span><span>${esc(r.owner)} · ${dueText(r)}<small>${r.done ? "已处理" : !actionable(r) ? "常规跟踪" : overdue(r) ? '<b class="neg">已逾期</b>' : "待跟进"}</small></span><span class="link">${r.done || (r.type === 0 && stockClass(r) === 2) ? "查看" : r.type === 0 ? "核库存" : r.type === 1 ? "跟进开发" : r.type === 2 ? "核用量" : "跟进项目"}</span>`,
              "caseLine",
            ),
          )
          .join("")
      : '<div class="empty">当前没有记录</div>'
  }${
    rows.length > S.limit
      ? `<div class="empty">${cmd(
          () => {
            S.limit += 10;
            draw();
          },
          "查看更多",
          "link",
        )}</div>`
      : ""
  }`;
}
function caseDetail(r) {
  let task = S.role === 0 && inboxItems().find((x) => x.id === r.id),
    k = r.type === 3 && r.ch === 1 ? 2 : kind(r), // a project on a dealer that already buys
    t = r.type,
    act = task?.next || advice(r),
    other =
      r.baseId >= 0 &&
      portfolio.find(
        (x) => x.baseId === r.baseId && x.type !== t && x.client === r.client,
      );
  let info = [];
  if (t === 0) {
    info = [
      ["可用库存", r.stock == null ? "未报" : r.stock + " 箱"],
      ["在途", r.transit == null ? "未报" : r.transit + " 箱"],
      ["近 28 天出货", r.sold == null ? "未报" : r.sold + " 箱"],
      ["库存覆盖", stockDays(r)],
      ["前 28 天出货", r.norm == null ? "未采集" : r.norm + " 箱"],
      ["距上次签收", r.elapsed + " 天"],
      ["历史补货中位数", r.interval + " 天"],
      ["判断规则", "低于 10 天补货，超过 42 天查积压"],
    ];
  } else if (t === 2) {
    info = [
      ["客户应用", r.app],
      ["近 28 天用量", withUnit(r.usage, " 千克")],
      ["前 28 天用量", withUnit(r.base, " 千克")],
      ["用量环比", growthRate(r.usage, r.base)],
      ["当前记录", r.cause],
      ["判断规则", "用量下降超过 20% 时跟进"],
    ];
  } else {
    info = [
      ["当前阶段", phase(r)],
      ["停留时间", withUnit(stageDays(r), " 天")],
      ...(k
        ? [
            ["首次量产", r.production || "未登记"],
            ["应用", r.app],
            ["验证方式", tech(r)],
            ["关键节点", need(r)],
          ]
        : [
            ["拟覆盖区域", r.coverageArea],
            ["网点进度", known(r.stores) ? r.stores + " / " + (r.launch || "待定") : "暂无"],
          ]),
      ["待核实条件", act],
    ];
  }
  return `<div class="spread wrap"><div><h1>${esc(r.client)}</h1><small>${esc(areas[r.area])} · ${chs[r.ch]} · ${esc(prods[r.product])} · ${t % 2 ? fresh[k] : held[k]}</small></div>${task?.bucket === 1 ? pill("等待他人") : task?.bucket === 2 ? pill("需要关注") : r.done ? stat(r) : actionable(r) ? stat(r) : pill("常规跟踪")}</div><div class="two"><div class="panel details"><h2>${block(r)}</h2><p class="ins">${esc(r.note || act)}</p>${S.role && inTray(r) && !r.done ? '<div class="rule"><small>' + roles[S.role] + " · " + why(r) + "</small><p>" + job(r) + "</p></div>" : ""}${readOnlyContext(r)}${openFlow(task?.flow || (t === 3 ? "商机跟进" : "拜访记录"), { customer: r.baseId, task: task?.id })}</div><div class="panel paths"><h2>${t % 2 ? "推进条件" : "经营依据"}</h2>${readOnlyMetrics(info)}${other && (t === 2 || t === 3) ? cmd(() => detail(other), t === 2 ? "查看该客户的新增项目" : "查看该客户的存量用量", "link") : ""}</div></div>`;
}
function terminalPick() {
  return `<label class="pick"><select aria-label="终端类型" data-set="channel">${[0, 2, 3].map((i) => `<option value="${i}" ${S.channel === i ? "selected" : ""}>${i ? chs[i] : "全部终端"}</option>`).join("")}</select></label>`;
}
function rdFocus(rs) {
  const d = S.track === 1,
    cat = d
      ? ["待下游试销", "待回收网点反馈", "标准品适配复核"]
      : ["待客户试样", "待改样复测", "待试产或试店"];
  if (rs.some((r) => !r.won && !r.done && !r.focusCategory)) return "";
  return `<div class="panel side"><div class="spread wrap"><h2>${d ? "经销选品与试销" : "终端定制与验证"}</h2><small>未下单且待跟进</small></div><div class="rdBar">${cat
    .map((name) => {
      let rows = rs.filter((r) => !r.won && !r.done && r.focusCategory === name);
      return cmd(
        () =>
          go(
            name,
            sorted(rows),
            d
              ? "核对网点试销结论和标准品复用条件。"
              : "核实应用结论、下一版样品及验证时间。",
            "action",
          ),
        `<span>${name}</span><strong>${rows.length} 项</strong><small>${withUnit(sumKnown(rows, (r) => r.hours), " 小时")} · 逾期 ${rows.filter(overdue).length} 项</small>`,
      );
    })
    .join("")}</div></div>`;
}
const inTray = (r) =>
  actionable(r) &&
  (S.role === 0 ||
    (S.role === 1 &&
      (overdue(r) || lateBy(r.elapsed, r.interval) > 0 || stageDays(r) > 14 || r.owner === "区域经理")) ||
    (S.role === 2 &&
      ((r.type === 0 && stockClass(r) === 1) ||
        (r.type === 1 && r.stage === 1) ||
        (r.type === 2 && r.usage < r.base * 0.6) ||
        (r.type === 3 && [3, 4].includes(r.stage)) ||
        r.owner === "项目负责人")));
const boardTasks = (rs) => caseScope(rs).filter(inTray);

function job(r) {
  if (S.role === 2) {
    if (r.type === 0) return "复核压货原因，决定是否暂停铺货";
    if (r.type === 1) return "核对区域授权，处理渠道重叠";
    if (r.type === 2) return "核实替代风险，决定保留投入";
    return r.stage === 3
      ? "确认报价边界与特价条件"
      : "决定是否优先安排" + tech(r);
  }
  if (S.role === 1) {
    if (r.type === 0)
      return [
        "协调到货时间与在途库存",
        "安排联合走访，核查滞销网点",
        "核实订货节奏变化",
        "安排网点动销复盘",
        "核实订货节奏变化",
      ][stockClass(r)];
    if (r.type === 1)
      return r.stage < 3
        ? "复核渠道覆盖和首批计划"
        : "协调铺市支持，查首批货去向";
    if (r.type === 2) return "安排客户复访，排查用量下降原因";
    return r.stage === 4
      ? "协调" + tech(r) + "的资源和日期"
      : r.stage === 3
        ? "复核报价，确认审批权限"
        : r.stage === 5
          ? "协调首批回访和复购条件"
          : "明确下一步验证责任人和日期";
  }
  return advice(r);
}
function why(r) {
  if (S.role === 2)
    return [
      "库存积压",
      "区域授权待核",
      "用量降幅超过 40%",
      r.stage === 3 ? "报价待确认" : "验证资源待分配",
    ][r.type];
  if (S.role === 1)
    return stageDays(r) > 14
      ? "停留 " + stageDays(r) + " 天"
      : lateBy(r.elapsed, r.interval) > 0
        ? "补货超期 " + lateBy(r.elapsed, r.interval) + " 天"
        : overdue(r)
          ? "跟进已逾期"
          : "需协调";
  return block(r);
}
function resourceDetail(b) {
  return planShell(
    esc(b.r.client),
    tierBadge(b.r) + "　" + chs[b.r.ch] + " · " + esc(owners[b.r.p]),
    facts([
      ["预计年增量", fmtWan(b.gain), esc(b.name)],
      ["所需支持", b.days + " 人日", "销售与应用团队"],
      ["每人日年增量", fmtWan(b.gain / b.days), "估算，不计入业绩"],
    ]) +
      panel(
        "资源安排",
        gridTable(
          ["当前依据", "下一步", "责任人", "日期"],
          [[esc(b.proof), esc(b.next), esc(owners[b.r.p]), esc(b.due)]],
        ),
        openFlow(b.r.ch === 1 ? "联合拜访" : "商机跟进", { customer: b.r.id }),
      ),
    cmd(
      () => {
        S.focusItem = null;
        draw(true);
      },
      "返回看板",
      "act",
    ),
  );
}
function cliffAlerts(rs) {
  const customers = new Map(rs.map((r) => [r.id, r]));
  const alerts = (access.signals ?? [])
    .filter((s) => s.kind === "cliff" && customers.has(s.salesId))
    .sort((a,b) => b.severity-a.severity);
  if (!alerts.length) return "";
  const visible = S.allSignals ? alerts : alerts.slice(0, 3);
  const action = visible[0].action;
  const shared = visible.length > 1 && typeof action === "string" && action.trim().length > 0 &&
    visible.every((s) => s.action === action);
  const hint = shared ? '<p class="ins"><strong>下一步</strong> ' + esc(action) + "</p>" : "";
  const headers = ["客户", "负责人", "原因与来源"];
  if (!shared) headers.push("下一步");
  const rows = visible.map((s) => {
    const r = customers.get(s.salesId);
    const row = [
      cmd(() => detail(r), esc(r.client), "link"),
      esc(owners[r.p]),
      esc(s.reason) + '<small class="lineHint">' + esc(s.source) + "</small>",
    ];
    if (!shared) row.push(esc(s.action));
    return row;
  });
  return panel("大客户断崖预警", hint + gridTable(headers, rows), signalExpansion(alerts.length))
    .replace("panel analysisPanel", "panel analysisPanel cliffAlerts");
}

function signalExpansion(count){
  return count>3 ? cmd(()=>{
    S.allSignals=!S.allSignals;
    draw();
  }, S.allSignals ? "收起" : "查看全部 " + count + " 条","quietLink",`aria-expanded="${S.allSignals}"`) : "";
}

function rdReplies(rs) {
  const cases = new Map(rs.map((r) => [r.id, r]));
  const replies = (access.signals ?? [])
    .filter((s) => s.kind === "rdReply" && (!S.track || cases.has(s.caseId)))
    .sort((a,b) => b.severity-a.severity);
  if(!replies.length) return "";
  const rows=(S.allSignals ? replies : replies.slice(0,3)).map((s) => {
    const sample = cases.get(s.caseId);
    const customer = sample ? cmd(()=>detail(sample),esc(sample.client),"link")+" · " : "";
    return `<div class="rule">${customer}${esc(s.reason)} <small>${esc(s.source)}</small><p>${esc(s.action)}</p></div>`;
  });
  return panel("待研发回复", rows.join(""),signalExpansion(replies.length)).replace("panel analysisPanel","panel analysisPanel rdReplies");
}
function managerFocus(rs) {
  const a = total(rs), g = target(rs), core = rs.filter(qualified);
  const cards = facts([
    [amountLabel("本期订单", "本期净出库额"), rs.length ? fmtWan(a / 10) : "暂无", "同比 " + delta(a, prev(rs))],
    ["目标达成", pct(a, g), "时间进度 " + pct(pace())],
    tiersKnown()
      ? ["大客户", core.length + " 户", amountLabel("订单占比 ", "净出库额占比 ") + pct(total(core), a)]
      : ["大客户", "暂无", historyNote()],
  ]);
  const toggle = cmd(() => {
    S.expandSales = !S.expandSales;
    draw();
    if (S.expandSales) root.querySelector(".plot")?.scrollIntoView?.({block:"center"});
  }, S.expandSales ? "收起趋势和达成明细" : "查看趋势和达成明细", "act", `aria-expanded="${S.expandSales}"`);
  return cards + cliffAlerts(rs) + boardQueue(rs) +
    boardFold("resourceChoices", "增长机会与资源安排", betList(rs, true)) +
    toggle + (S.expandSales ? salesView(rs) : "");
}
function boardQueue(rs) {
  let cases = boardTasks(rs).filter((r) =>
    S.tab === 2 ? r.done : S.tab === 1 ? overdue(r) : !r.done,
  );
  return `<div class="panel lines managerTasks"><div class="spread tabletop"><div class="row"><h2>${["我的跟进", "需要我介入", "待决策事项"][S.role]}</h2><span class="cap">${cases.length} 项</span></div>${seg("tab", ["待处理", "仅逾期", "已处理"])}</div>${caseRows(sortCases(cases))}</div>`;
}
