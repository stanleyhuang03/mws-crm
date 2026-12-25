"use strict";
const root = document.getElementById("mws");
let roles, owners, areas, prods, chs, day, goal, periods;
let year, month, dateNumber, shortDate, weekday, quarterLabel, monthRange,
  sampleMonths, samplePeriod;
// Product families of the purchase matrix, in the order of every per-family
// array (sales.familyPeriods…). Names come from master data, never from here.
let familyNames = [];

function useMeta(meta) {
  const required = [
    meta?.roles, meta?.staff, meta?.regions, meta?.products, meta?.channels,
    meta?.engineers, meta?.monthlyTargets, meta?.periods,
  ];
  if (
    required.some((a) => !Array.isArray(a) || !a.length) ||
    meta.periods.length < 2 ||
    meta.periods.some((p) => !p?.label || !Number.isFinite(p.elapsed) || !(p.days > 0)) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(meta.asOf) ||
    !Number.isFinite(Date.parse(meta.asOf)) ||
    !Number.isFinite(meta.policy?.keyAccountWan)
  ) throw Error("主数据缺失");

  ({ roles, staff: owners, regions: areas, products: prods, channels: chs,
    asOf: day, monthlyTargets: goal, periods } = meta);
  familyNames = Array.isArray(meta.families) ? meta.families.map(String) : [];
  [year, month, dateNumber] = day.split("-").map(Number);
  shortDate = `${month} 月 ${dateNumber} 日`;
  weekday = "星期" + "日一二三四五六"[new Date(day).getUTCDay()];
  quarterLabel = periods[1].label.replace(/^\d+ 年\s*/, "");
  monthRange = `${month} 月 1 日至 ${dateNumber} 日`;
  sampleMonths = range(5).map((i) =>
    new Date(Date.UTC(year, month - 5 + i, 1)).toISOString().slice(0, 7),
  );
  samplePeriod = Number(sampleMonths[0].slice(-2)) + " 至 " + month + " 月寄样";
}
const S = {
  role: 0,
  channel: 1,
  search: "",
  form: false,
  q: 0,
  person: 0,
  region: 0,
  kind: 0,
  tab: 0,
  mode: 0,
  limit: 5,
  detail: null,
  list: null,
  info: false,
  notice: "",
};
function feature(name) {
  return access.meta?.features?.[name] === true;
}
// A comparison counts only when history covers the whole period it is compared
// with (server/data/shipments.mjs); each period has its own flag.
// Last calendar year as a whole: 上年净额, 大客户 and 本年新增 depend on it.
const hasPriorCalendarYear = () => {
    const d = access.meta.dataQuality;
    return d?.priorYear !== false && d?.priorCalendarYear !== false;
  },
  historyNote = () => {
    const from = access.meta.dataQuality?.historyFrom;
    return (/^\d{4}-\d{2}$/.test(from) ? "出库历史自 " + Number(from.slice(0, 4)) + " 年 " + Number(from.slice(5)) + " 月起，" : "出库历史") +
      "未覆盖上一完整自然年";
  },
  // For a figure whose period is fixed (not the period on screen).
  baselineAt = (q, text) => hasPriorYear(q) ? text : "无基期";
// q: 0 month, 1 quarter; default: the period on screen. A missing quarter flag
// (demo, settings-only sources) follows priorYear.
const hasPriorYear = (q = S.q) => access.meta.dataQuality?.priorYear !== false && !(q && access.meta.dataQuality?.priorYearQuarter === false),
  baseline = (text) => hasPriorYear() ? text : "无基期",
  // A rate needs a positive base. Against a net-negative base (returns
  // exceeded sales) a percentage has the wrong sign, so none is shown.
  negativeBase = () => amountLabel("同期为负，不计同比", "同期净出库额为负，不计同比"),
  yearRate = (a, b, empty = amountLabel("同期无订单","同期无净出库")) =>
    baseline(b > 0 ? sign((a / b - 1) * 100) + "%" : b < 0 ? negativeBase() : empty);
