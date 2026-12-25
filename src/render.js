const canMove = () =>
  typeof matchMedia === "function" &&
  matchMedia("(prefers-reduced-motion: no-preference)").matches;
function measure() {
  if (!canMove() || !root.firstElementChild) return null;
  const bars = new Map();
  for (const node of root.querySelectorAll(".rank,.phase,.use,.cohort")) {
    const key = node.firstElementChild.textContent;
    bars.set(
      key,
      Array.from(
        node.querySelectorAll(".meter i"),
        (i) => i.getBoundingClientRect().width,
      ),
    );
  }
  const tab = root.querySelector(".channelNav .current");
  return { bars, tab: tab?.getBoundingClientRect(), title: tab?.textContent };
}
function moveChanges(old) {
  if (!old || !canMove()) return;
  const opts = { duration: 220, easing: "cubic-bezier(.22,.7,.2,1)" };
  const line = root.querySelector(".channelNav .current");
  if (old.tab && line && old.title !== line.textContent) {
    const rect = line.getBoundingClientRect();
    line.animate?.(
      [{ backgroundPosition: "0% 0%", opacity: 0.7 }, { opacity: 1 }],
      opts,
    );
  }
  for (const node of root.querySelectorAll(".rank,.phase,.use,.cohort")) {
    const previous = old.bars.get(node.firstElementChild.textContent);
    if (!previous) continue;
    node.querySelectorAll(".meter i").forEach((i, k) => {
      const start = previous[k],
        end = i.getBoundingClientRect().width;
      if (Number.isFinite(start) && Math.abs(start - end) > 1)
        i.animate?.([{ width: start + "px" }, { width: end + "px" }], opts);
    });
  }
  const notice = root.querySelector("[role=status]");
  notice?.animate?.(
    [
      { transform: "translateY(-4px)", opacity: 0.7 },
      { transform: "none", opacity: 1 },
    ],
    opts,
  );
}
// Replacing the whole tree can make some engines (iOS WebKit) clamp the scroll
// position to the top. An in-place redraw puts every scroller back where it was.
function scrollState() {
  const kept = [];
  for (
    let node = root.parentElement;
    node;
    node = node.parentElement
  )
    if (node.scrollTop > 0) kept.push([node, node.scrollTop]);
  const page = document.scrollingElement;
  if (page && page.scrollTop > 0 && !kept.some(([n]) => n === page))
    kept.push([page, page.scrollTop]);
  return kept;
}
function draw(scroll = false) {
  if (unmountCatalog) {
    unmountCatalog();
    unmountCatalog = null;
  }
  const old = measure();
  const kept = scroll ? [] : scrollState();
  actions.length = 0;
  S.searchStart = null;
  const rs = scope(),
    rd = isRD(),
    title = ["我的工作台", "区域经营概览", "产品经营概览", "研发项目组合"][
      S.role
    ];
  const heading = `<div class="spread lead"><h1>${S.track ? routes[S.track] : title}</h1><div class="wrap">${S.role === 1 && access.preview ? pick("region", areas.map((a) => a + "大区"), "大区") : S.role === 0 ? owners[S.person] : ""}${S.track === 2 ? terminalPick() : ""}${rd ? "<small>" + samplePeriod + "</small>" : pick("q", periods.map((p) => p.label), "期间")}</div></div>`;
  let content =
    S.catalogId != null
      ? catalogScreen()
      : S.focusItem && feature("betRanking")
        ? resourceDetail(S.focusItem)
        : S.detail
          ? S.detail.type != null
            ? caseDetail(S.detail)
            : detailView(S.detail)
          : S.list?.mode === "cases"
            ? '<div class="panel lines"><div class="tabletop"><h2>' +
              esc(S.list.title) +
              "</h2><small>" +
              esc(S.list.desc) +
              "</small></div>" +
              caseRows(S.list.rs) +
              "</div>"
            : S.list
              ? `${S.list.desc ? `<div class="ins">${esc(S.list.desc)}</div>` : ""}${table(S.list.rs, S.list.mode)}`
              : S.role === 0
                ? salesPage()
                : S.page === "growth"
                  ? growthPage(rs)
                  : S.page === "commercial"
                    ? commercialPage()
                    : heading +
                      (rd ? rdReplies(rs) : "") +
                      (S.track
                        ? rd
                          ? rdFocus(rs) + rdView(rs) + table(rs, "action", true)
                          : channelView(rs)
                        : rd
                          ? overview(rs) +
                            rdView(rs) +
                            table(rs, "action", true)
                          : managerFocus(rs));
  const stale = access.meta.stale === true
    ? `<small role="status">数据源暂不可用，显示的是 ${esc(access.meta.loadedAt)} 的数据</small>`
    : "";
  const waiting = access.meta.dataQuality?.unassigned;
  const unassigned = waiting > 0
    ? `<small role="status">有 ${waiting} 个客户没有有效的业务员（未填写，或已不在员工表中），暂列为「未分配」，不计入任何个人；客户表填了区域的仍计入所在区域，没填的不计入任何区域。请数据负责人在客户表中重新指定业务员。</small>`
    : "";
  const lost = access.meta.dataQuality?.dropped ?? {};
  const droppedRows = [["engagements", "商机"], ["samples", "样品"]]
    .filter(([table]) => lost[table] > 0).map(([table, name]) => `${name} ${lost[table]} 条`).join("、");
  const dropped = droppedRows
    ? `<small role="status">源表中有记录因填写不完整或无法对应客户而未显示：${droppedRows}。请数据负责人核对。</small>`
    : access.meta.dataQuality?.partial === true
      ? `<small role="status">部分数据未能读取，这里显示的可能不完整；已显示的内容不受影响。</small>`
      : "";
  root.innerHTML = `<div class="workspace">${shell()}<main class="content ${S.role === 0 ? "desk" : ""}">${stale}${unassigned}${dropped}${S.catalogId == null && S.info ? guideBox() : ""}${
    S.catalogId == null && (S.detail || S.list)
      ? `<div class="wrap">${cmd(
          () => {
            if (S.detail && S.list) {
              S.detail = null;
              S.notice = "";
              draw(true);
            } else {
              S.detail = null;
              S.list = null;
              S.notice = "";
              S.limit = 5;
              draw(true);
            }
          },
          S.detail && S.list ? "返回列表" : S.role ? "返回看板" : "返回列表",
          "act",
        )}<small>${roles[S.role]}　/　${S.track === 2 && S.channel === 0 ? "全部终端" : chs[S.channel]}</small></div>`
      : ""
  }${S.notice ? `<div class="ins" role="status">${esc(S.notice)}</div>` : ""}${content}<div class="spread foot"><span class="liveDemo">${root.dataset.space?.endsWith("test") ? "测试空间 · 不影响正式数据" : access.preview ? "只读演示" : "数据截至 " + day}</span><div class="row">${cmd(() => switchContext(root.dataset.space,S.role), "刷新数据", "link")}${access.preview ? "" : cmd(logout, "退出", "mut")}</div></div>${flowInfo()}</main></div>`;
  if (S.catalogId != null) showCatalog();
  if (observer) observer.disconnect();
  const plot = root.querySelector(".plot");
  if (plot) bindTrend(plot, trendData(rs));
  moveChanges(old);
  if (scroll && root.getBoundingClientRect().top < 0)
    root.scrollIntoView({ block: "start", behavior: "instant" });
  for (const [node, top] of kept) if (node.scrollTop !== top) node.scrollTop = top;
}
root.addEventListener("click", (e) => {
  let btn = e.target.closest("button[data-do]");
  if (btn) actions[+btn.dataset.do]?.();
});
root.addEventListener("change", (e) => {
  if(e.target.dataset.space){switchContext(e.target.value,S.role);return}
  const k = e.target.dataset.set;
  if (k === "role") {
    loadRole(+e.target.value);
    return;
  }
  if (k) {
    Object.assign(S, {
      allBets: false,
      gOwner: null,
      gFamily: null,
      gLimit: 10,
      xPage: 0,
      xCell: null,
    });
    S.search = "";
    S[k] = +e.target.value;
    if (k === "scopeChannel") {
      S.channel = S.scopeChannel;
      S.track = Math.min(2, S.channel);
    }
    S.queue = 0;
    S.limit = 5;
    S.tab = 0;
    S.notice = "";
    draw();
  }
});
let observer;
function bindTrend(el, data) {
  const { values: a, prior: b, plan: p, labels } = data,
    n = a.length;
  let selected = n - 1;
  function paint() {
    let w = el.clientWidth,
      h = el.clientHeight;
    if (!w || !h) return;
    let raw = Math.max(...a, ...(b || []), ...(p || []), 1) / 4,
      m = 10 ** Math.floor(Math.log10(raw)),
      step =
        m *
        [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10].find(
          (v) => v * m >= raw,
        ),
      left =
        12 +
        Math.max(
          ...[1, 2, 3, 4].map(
            (j) => String(+(j * step).toFixed(2)).length * 7.5,
          ),
        ),
      right = w - 9,
      base = h - 29,
      dx = (right - left) / (n - 1),
      x = (k) => left + k * dx,
      y = (v) => base - ((base - 12) * v) / (step * 4);
    function curve(arr) {
      let yy = arr.map(y),
        s = yy.slice(1).map((v, j) => v - yy[j]),
        t = yy.map((v, j) => {
          let u = s[j - 1],
            z = s[j];
          return !j
            ? z
            : j === n - 1
              ? u
              : u * z <= 0
                ? 0
                : (2 * u * z) / (u + z);
        }),
        r = "M" + left + " " + yy[0];
      for (let j = 1; j < n; j++)
        r +=
          "C" +
          (x(j - 1) + dx / 3) +
          " " +
          (yy[j - 1] + t[j - 1] / 3) +
          " " +
          (x(j) - dx / 3) +
          " " +
          (yy[j] - t[j] / 3) +
          " " +
          x(j) +
          " " +
          yy[j];
      return r;
    }
    const path = (d, c, sw = 1, dash = "none") =>
        `<path d="${d}" fill="none" stroke="var(--${c})" stroke-width="${sw}" stroke-dasharray="${dash}" stroke-linecap="round"/>`,
      dot = (i, v, c) =>
        `<circle cx="${x(i)}" cy="${y(v)}" r="4.7" fill="var(--${c})" stroke="var(--paper)" stroke-width="2"/>`;
    let out = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="本期${b ? "与去年同期" : ""}${amountLabel("订单趋势","净出库趋势")}（万元）"><defs><linearGradient id="mwsFade" x1="0" y1="0" x2="0" y2="1"><stop stop-color="var(--line)" stop-opacity=".2"/><stop offset="1" stop-color="var(--line)" stop-opacity=".015"/></linearGradient></defs><g fill="var(--mut)" font-size="12">`;
    for (let j = 0; j <= 4; j++) {
      let v = j * step;
      out +=
        path(`M${left} ${y(v)}H${right}`, "edge", 1, j ? "3 4" : "none") +
        `<text x="${left - 9}" y="${y(v) + 4}" text-anchor="end">${+v.toFixed(2)}</text>`;
    }
    const count = Math.min(
      n,
      Math.max(2, 1 + Math.floor((n - 1) / Math.max(1, Math.ceil(58 / dx)))),
    );
    for (let j = 0; j < count; j++) {
      let k = Math.round((j * (n - 1)) / (count - 1));
      out += `<text x="${x(k)}" y="${h - 6}" text-anchor="${!j ? "start" : j === count - 1 ? "end" : "middle"}">${labels[k]}</text>`;
    }
    let line = curve(a);
    el.innerHTML =
      out +
      `</g><path d="${line}L${right} ${base}H${left}Z" fill="url(#mwsFade)"/>` +
      (b ? path(curve(b), "prev", 2) : "") +
      (p ? path(curve(p), "gold", 1.8, "5 5") : "") +
      path(line, "line", 2.8) +
      dot(n - 1, a[n - 1], "line") +
      '<g class="mark"></g></svg><div class="hint" hidden></div><input class="slider" type="range" min="0" max="' +
      (n - 1) +
      '" value="' +
      selected +
      '" aria-label="' + amountLabel("查看各日期订单额","查看各日期净出库额") + '">';
    const tip = el.querySelector(".hint"),
      mark = el.querySelector(".mark"),
      slider = el.querySelector(".slider");
    function hide() {
      tip.hidden = true;
      mark.innerHTML = "";
    }
    function show(k) {
      let i = (selected = Math.min(n - 1, Math.max(0, k))),
        xx = x(i);
      slider.value = i;
      mark.innerHTML =
        path(`M${xx} 9V${base}`, "prev", 1, "3 3") +
        (p ? dot(i, p[i], "gold") : "") +
        (b ? dot(i, b[i], "prev") : "") +
        dot(i, a[i], "line");
      let row = (t, v, c) =>
        `<div class="spread"><span>${t}</span><b style="color:var(--${c})">${num(v[i])}</b></div>`;
      tip.innerHTML =
        `<b>${labels[i]}</b>　万元` +
        row("本期", a, "ac") +
        (b ? row("去年同期", b, "mut") : "") +
        (p ? row("目标进度", p, "amber") : "");
      tip.hidden = false;
      tip.style.left =
        Math.max(
          0,
          xx + tip.offsetWidth + 14 < w ? xx + 14 : xx - tip.offsetWidth - 14,
        ) + "px";
      slider.setAttribute("aria-valuetext", tip.innerText);
    }
    el.onpointerdown = el.onpointermove = (e) =>
      show(
        Math.round((e.clientX - el.getBoundingClientRect().left - left) / dx),
      );
    el.onpointerleave = (e) => {
      if (e.pointerType !== "touch") hide();
    };
    el.onpointercancel = slider.onblur = hide;
    slider.onfocus = () => show(selected);
    slider.oninput = () => show(+slider.value);
    slider.onkeydown = (e) => {
      if (e.key === "Escape") hide();
    };
  }
  paint();
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(paint);
    observer.observe(el);
  }
}

let access = {},
  sales = [],
  samples = [],
  portfolio = [];
