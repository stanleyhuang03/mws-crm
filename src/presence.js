// Which optional sources the server says this dataset has (meta.has, built by
// server/data/presence.mjs from the whole dataset). The browser never infers
// absence from an empty array: "none in my book today" still renders, "the
// source does not exist" renders nothing. The demo sends no meta.has, which
// means every source is present.
const present = (name) => access.meta?.has?.[name] !== false;
// The inbox lists follow-up tasks; a customer-level next step counts only
// where the inbox knows how to list it.
const inboxSource = () =>
  present("caseTasks") || (present("customerTasks") && typeof visitFollowUp === "function");
// Pages that exist only when their source does. A hidden page has no menu item.
function pageAvailable(page, track = S.track) {
  switch (page) {
    case "inbox":
      return inboxSource();
    case "analysis":
      return present("families") || present(track === 1 ? "dealerPlans" : "terminalUsage");
    case "new":
      // Also where a rep registers a new dealer (初次拜访登记): with that flow
      // connected the page stays, or the first new dealer could never be filed.
      return present("dealerDev") || Boolean(access.meta?.flows?.["初次拜访登记"]);
    case "funnel":
      return present("projects");
    case "growth":
      return present("families") && present("customerTargets");
    case "commercial":
      return present("sampleOrders");
    default:
      return true;
  }
}
// Board tiles and detail rows, by title -> the source each one is computed from.
const tileSource = {
  价格实现率: "price",
  补货偏晚客户: "interval",
  需优先补货: "dealerStock",
  库存积压: "dealerStock",
  用量下降: "terminalUsage",
  累计研发投入: "sampleHours",
};
const rowSource = { 指导价: "price", 成交价: "price", 价格偏差: "price", 累计工时: "sampleHours" };
// 补货偏晚客户 has a second source: without an interval field it counts the
// server's replenish prompts (salesView), which come from the shipment record.
const tileHidden = (title) =>
  Object.hasOwn(tileSource, title) && !present(tileSource[title]) &&
  !(title === "补货偏晚客户" && Array.isArray(access.signals));
const rowHidden = (label) => Object.hasOwn(rowSource, label) && !present(rowSource[label]);
// The rep's own tiles (我的数据), by position: [dealer track, terminal track].
const kpiSource = [null, null, ["dealerStock", "terminalUsage"], ["dealerDev", "projects"], ["stageDays", "production"]];
const kpiHidden = (i, dealer) => !!kpiSource[i] && !present(kpiSource[i][dealer ? 0 : 1]);
// 研发总监的渠道对比，没有工时来源时只按试样项数和转化率比较。
function rdChannelSplit(rs) {
  const routesHtml = `<div class="pair">${[0, 1]
    .map((i) => {
      const a = rs.filter((r) => kind(r) === i),
        full = a.filter(mature);
      return cmd(
        () => chooseTrack(i + 1),
        `<span class="spread"><strong>${i ? "终端客户" : "经销商"}</strong><span class="entry">${i ? "查看项目" : "查看渠道"}</span></span><span class="spread wrap"><span class="amt">${a.length} 项</span><span class="mut">试样项数占比 ${pct(a.length, rs.length)}</span></span><span class="summaryLine"><span>重点</span>${i ? "客户应用验证与定制试产" : "标准品试销与下游反馈"}</span><span class="summaryLine"><span>转化</span>前四个月 ${full.length} 项 · 转化率 ${pct(full.filter((r) => r.won).length, full.length)}</span>`,
        "route " + (i ? "greenroute" : ""),
      );
    })
    .join("")}</div>`;
  return boardFold("rdChannels", "经销商和终端客户对比", routesHtml);
}