// Rounded to 1e-6 so decimal inputs (e.g. 2.3 hours) never print as 11058.099999999995.
const sum = (rs, f) => Math.round(rs.reduce((a, r) => a + f(r), 0) * 1e6) / 1e6,
  range = (n) => Array.from({ length: n }, (_, i) => i),
  esc = (s) =>
    String(s ?? "暂无")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;"),
  num = (x) => (Number.isFinite(x) ? (Math.round(x * 10) / 10).toFixed(1) : "暂无"),
  sign = (x) => (x > 0 ? "+" : "") + num(x),
  pct = (a, b = 1) => (b ? num((a / b) * 100) + "%" : "暂无"),
  changeRate = (a, b) =>
    b < 0
      ? negativeBase()
      : !b
      ? amountLabel("同期无订单","同期无净出库")
      : `<b class="${a >= b ? "pos" : "neg"}">${sign((a / b - 1) * 100)}%</b>`,
  delta = (a, b) => baseline(changeRate(a, b)),
  money = (x) => num(x / 10);
// A source may leave any optional field out. Dates sort last when blank, and a
// figure is shown only when every input of it is known: 暂无, never a guess.
const known = (...xs) => xs.every(Number.isFinite),
  withUnit = (n, unit) => (known(n) ? n + unit : "暂无"),
  sumKnown = (rs, f) => (rs.every((r) => known(f(r))) ? sum(rs, f) : null),
  growthRate = (now, base) =>
    !known(now, base) ? "暂无" : base > 0 ? sign((now / base - 1) * 100) + "%" : "无基期",
  shareOf = (part, whole) => (known(part, whole) ? pct(part, whole) : "暂无"),
  blankLast = (n) => (known(n) ? n : Number.MAX_VALUE),
  byDue = (a, b) => (a.due || "9999").localeCompare(b.due || "9999"),
  dueText = (r) =>
    !r.due
      ? "暂无"
      : r.due.startsWith(String(year))
        ? r.due.slice(5).replace("-", "/")
        : r.due,
  productName = (i) => prods[i] ?? "暂无",
  // Days in the current stage: the recorded count, else the server's own count
  // from the last stage change. Supply cases have no stage to wait in.
  stageDays = (r) => (r.type % 2 ? (r.days ?? r.age) : undefined);
const isRD = () => S.role === 3,
  cur = (r) => r.now[S.q],
  pre = (r) => hasPriorYear() ? r.old[S.q] : null,
  total = (rs) => sum(rs, cur),
  prev = (rs) => hasPriorYear() ? sum(rs, pre) : null,
  mature = (r) => r.group < 4,
  overdue = (r) => !r.done && !!r.due && r.due < day;
function scope() {
  return (isRD() ? samples : sales).filter(
    (r) =>
      (S.track === 0 ||
        (S.track === 1 && r.ch === 1) ||
        (S.track === 2 && r.ch !== 1 && (!S.channel || S.channel === r.ch))) &&
      (S.role === 0
        ? r.p === S.person
        : S.role === 1
          ? r.area === S.region
          : true),
  );
}
const task = (r) =>
  isRD()
    ? !r.won
    : S.role === 0
      ? true
      : S.role === 1
        ? r.priority || r.owner === "区域经理"
        : (r.exec && cur(r) > 0) || r.owner === "项目负责人";
const people = (rs) => [...new Set(rs.map((r) => r.p))],
  target = (rs) =>
    S.channel ? 0 : sum(people(rs), (p) => goal[p]) * (S.q ? 3 : 1),
  pace = () => periods[S.q].elapsed / periods[S.q].days;
const actions = [],
  cmd = (fn, label, cls = "", attr = "") =>
    `<button type="button" class="${cls}" data-do="${actions.push(fn) - 1}" ${attr}>${label}</button>`;
