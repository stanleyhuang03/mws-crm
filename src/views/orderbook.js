// 客户详情的默认主体：没有年度计划等更完整的资料时，只用出库（或订单）月汇总
// 说明这位客户：最近一次、惯常节奏、近几个月按产品、买过后停购、本月与常月。
// 数字全部来自 r.orderBook（server/data/orderbook.mjs）；唯一的估算是惯常间隔，
// 界面标「推算」。没有 orderBook（演示数据、未接出库）时不渲染。
const bookSource = () => amountLabel("金蝶销售订单", "金蝶出库") + " · 截至 " + day;
const bookOrder = () => amountLabel("订单", "出库");
const bookMonth = (ym) => Number(ym.slice(5)) + " 月";
const bookDate = (iso) =>
  (iso.startsWith(String(year)) ? "" : Number(iso.slice(0, 4)) + " 年 ") +
  Number(iso.slice(5, 7)) + " 月 " + Number(iso.slice(8)) + " 日";
// 千元 → 万元。没有发生额写「—」；不足 0.1 万写「<0.1」，不显示成 0.0。
function bookWan(qian) {
  if (!qian) return '<span class="none">—</span>';
  const wan = qian / 10;
  if (wan > 0 && wan < 0.05) return "&lt;0.1";
  return Math.abs(wan) >= 1000 ? String(Math.round(wan)) : num(wan);
}
function orderBookFacts(r) {
  const b = r.orderBook,
    tiles = [];
  if (b.lastDate) {
    const days = Math.round((Date.parse(day) - Date.parse(b.lastDate)) / 86400000);
    tiles.push([
      amountLabel("最近下单", "最近出库"),
      bookDate(b.lastDate),
      days > 0 ? "距今 " + days + " 天" : "今天",
    ]);
  }
  if (Number.isFinite(b.rhythmDays))
    tiles.push(["惯常节奏", "约 " + b.rhythmDays + " 天一单", "推算 · 月汇总中 " + b.rhythmOrders + " 笔的间隔中位数"]);
  const now = b.totals.at(-1),
    elapsed = "时间进度 " + pct(periods[0].elapsed, periods[0].days);
  tiles.push([
    amountLabel("本月至今", "本月净出库至今"),
    fmtWan(now / 10),
    (now ? "" : "本月还没有" + bookOrder() + " · ") +
      (b.usual
        ? "常月 " + fmtWan(b.usual.amount / 10) + (now && b.usual.amount > 0 ? " 的 " + pct(now, b.usual.amount) : "") + " · " + elapsed
        : elapsed),
  ]);
  if (hasPriorYear())
    tiles.push([amountLabel("订单同比", "净出库额同比"), delta(r.now[0], r.old?.[0]), "去年同期 " + fmtWan(r.old?.[0] / 10)]);
  return facts(tiles);
}
function orderBookTable(b) {
  const last = b.months.length - 1;
  const head = b.months.map((m, i) => (i === last ? bookMonth(m) + "至 " + dateNumber + " 日" : bookMonth(m)));
  const line = (label, amounts, cls = "") =>
    `<tr class="${cls}"><th scope="row">${label}</th>` +
    amounts.map((v, i) => `<td data-m="${bookMonth(b.months[i])}"${i === last ? ' class="now"' : ""}>${bookWan(v)}</td>`).join("") +
    `<td class="sum" data-m="合计">${bookWan(sum(amounts, (v) => v))}</td></tr>`;
  return (
    `<div class="bookScroll"><table class="bookTable" style="--n:${b.months.length}"><thead><tr><th scope="col">产品</th>` +
    head.map((h, i) => `<th scope="col"${i === last ? ' class="now"' : ""}>${h}</th>`).join("") +
    '<th scope="col">合计</th></tr></thead><tbody>' +
    b.rows.map((row) => line(esc(row.name), row.amounts)).join("") +
    (b.rest ? line("其余 " + b.rest.count + " 个产品", b.rest.amounts, "rest") : "") +
    "</tbody>" +
    (b.rows.length > 1 ? "<tfoot>" + line("合计", b.totals, "all") + "</tfoot>" : "") +
    "</table></div>"
  );
}
function orderBookPanels(r) {
  const b = r.orderBook;
  if (!b?.months?.length || !Array.isArray(b.rows) || !Array.isArray(b.totals)) return "";
  const n = b.months.length,
    first = b.months[0],
    source = "<small>" + bookSource() + "</small>";
  const since = n < 6
    ? "数据自 " + Number(first.slice(0, 4)) + " 年 " + bookMonth(first) + "起，更早的月份没有记录。"
    : "";
  if (!b.rows.length)
    return panel(
      "近 " + n + " 个月" + bookOrder(),
      '<p class="mut">近 ' + n + " 个月没有" + bookOrder() + "记录。" + since + "</p>",
      source,
    );
  const notes =
    month + " 月为 1 日至 " + dateNumber + " 日。「—」表示当月没有" + bookOrder() + "。" + since +
    (b.usual ? "常月指近 " + b.usual.months + " 个完整月的月合计中位数。" : "");
  const stopped = b.stopped?.length
    ? panel(
        "买过后停购",
        '<ul class="bookStopped">' +
          b.stopped
            .map(
              (s) =>
                "<li><strong>" + esc(s.name) + "</strong><span>最后一次 " +
                (s.lastMonth.startsWith(String(year)) ? "" : Number(s.lastMonth.slice(0, 4)) + " 年 ") + bookMonth(s.lastMonth) +
                " · 此前买过 " + s.months + " 个月，月均 " + fmtWan(s.amount / 10) + "</span></li>",
            )
            .join("") +
          "</ul>" + '<p class="mut">此前至少 2 个月买过、最近 3 个月没有再买，最多回看 12 个月。系统不推断原因。</p>',
        source,
      )
    : "";
  return (
    panel("近 " + n + " 个月" + bookOrder() + " · 按产品", orderBookTable(b) + '<p class="mut">' + notes + "</p>", "<small>万元 · " + bookSource() + "</small>") +
    stopped
  );
}
function orderBookPage(r, more) {
  return planShell(
    esc(r.client),
    tierBadge(r) + "　" + chs[r.ch] + " · " + esc(owners[r.p]),
    accountNext(r) + orderBookFacts(r) + orderBookPanels(r) + more,
    accountNavigation(r),
  );
}
