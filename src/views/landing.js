// 本月落点: taken so far + what is still expected before month end.
// Every number comes from the snapshot's `landing` block (server/data/forecast.mjs)
// and the sales rows already on screen. The browser only adds up, and picks per
// channel the method whose own past record is better (docs/forecast.md).
// The block is month-only. Without `landing` the pages render as before.
const monthDay = (iso) => Number(iso.slice(5, 7)) + "/" + Number(iso.slice(8, 10));
const landingSource = () =>
  amountLabel("订单记录", "金蝶出库") + " · 截至 " + esc(access.landing.asOf ?? day);
const takenLabel = () => amountLabel("已接单", "已出库");

/**
 * Sums for the rows in view, 经销 and 终端 apart.
 * Per channel the landing is `rhythm` (customers' reorder rhythm) only where that method's
 * month-start forecasts of past months missed by less than copying the month before did;
 * otherwise `last` (last month's actual, the rest of the month at its daily average).
 * `state` is the server's, or "thin" / "poor" when this scope's own record is too short or too weak.
 */
function landingFor(rs) {
  const L = access.landing;
  if (!L || !Array.isArray(L.cells) || !rs.length) return null;
  const rows = new Map(rs.map((r) => [r.id, r]));
  const keys = new Set(rs.map((r) => r.area + "/" + r.p + "/" + r.ch));
  const cells = L.cells.filter((c) => keys.has(c.area + "/" + c.p + "/" + c.ch));
  const lines = (L.orders ?? []).filter((o) => rows.has(o.salesId));
  const judged = (L.replays ?? []).map((_, i) => i).filter((i) => L.judged?.[i] !== false);
  const left = 1 - pace();
  const split = [0, 1].map((g) => {
    const mine = (x) => (x.ch === 1) === !g;
    const own = cells.filter(mine);
    const at = (k, i) => sum(own, (c) => c[k]?.[i] ?? 0);
    const miss = (k) => sum(judged, (i) => Math.abs(at(k, i) - at("actual", i)));
    const actual = sum(judged, (i) => at("actual", i));
    const shipped = sum(rs.filter(mine), (r) => r.now[0]);
    const prev = sum(own, (c) => c.prev ?? 0);
    const record = actual > 0 ? { rhythm: miss("forecast") / actual, last: miss("last") / actual } : null;
    // The rule: the rhythm method is used only where its record beats copying last month.
    const method = record && judged.length >= L.minTrack && record.rhythm < record.last ? "rhythm" : "last";
    const expected = method === "rhythm" ? sum(own, (c) => c.expected ?? 0) : prev * left;
    return { shipped, prev, record, method, expected, at, early: method === "rhythm" ? sum(own, (c) => c.early ?? 0) : 0 };
  });
  const shipped = split[0].shipped + split[1].shipped;
  const expected = split[0].expected + split[1].expected;
  const prev = split[0].prev + split[1].prev;
  // Record of what the screen shows: each channel by the method used for it, summed, against the actual.
  let miss = 0, actual = 0;
  for (const i of judged) {
    const real = split[0].at("actual", i) + split[1].at("actual", i);
    miss += Math.abs(sum(split, (x) => x.at(x.method === "rhythm" ? "forecast" : "last", i)) - real);
    actual += real;
  }
  const track = actual > 0 ? { months: judged.length, error: miss / actual } : null;
  const state = L.state !== "ready" ? L.state
    : !track || track.months < L.minTrack ? "thin"
      : track.error * 100 > L.maxErrorPct ? "poor" : "ready";
  const landing = shipped + expected;
  // Month-start forecasts missed by `error` on average. Mid-month forecasts have no record, so the
  // band is not narrowed as the month goes on; it only cannot be wider than what is still open.
  const half = state === "ready" ? Math.min(track.error * landing, expected) : 0;
  return {
    L, rows, lines, split, shipped, expected, prev, landing, half, track, state,
    short: sum(cells, (c) => c.short ?? 0),
    shortRecent: sum(cells, (c) => c.shortRecent ?? 0),
  };
}
function landingReason(v) {
  const { L, track } = v;
  if (v.state === "short")
    return `出库历史只有 ${L.months} 个完整月。要先拿过去 ${L.minTrack} 个月逐月试算、和实际对过，才给落点，至少需要 ${L.needed} 个月，还差 ${Math.max(1, L.needed - L.months)} 个月。`;
  if (v.state === "festival") return `${esc(L.festival)}备货月，没有上一年同一节日的出库可比。`;
  if (v.state === "poor")
    return `过去 ${track.months} 个月的月初推算与实际平均相差 ${pct(track.error)}，超过 ${L.maxErrorPct}% 的上限，不拿来当落点。`;
  if (v.state === "thin")
    return `本范围能和实际对上的月份只有 ${track?.months ?? 0} 个，不足 ${L.minTrack} 个，不足以判断准不准。`;
  return "能看出补货节奏的客户太少，试算不出可靠的记录。";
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
/** Overdue first, then largest: what a manager can still move comes before what is merely big. */
const landingRank = (worth) => (a, b) => (b.late > 0) - (a.late > 0) || worth(b) - worth(a) || a.salesId - b.salesId;
function landingOrders(v) {
  const ready = v.state === "ready";
  const group = S.landGroup ?? 0;
  const worth = (o) => (ready ? o.amount : o.size) ?? 0;
  const alerts = new Set((access.signals ?? []).filter((s) => s.kind === "cliff").map((s) => s.salesId));
  const list = v.lines
    .filter((o) => !group || (v.rows.get(o.salesId).ch === 1) === (group === 1))
    .sort(landingRank(worth));
  const late = list.filter((o) => o.late > 0);
  const shown = S.allLanding ? list : list.slice(0, 5);
  const when = (o) => (o.late > 0 ? `<b class="neg">已晚 ${o.late} 天</b>` : o.late === 0 ? "今天" : `还有 ${-o.late} 天`);
  const odds = (o) => `<b${o.chance < 0.5 ? ' class="neg"' : ""}>${Math.round(o.chance * 100)}%</b>`;
  // Own markup, not gridTable: on a phone each order must stay two lines, not six.
  const head = ["客户", "负责人", "惯常下单日", "现在", ready ? "这一单约" : "每单约", ...(ready ? ["月底前到的把握"] : [])];
  const table = `<div class="landRows${ready ? "" : " plain"}" role="table"><div class="landRow landRowHead" role="row">${head.map((t) => `<span role="columnheader">${t}</span>`).join("")}</div>${shown.map((o) => {
    const r = v.rows.get(o.salesId);
    const alert = alerts.has(o.salesId) ? '<em class="landAlert">断崖预警</em>' : "";
    return `<div class="landRow" role="row"><span role="cell" class="who">${cmd(() => detail(r), esc(r.client), "link")}${alert}<small>${esc(chs[r.ch])}</small></span><span role="cell" class="owner">${esc(owners[r.p])}</span><span role="cell" class="usual">${monthDay(o.due)}<small>每 ${o.every} 天一单</small></span><span role="cell" class="gapDays">${when(o)}</span><span class="meta" aria-hidden="true">${esc(owners[r.p])} · 惯常 ${monthDay(o.due)} · ${when(o)}</span><span role="cell" class="worth">${money(worth(o))} 万${ready && Math.abs(o.amount - o.size) >= 0.05 ? `<small>平时每单 ${money(o.size)} 万</small>` : ""}</span>${ready ? `<span role="cell" class="counted">${odds(o)}</span>` : ""}</div>`;
  }).join("")}</div>`;
  const more = list.length > 5
    ? cmd(() => {
        S.allLanding = !S.allLanding;
        draw();
      }, S.allLanding ? "收起" : "查看全部 " + list.length + " 张", "quietLink", `aria-expanded="${!!S.allLanding}"`)
    : "";
  const lead = late.length
    ? `<b class="neg">${late.length} 张已过惯常日</b>，合计约 ${money(sum(late, worth))} 万，排在最前。`
    : list.length ? "没有已过惯常日的单。" : "";
  return `<div class="spread wrap landHead"><div><h3>月底前该来的单${list.length ? ` <span>${list.length}</span>` : ""}</h3><small>${lead}${ready ? "把握取自全体客户过去等到同样程度后的到货比例。" : ""}</small></div><div class="wrap">${seg("landGroup", ["全部", "经销商", "终端客户"])}${more}</div></div>${
    list.length ? table : '<p class="mut">' + (v.L.monthEnd === day ? "今天是本月最后一天，没有还在等的单。" : "按补货节奏，月底前没有该来的单。") + "</p>"
  }`;
}
/** Last month's actual for the rows in view, as a card beside the block: the anchor every reader checks a landing against. */
function landingLastMonth(rs) {
  const v = S.q === 0 ? landingFor(rs) : null;
  return v ? [["上月全月", v.prev > 0 ? fmtWan(v.prev / 10) : "暂无", amountLabel("订单记录", "金蝶出库") + "的实际数，供对照"]] : [];
}
/** Manager and project-lead headline. "" when there is nothing to add (no landing block, or a quarter view). */
function landingPanel(rs) {
  const v = S.q === 0 ? landingFor(rs) : null;
  if (!v) return "";
  const g = target(rs), ready = v.state === "ready";
  const gap = g - v.landing;
  const figure = (label, value, note = "") =>
    `<div><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`;
  const yoy = `同比 ${delta(total(rs), prev(rs))}`;
  const done = (g ? `目标的 ${pct(v.shipped, g)} · 时间进度 ${pct(pace())} · ` : "") + yoy;
  const closed = v.L.monthEnd === day;
  const figures = ready
    ? figure("推算落点", fmtWan(v.landing / 10), v.half > 0
        ? `过去月初推算平均偏差 ${pct(v.track.error)}，约 ±${money(v.half)} 万`
        : closed ? "本月最后一天" : "月底前已无预计") +
      figure("目标", g ? fmtWan(g / 10) : "未设", g ? `落点为目标的 ${pct(v.landing, g)}` : "") +
      (g ? figure(gap > 0 ? "缺口" : "超出目标", `<b class="${gap > 0 ? "neg" : "pos"}">${fmtWan(Math.abs(gap) / 10)}</b>`,
        gap > 0 ? (v.half >= gap ? "在偏差范围内，补不补得上还说不准" : "按落点算，月底还差这么多") : (v.half >= -gap ? "在偏差范围内，还不算稳" : "按落点算")) : "")
    : figure(amountLabel("本月已接单", "本月已出库"), fmtWan(v.shipped / 10), done) +
      figure("目标", g ? fmtWan(g / 10) : "未设", "") +
      (g ? figure("距目标", fmtWan(Math.max(0, g - v.shipped) / 10), "只按已有的数算，不含推算") : "");
  const legend = ready
    ? `<span><i class="done"></i>${takenLabel()} ${money(v.shipped)} 万<em>${done}</em></span><span><i class="due"></i>月底前预计 ${money(v.expected)} 万</span>${
        g && gap > 0 ? `<span><i class="gap"></i>缺口 ${money(gap)} 万</span>` : ""}`
    : `<span><i class="done"></i>${takenLabel()} ${money(v.shipped)} 万</span>${g ? `<span><i class="gap"></i>距目标 ${money(Math.max(0, g - v.shipped))} 万</span>` : ""}`;
  // Per channel: the figure, how it is made up, which method and the record that decided it.
  const why = (x) => {
    if (!x.record) return "没有可对照的记录，按上月";
    const both = `按节奏 ${pct(x.record.rhythm)}，照搬上月 ${pct(x.record.last)}`;
    return x.method === "rhythm"
      ? `按补货节奏推算 · 过去 ${v.track.months} 个月偏差：${both}`
      : `按上月实际 ${money(x.prev)} 万 · 过去 ${v.track.months} 个月偏差：${both}，节奏没有更准`;
  };
  const split = ready
    ? `<div class="landSplit">${v.split.map((x, i) =>
        `<div><span>${frontLabel[i]}</span><b>${money(x.shipped + x.expected)} 万</b><small>${takenLabel()} ${money(x.shipped)} + ${x.method === "rhythm" ? "预计" : "余下天数按上月日均"} ${money(x.expected)}</small><small>${why(x)}</small></div>`).join("")}</div>`
    : "";
  const season = ready ? (v.L.seasonPct ?? []).find((p) => p) : 0;
  const early = ready ? sum(v.split, (x) => x.early) : 0;
  const first = caseScope(rs).filter((x) => x.type === 3 && !x.done && x.stage < 5);
  const notes = [
    ready
      ? closed ? "" : "偏差是月初推算的记录；月中的推算没有记录可对照，范围不随日期收窄。"
      : `<strong>暂不推算</strong> ${landingReason(v)}`,
    season ? `节日备货月，月底前的单已按上一年同一节日的幅度调整。` : "",
    early >= 0.05 ? `惯常下单日在下月的客户，按提前下单的把握计入 ${money(early)} 万，不在下表。` : "",
    v.short ? `${v.short} 户订单太少看不出节奏，未计入（近 3 个月月均 ${money(v.shortRecent)} 万）。` : "",
    first.length
      ? `终端新项目的首单不推算、不计入：${cmd(() => jump("终端新项目（首单前）", sortCases(first), "首单何时来由项目进度决定，不按节奏推算。"), "首单前 " + first.length + " 项", "link")}。`
      : "",
    access.meta.stale === true ? `数据源暂不可用，以上按 ${esc(access.meta.loadedAt)} 的数据推算。` : "",
  ].filter(Boolean);
  return `<section class="panel landing"><div class="spread wrap panelHead"><h2>本月落点${ready ? ' <span class="cap">系统推算</span>' : ""}</h2><small>${landingSource()}</small></div>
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
