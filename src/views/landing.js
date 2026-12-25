// 本月落点: shipped so far + orders still expected before month end.
// Every number comes from the snapshot's `landing` block (server/data/forecast.mjs)
// and the sales rows already on screen; nothing is estimated in the browser.
// The block is month-only. Without `landing` the pages render as before.
const monthDay = (iso) => Number(iso.slice(5, 7)) + "/" + Number(iso.slice(8, 10));
const landingSource = () =>
  amountLabel("订单记录", "金蝶出库") + " · 截至 " + esc(access.landing.asOf ?? day);

/** Sums for the rows in view. `state` is the server's, or "poor" when this scope's own track record is too weak. */
function landingFor(rs) {
  const L = access.landing;
  if (!L || !Array.isArray(L.cells) || !rs.length) return null;
  const rows = new Map(rs.map((r) => [r.id, r]));
  const keys = new Set(rs.map((r) => r.area + "/" + r.p + "/" + r.ch));
  const cells = L.cells.filter((c) => keys.has(c.area + "/" + c.p + "/" + c.ch));
  const lines = (L.orders ?? []).filter((o) => rows.has(o.salesId));
  const split = [0, 1].map((i) => {
    const mine = (x) => (x.ch === 1) === !i;
    return {
      shipped: sum(rs.filter(mine), (r) => r.now[0]),
      expected: sum(cells.filter(mine), (c) => c.expected ?? 0),
    };
  });
  const shipped = split[0].shipped + split[1].shipped;
  const expected = split[0].expected + split[1].expected;
  // Track record of this scope: month-start forecasts of past months against what happened.
  let miss = 0, copied = 0, actual = 0, months = 0;
  (L.replays ?? []).forEach((_, i) => {
    if (L.judged?.[i] === false) return;
    const at = (k) => sum(cells, (c) => c[k]?.[i] ?? 0);
    miss += Math.abs(at("forecast") - at("actual"));
    copied += Math.abs(at("last") - at("actual"));
    actual += at("actual");
    months++;
  });
  const track = actual > 0 ? { months, error: miss / actual, copied: copied / actual } : null;
  const state = L.state !== "ready" ? L.state
    : !track ? "sparse"
      : track.error * 100 > L.maxErrorPct ? "poor" : "ready";
  const landing = shipped + expected;
  // Independent orders: the uncertainty of what is still open shrinks with its square root.
  const half = state === "ready" && landing > 0 ? track.error * landing * Math.sqrt(expected / landing) : 0;
  return {
    L, rows, lines, split, shipped, expected, landing, half, track, state,
    short: sum(cells, (c) => c.short ?? 0),
    shortRecent: sum(cells, (c) => c.shortRecent ?? 0),
  };
}
function landingReason(v) {
  const { L, track } = v;
  if (v.state === "short")
    return `出库历史只有 ${L.months} 个完整月。要先回放 ${L.replays?.length || L.needed - 3} 个月的月初推算、看准不准，至少需要 ${L.needed} 个月，还差 ${Math.max(1, L.needed - L.months)} 个月。`;
  if (v.state === "festival") return `${esc(L.festival)}备货月，没有上一年同一节日的出库可比。`;
  if (v.state === "poor")
    return `近 ${track.months} 个月的月初推算与实际平均相差 ${pct(track.error)}，超过 ${L.maxErrorPct}% 的上限（照搬上月为 ${pct(track.copied)}）。`;
  return "能看出补货节奏的客户太少，回放不出可靠的记录。";
}
function landingBar(v, goalAmount) {
  const top = Math.max(goalAmount, v.landing + v.half, 1);
  const at = (x) => Math.max(0, Math.min(100, (x / top) * 100));
  const ready = v.state === "ready";
  return `<div class="landBar" aria-hidden="true"><i class="done" style="width:${at(v.shipped)}%"></i>${
    ready ? `<i class="due" style="width:${at(v.landing) - at(v.shipped)}%"></i>` : ""
  }${ready && v.half > 0 ? `<s style="left:${at(v.landing - v.half)}%;width:${at(v.landing + v.half) - at(v.landing - v.half)}%"></s>` : ""}${
    goalAmount ? `<b style="left:${at(goalAmount)}%"></b>` : ""
  }</div>`;
}
function landingOrders(v) {
  const ready = v.state === "ready";
  const group = S.landGroup ?? 0;
  const worth = (o) => (ready ? o.amount : o.size) ?? 0;
  const list = v.lines
    .filter((o) => (ready || o.due <= v.L.monthEnd) && (!group || (v.rows.get(o.salesId).ch === 1) === (group === 1)))
    .sort((a, b) => worth(b) - worth(a) || a.salesId - b.salesId);
  const shown = S.allLanding ? list : list.slice(0, 5);
  const when = (o) => (o.late > 0 ? `已晚 ${o.late} 天` : o.late === 0 ? "今天" : `还有 ${-o.late} 天`);
  const counted = (o) =>
    o.expected > 0
      ? `<b${o.chance < 0.5 ? ' class="neg"' : ""}>${money(o.expected)} 万</b><small>把握 ${Math.round(o.chance * 100)}%</small>`
      : '<b class="neg">未计入</b><small>超期这么久的单，过去没有在月底前到</small>';
  // Own markup, not gridTable: on a phone each order must stay two lines, not six.
  const head = ["客户", "负责人", "惯常下单日", "距惯常日", ready ? "预计金额" : "每单约", ...(ready ? ["计入落点"] : [])];
  const table = `<div class="landRows${ready ? "" : " plain"}" role="table"><div class="landRow landRowHead" role="row">${head.map((t) => `<span role="columnheader">${t}</span>`).join("")}</div>${shown.map((o) => {
    const r = v.rows.get(o.salesId);
    return `<div class="landRow" role="row"><span role="cell" class="who">${cmd(() => detail(r), esc(r.client), "link")}<small>${esc(chs[r.ch])}</small></span><span role="cell" class="owner">${esc(owners[r.p])}</span><span role="cell" class="usual">${monthDay(o.due)}<small>每 ${o.every} 天一单</small></span><span role="cell" class="gapDays">${when(o)}</span><span class="meta" aria-hidden="true">${esc(owners[r.p])} · 惯常 ${monthDay(o.due)} · ${when(o)}</span><span role="cell" class="worth">${money(worth(o))} 万${ready ? `<small>每单约 ${money(o.size)} 万</small>` : ""}</span>${ready ? `<span role="cell" class="counted">${counted(o)}</span>` : ""}</div>`;
  }).join("")}</div>`;
  const more = list.length > 5
    ? cmd(() => {
        S.allLanding = !S.allLanding;
        draw();
      }, S.allLanding ? "收起" : "查看全部 " + list.length + " 张", "quietLink", `aria-expanded="${!!S.allLanding}"`)
    : "";
  return `<div class="spread wrap landHead"><h3>${ready ? "谁的单决定这个月" : "按补货节奏，月底前该来的单"}</h3><div class="wrap">${seg("landGroup", ["全部", "经销商", "终端客户"])}${more}</div></div>${
    list.length ? table : '<p class="mut">' + (v.L.monthEnd === day ? "今天是本月最后一天，没有还在等的单。" : "月底前没有按节奏该来的单。") + "</p>"
  }`;
}
/** Manager and project-lead headline. "" when there is nothing to add (no landing block, or a quarter view). */
function landingPanel(rs) {
  const v = S.q === 0 ? landingFor(rs) : null;
  if (!v) return "";
  const g = target(rs), ready = v.state === "ready";
  const gap = g - v.landing;
  const figure = (label, value, note = "") =>
    `<div><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`;
  const done = g ? `目标的 ${pct(v.shipped, g)} · 时间进度 ${pct(pace())}` : "未设目标";
  const figures = ready
    ? figure("推算落点", fmtWan(v.landing / 10), v.half > 0 ? `区间 ${money(v.landing - v.half)}–${money(v.landing + v.half)} 万` : "本月已无待来的单") +
      figure("目标", g ? fmtWan(g / 10) : "未设", g ? `落点为目标的 ${pct(v.landing, g)}` : "") +
      (g ? figure(gap > 0 ? "缺口" : "超出目标", `<b class="${gap > 0 ? "neg" : "pos"}">${fmtWan(Math.abs(gap) / 10)}</b>`,
        gap > 0 ? "按落点算，月底还差这么多" : "按落点算") : "")
    : figure("推算落点", "暂不推算", "") +
      figure(amountLabel("本月已接单", "本月已出库"), fmtWan(v.shipped / 10), done) +
      (g ? figure("目标", fmtWan(g / 10), `还差 ${money(Math.max(0, g - v.shipped))} 万`) : "");
  const legend = ready
    ? `<span><i class="done"></i>${amountLabel("已接单", "已出库")} ${money(v.shipped)} 万<em>${done}</em></span><span><i class="due"></i>月底前预计 ${money(v.expected)} 万</span>${
        g && gap > 0 ? `<span><i class="gap"></i>缺口 ${money(gap)} 万</span>` : ""}`
    : `<span><i class="done"></i>${amountLabel("已接单", "已出库")} ${money(v.shipped)} 万</span>${g ? `<span><i class="gap"></i>距目标 ${money(Math.max(0, g - v.shipped))} 万</span>` : ""}`;
  const split = ready
    ? `<div class="landSplit">${v.split.map((x, i) =>
        `<span>${frontLabel[i]}<b>${money(x.shipped + x.expected)} 万</b><small>${amountLabel("已接单", "已出库")} ${money(x.shipped)} + 预计 ${money(x.expected)}</small></span>`).join("")}</div>`
    : "";
  const season = ready ? (v.L.seasonPct ?? []).find((p) => p) : 0;
  const first = caseScope(rs).filter((x) => x.type === 3 && !x.done && x.stage < 5);
  const notes = [
    ready
      ? `近 ${v.track.months} 个月月初推算与实际平均相差 <strong>${pct(v.track.error)}</strong>，照搬上月为 ${pct(v.track.copied)}。`
      : `<strong>暂不推算</strong> ${landingReason(v)}`,
    season ? `节日备货月，月底前的单已按上一年同一节日的幅度调整。` : "",
    v.short ? `${v.short} 户订单太少看不出节奏，未计入（近 3 个月月均 ${money(v.shortRecent)} 万）。` : "",
    first.length
      ? `终端新项目的首单不推算、不计入：${cmd(() => jump("终端新项目（首单前）", sortCases(first), "首单何时来由项目进度决定，不按节奏推算。"), "首单前 " + first.length + " 项", "link")}。`
      : "",
    access.meta.stale === true ? `数据源暂不可用，以上按 ${esc(access.meta.loadedAt)} 的数据推算。` : "",
  ].filter(Boolean);
  return `<section class="panel landing"><div class="spread wrap panelHead"><h2>本月落点${ready ? ' <span class="cap">推算</span>' : ""}</h2><small>${landingSource()}</small></div>
<div class="landFigures">${figures}</div>${landingBar(v, g)}<div class="landLegend">${legend}</div>${split}
<p class="ins">${notes.join(" ")}</p>${landingOrders(v)}</section>`;
}
/** 一线业务: own customers only. Usual date and size; no odds, no totals against anyone. */
function dueOrders(rs) {
  const L = access.landing;
  if (!L || !Array.isArray(L.orders)) return "";
  const rows = new Map(rs.map((r) => [r.id, r]));
  const list = L.orders
    .filter((o) => rows.has(o.salesId) && o.due <= L.monthEnd)
    .sort((a, b) => a.due.localeCompare(b.due) || b.size - a.size);
  const shown = S.allLanding ? list : list.slice(0, 4);
  const more = list.length > 4
    ? cmd(() => {
        S.allLanding = !S.allLanding;
        draw();
      }, S.allLanding ? "收起" : "全部 " + list.length + " 张", "quietLink", `aria-expanded="${!!S.allLanding}"`)
    : "";
  const body = shown.map((o) => {
    const r = rows.get(o.salesId);
    const when = o.late > 0 ? `<b class="neg">已晚 ${o.late} 天</b>` : o.late === 0 ? "今天" : `还有 ${-o.late} 天`;
    return cmd(
      () => openAccountFromHome(r),
      `<span><strong>${esc(r.client)}</strong><small>惯常 ${monthDay(o.due)} 前后下单 · ${when}</small></span><span class="dueSize">约 ${money(o.size)} 万</span>`,
      "dueLine",
    );
  }).join("");
  return `<section class="dueOrders"><div class="spread listTitle"><h2>月底前该来的单 <span>${list.length}</span></h2>${more}</div>${
    body || '<p class="mut">' + (L.monthEnd === day ? "今天是本月最后一天。" : "按补货节奏，月底前没有该来的单。") + "</p>"
  }<small class="dueNote">${list.length ? `合计约 ${money(sum(list, (o) => o.size))} 万。` : ""}按每个客户自己的下单节奏和近几次每单金额推算 · ${landingSource()}</small></section>`;
}