const pill = (label, bad = false, good = false) =>
    `<span class="tag ${bad ? "bad" : good ? "ok" : ""}">${label}</span>`,
  stat = (r) =>
    r.done
      ? pill("已处理", false, true)
      : overdue(r)
        ? pill(
            "逾期 " +
              Math.round((Date.parse(day) - Date.parse(r.due)) / 86400000) +
              " 天",
            true,
          )
        : r.due === day
          ? pill("今日到期")
          : pill("待跟进");
function pick(key, labels, aria) {
  return `<label class="pick"><select aria-label="${aria}" data-set="${key}">${labels.map((l, i) => `<option value="${i}" ${S[key] === i ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
}
function seg(key, labels) {
  return `<div class="seg">${labels
    .map((l, i) =>
      cmd(
        () => {
          S[key] = i;
          S.limit = 5;
          draw();
        },
        l,
        S[key] === i ? "sel" : "",
        `aria-pressed="${S[key] === i}"`,
      ),
    )
    .join("")}</div>`;
}
function back() {
  Object.assign(S, {
    list: null,
    detail: null,
    info: false,
    limit: 5,
    tab: 0,
    notice: "",
  });
  draw();
}
function go(title, rs, desc = "", mode = "sales") {
  S.list = { title, rs, desc, mode };
  S.detail = null;
  S.limit = 10;
  S.notice = "";
  draw(true);
}
function detail(r) {
  S.detail = r;
  S.notice = "";
  draw(true);
}

const frontLabel = ["经销商", "终端客户"];
const symbols = {
  right: "M9 5l7 7-7 7",
  address:
    "M5 3h14a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H5zM3 7h3M3 12h3M3 17h3M15 9a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M8.5 17c0-4.5 8-4.5 8 0",
  tray: "M3 13l3-9h12l3 9v7H3zM3 13h6l1 3h4l1-3h6",
  chart: "M4 3v17h17M9 15V9m5 6V4m5 11v-4",
  funnel: "M3 4h18l-7 9v6l-4 2v-8z",
  shop: "M4 10v10h16V10 M3 9l2-6h14l2 6c0 4-6 4-6 0 0 4-6 4-6 0 0 4-6 4-6 0 M10 20v-5h4v5",
  people:
    "M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2 M12.5 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M17 4a3.5 3.5 0 0 1 0 7M18 14a5 5 0 0 1 4 5v2",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  late: "M12 7v6m0 3v.2M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0",
  now: "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2zM7 3v4m10-4v4M3 10h18M8 14h3v3H8z",
  future: "M12 7v5l4 2m5-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
  add: "M5 12h14M12 5v14",
  info: "M12 11v6m0-10v.2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6",
};
function icon(id) {
  return `<svg class="symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${symbols[id]}"/></svg>`;
}
function planShell(title, subtitle, body, actionHtml = "") {
  return `<section class="stackPanels"><header class="spread wrap pageHead"><div><h1>${title}</h1><small>${subtitle}</small></div>${actionHtml}</header>${body}</section>`;
}
function panel(title, body, asideHtml = "") {
  return `<section class="panel analysisPanel"><div class="spread wrap panelHead"><h2>${title}</h2>${asideHtml}</div>${body}</section>`;
}
function facts(entries) {
  return (
    '<div class="summaryFacts">' +
    entries
      .map(
        ([title, value, note]) =>
          `<div><span>${title}</span><strong>${value}</strong><small>${note ?? ""}</small></div>`,
      )
      .join("") +
    "</div>"
  );
}
function gridTable(headers, rows) {
  return (
    '<div class="dataScroll"><table class="dataSheet"><thead><tr>' +
    headers.map((t) => '<th scope="col">' + t + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (row) =>
          "<tr>" +
          row
            .map(
              (v, i) =>
                '<td data-column="' +
                esc(headers[i] || "") +
                '">' +
                (v ?? "暂无") +
                "</td>",
            )
            .join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table></div>" +
    (rows.length ? "" : '<div class="empty">暂无符合条件的记录</div>')
  );
}
function fmtWan(n) {
  return known(n) ? num(n) + " 万" : "暂无";
}
function openFlow(name, { customer, task } = {}) {
  const { flows, flowHosts } = access.meta;
  if (flows?.[name]?.via === "server") {
    const href = "/crm/flow?name=" + encodeURIComponent(name) +
      (customer == null ? "" : "&customer=" + encodeURIComponent(customer)) +
      (task == null ? "" : "&task=" + encodeURIComponent(task));
    return `<a class="link flowLink" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(name)} ↗</a>`;
  }
  let url = null;
  try {
    url = new URL(flows?.[name]?.url);
  } catch {}
  if (url?.protocol === "https:" && Array.isArray(flowHosts) && flowHosts.includes(url.hostname))
    return `<a class="link flowLink" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(name)} ↗</a>`;

  return cmd(
    () => {
      S.flow = name;
      draw();
      root.querySelector("#originFlow")?.showModal();
    },
    esc(name) + " ↗",
    "link flowLink",
  );
}
// Entries shown only where the flow is registered: no button that leads nowhere.
function flowLinks(names, target) {
  return names.filter((name) => access.meta.flows?.[name]).map((name) => openFlow(name, target)).join("");
}
function flowInfo() {
  return S.flow
    ? `<dialog id="originFlow" aria-label="流程说明"><h2>${esc(S.flow)}</h2><p>流程尚未接入，请在原表单或审批中办理。</p>${cmd(
        () => {
          S.flow = null;
          root.querySelector("#originFlow")?.close();
        },
        "关闭",
        "act mainbtn",
      )}</dialog>`
    : "";
}
const freshPage = () => ({
  catalogId: null,
  page: "home",
  focusItem: null,
  grade: 0,
  bySize: false,
  todayOnly: false,
  riskOnly: false,
  allSignals: false,
  allBets: false,
  expandSales: false,
  showGrid: false,
  xMode: 0,
  xCell: null,
  xFilter: 0,
  xPage: 0,
  gQuad: null,
  gView: 0,
  gOwner: null,
  gFamily: null,
  gLimit: 10,
  cmProduct: null,
  cmFilter: null,
  growthFilter: "",
  sourceFilter: "",
  plan: null,
  accountOrigin: null,
  phase: null,
  deal: null,
  slice: null,
  dimension: 0,
  bucket: 0,
  ticket: null,
  flow: null,
  detail: null,
  list: null,
  info: false,
  search: "",
  queue: 0,
  notice: "",
  kind: 0,
  q: 0,
});
function openPage(page, track = S.track, plan = null) {
  Object.assign(S, freshPage(), {
    page,
    track,
    plan,
    q: page === "growth" ? S.q : 0,
    channel: track === 1 ? 1 : 0,
  });
  draw(true);
}
function salesPage() {
  if (S.deal != null) return funnelPage();
  switch (pageAvailable(S.page) ? S.page : "home") {
    case "plans":
      return customerPage();
    case "inbox":
      return inboxPage();
    case "analysis":
      return channelAnalytics();
    case "funnel":
      return funnelPage();
    case "new":
      return planShell(
        "新商开发",
        "接洽、铺货、动销与二购",
        newDealers(),
        openFlow("初次拜访登记"),
      );
    default:
      return frontPage();
  }
}
function newDealers() {
  const rows = mine().filter((x) => x.type === 1);
  return (
    facts([
      [
        "候选经销商",
        rows.filter((x) => x.stage < 3).length + " 家",
        "筛选、核查与首批洽谈",
      ],
      [
        "首批后待二购",
        rows.filter((x) => x.stage >= 3 && x.stage < 6).length + " 家",
        "跟进铺货与动销",
      ],
      [
        "已二购",
        rows.filter((x) => x.stage === 6).length + " 家",
        "转入存量经营",
      ],
    ]) +
    panel(
      "开发进度",
      gridTable(
        ["经销商", "推广产品", "当前阶段", "铺货网点", "下一步", "跟进日期"],
        sortCases(rows).map((x) => [
          cmd(() => detail(x), esc(x.client), "link"),
          esc(prods[x.product]),
          phase(x),
          x.stage < 3 ? "尚未铺货" : Number.isFinite(x.stores) && Number.isFinite(x.launch) ? x.stores + " / " + x.launch : "暂无",
          typeof dealerHint === "function" ? dealerHint(x, {firstOrder: 3, repeat: 6}) : advice(x),
          x.due,
        ]),
      ),
    )
  );
}
function shell() {
  const my = S.role === 0,
    d = S.track === 1;
  const menus = [
    ["home", "now", "工作重点"],
    ["plans", "address", "我的客户"],
    ["analysis", "chart", "经营分析"],
    d ? ["new", "shop", "新商开发"] : ["funnel", "funnel", "商机漏斗"],
  ];
  const management = [
    ...(S.role !== 3 ? [["growth", "chart", "增长分析"]] : []),
    ...(S.role !== 1 ? [["commercial", "funnel", "新品商业化"]] : []),
  ];
  const activePage = S.deal != null && my ? "funnel" : S.page;
  const pages = (my ? menus : management).filter(([page]) => pageAvailable(page)).map(([page, id, label]) =>
    cmd(
      () => openPage(page, my ? S.track : 0),
      icon(id) + label,
      activePage === page ? "current" : "",
      activePage === page ? 'aria-current="page"' : "",
    ),
  ).join("");
  const owner = my ? owners[S.person] : S.role === 1 ? areas[S.region] + "大区" :
    S.role === 2 ? "产品经营" : "研发项目";
  const role = access.preview
    ? pick("role", roles, "切换岗位")
    : "<small>" + esc(roles[S.role]) + "</small>";
  const count = my ? inboxCount() : 0;
  const inboxSummary = Number.isFinite(count) ? count + " 项待处理" : "暂无数据";
  const inbox = my && pageAvailable("inbox") ? cmd(
    () => openPage("inbox"),
    icon("tray") + '<span>待办事项</span>' + (count ? "<b>" + count + "</b>" : ""),
    "inboxNav" + (S.page === "inbox" ? " current" : ""),
    'aria-label="待办事项，' + inboxSummary + '"' + (S.page === "inbox" ? ' aria-current="page"' : ""),
  ) : "";
  const rules = my ? "" : cmd(
    () => {
      S.info = !S.info;
      draw(true);
    },
    icon("info") + (S.info ? "收起口径" : "指标口径"),
    "rulesToggle",
    'aria-expanded="' + Boolean(S.info) + '"',
  );
  return `<aside class="rail ${my ? "fieldRail" : "managerRail"}" aria-label="工作台导航">
    <div class="role">
      <div class="identity">
        <span class="portrait" aria-hidden="true">${esc(owner?.[0] || roles[S.role][0])}</span>
        <div><strong>${esc(owner || roles[S.role])}</strong>${role}</div>
      </div>
      <div class="railTools">
        <div class="spaceSlot">${typeof spaceControl === "function" ? spaceControl() : ""}</div>
        <div class="guideSlot">${typeof guideControl === "function" ? guideControl() : ""}</div>
      </div>
      ${inbox}
    </div>
    <div class="railSection channels">${navTracks()}</div>
    <div class="railSection navigation">
      <nav class="pageMenu" aria-label="${my ? "业务页面" : "专题分析"}">${pages}</nav>
      ${rules}
    </div>
    <div class="railBottom"><span>数据日期</span><time datetime="${day}">${day.replaceAll("-", ".")}</time></div>
  </aside>`;
}
