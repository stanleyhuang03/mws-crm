// Order figures derived from 金蝶 order or shipment aggregates (Shipment, types.mjs).
// Pure, O(shipments + customers): shipments are bucketed once by customer.
//
// Comparison basis (折算口径): the current month and quarter are
// month-to-date / quarter-to-date, because aggregates only contain orders up
// to asOf. A monthly aggregate cannot be cut at day level, so the prior-year
// baseline is prorated to the same elapsed share: the prior-year months of the
// quarter that are already complete count whole, and the prior-year month that
// matches the current partial month counts by days elapsed / days in that
// month. On the last day of a month the share is 1 (29 Feb vs 28 Feb counts as
// a full month). The result carries dataQuality.baseline = "prorated".
//
// History coverage (基期覆盖): a comparison only counts when the shipment
// history reaches back to the FIRST month of the period it is compared with.
// The earliest shipment month in the data stands for where history begins:
//   - month baseline:  history begins on or before the same month last year;
//   - quarter baseline: on or before the first month of last year's quarter;
//   - prior calendar year (上年净额, 新客): on or before last January.
// Each figure has its own flag in dataQuality; a figure without coverage is
// left out (无基期 / 暂无 on screen), never computed from the months that
// happen to exist.
//
// Non-reported products still count: they are real revenue for the customer
// even though they are not a product family in the business analysis.

const round = (x) => Math.round(x * 1000) / 1000;
const monthIndex = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
const daysIn = (index) => new Date(Date.UTC(Math.floor(index / 12), (index % 12) + 1, 0)).getUTCDate();
const dayNumber = (date) => Date.parse(date + "T00:00:00Z") / 86400000;

/**
 * Share of the prior-year month that matches the elapsed part of the current month.
 * @param {string} asOf "YYYY-MM-DD"
 */
export function elapsedShare(asOf) {
  const current = monthIndex(asOf.slice(0, 7));
  const day = Number(asOf.slice(8, 10));
  if (day === daysIn(current)) return 1;
  const priorDays = daysIn(current - 12);
  return Math.min(day, priorDays) / priorDays;
}

const monthKey = (index) => Math.floor(index / 12) + "-" + String((index % 12) + 1).padStart(2, "0");

/**
 * Which comparisons the history can support at asOf.
 * @param {number} first month index of the earliest shipment (Infinity: none)
 * @param {string} asOf "YYYY-MM-DD"
 * @returns {{month: boolean, quarter: boolean, year: boolean}}
 */
export function historyCoverage(first, asOf) {
  const current = monthIndex(asOf.slice(0, 7));
  const quarterStart = current - (current % 3);
  const yearStart = Number(asOf.slice(0, 4)) * 12;
  return { month: first <= current - 12, quarter: first <= quarterStart - 12, year: first <= yearStart - 12 };
}

/**
 * @param {object} dataset validated dataset whose `shipments` is an array
 * @returns {object} a new dataset: customerMetrics (one per customer), customers
 *   priorYearNetWan/isNew/productCode and dataQuality.priorYear/priorYearQuarter/
 *   priorCalendarYear/historyFrom/baseline derived from shipments
 */
export function deriveFromShipments(dataset) {
  const { asOf, shipments } = dataset;
  if (!Array.isArray(shipments)) return dataset;
  const current = monthIndex(asOf.slice(0, 7));
  const year = Number(asOf.slice(0, 4));
  const quarterStart = current - (current % 3);
  const yearStart = year * 12;
  const baseline = current - 12;
  const share = elapsedShare(asOf);
  const reported = new Set((dataset.products ?? []).filter((p) => p.reported !== false).map((p) => p.code));

  const acc = new Map();
  let first = Infinity;
  for (const s of shipments) {
    const m = monthIndex(s.month);
    if (m < first) first = m;
    let a = acc.get(s.customerCode);
    if (!a) {
      a = { month: 0, quarter: 0, monthPrior: 0, quarterPrior: 0, priorYear: 0, before: false, thisYear: false, last: null, top: new Map() };
      acc.set(s.customerCode, a);
    }
    if (m === current) a.month += s.amount;
    if (m >= quarterStart) a.quarter += s.amount;
    if (m === baseline) {
      a.monthPrior += s.amount * share;
      a.quarterPrior += s.amount * share;
    } else if (m >= quarterStart - 12 && m < baseline) a.quarterPrior += s.amount;
    if (m >= yearStart - 12 && m < yearStart) a.priorYear += s.amount;
    if (m < yearStart) a.before = true;
    else a.thisYear = true;
    if (s.lastOrderDate && s.lastOrderDate <= asOf && (!a.last || s.lastOrderDate > a.last)) a.last = s.lastOrderDate;
    if (m > current - 12 && reported.has(s.productCode)) a.top.set(s.productCode, (a.top.get(s.productCode) ?? 0) + s.amount);
  }
  const topProduct = (a) => {
    let best;
    for (const [code, amount] of a?.top ?? []) {
      if (amount > 0 && (!best || amount > best[1] || (amount === best[1] && code < best[0]))) best = [code, amount];
    }
    return best?.[0];
  };
  const supplied = new Map(dataset.customerMetrics.map((x) => [x.customerCode, x]));
  const covered = historyCoverage(first, asOf);

  return {
    ...dataset,
    dataQuality: {
      ...dataset.dataQuality,
      priorYear: covered.month,
      priorYearQuarter: covered.quarter,
      priorCalendarYear: covered.year,
      ...(Number.isFinite(first) && { historyFrom: monthKey(first) }),
      baseline: "prorated",
    },
    customers: dataset.customers.map((c) => {
      const a = acc.get(c.code);
      // Without the whole prior calendar year, last year's net amount and
      // "new this year" are unknown: the amount is left out and nobody is new.
      const { priorYearNetWan: _supplied, ...rest } = c;
      const out = {
        ...rest,
        ...(covered.year && { priorYearNetWan: round((a?.priorYear ?? 0) / 10) }),
        // New = the first shipment on record falls in this calendar year.
        isNew: covered.year && Boolean(a?.thisYear) && !a.before,
      };
      if (out.productCode === undefined) {
        const top = topProduct(a);
        if (top !== undefined) out.productCode = top;
      }
      return out;
    }),
    // One row per customer: supplied extras (price, interval…) are kept, the
    // period figures always come from shipments.
    customerMetrics: dataset.customers.map((c) => {
      const a = acc.get(c.code);
      const x = supplied.get(c.code) ?? { customerCode: c.code };
      const out = {
        ...x,
        monthNow: round(a?.month ?? 0),
        quarterNow: round(a?.quarter ?? 0),
        // Without a baseline the UI shows 无基期; zeros are never a comparison.
        monthPrior: covered.month ? round(a?.monthPrior ?? 0) : 0,
        quarterPrior: covered.quarter ? round(a?.quarterPrior ?? 0) : 0,
      };
      if (out.ageDays === undefined && a?.last) out.ageDays = Math.max(0, dayNumber(asOf) - dayNumber(a.last));
      return out;
    }),
  };
}

export const UNIT_TO_THOUSANDS = { 元: 0.001, 千元: 1, 万元: 10 };
export const ORDER_UNITS = Object.keys(UNIT_TO_THOUSANDS);
export const DEFAULT_EXCLUDED_ORDER_STATUSES = ["已取消", "待审核"];

/**
 * Aggregates order lines into monthly shipments (Shipment rows).
 * Pure and single-pass over each input, so it is safe for tens of thousands
 * of lines read page by page.
 *
 * @param {{id: string, date: string, customerCode: string, status?: string}[]} orders
 *   one per 订单内码; date "YYYY-MM-DD" (already parsed strictly by the source)
 * @param {{orderId: string, productCode: string, amount: number}[]} lines
 *   销售金额 in `unit`
 * @param {{unit?: "元"|"千元"|"万元", excludeStatuses?: string[]}} [options]
 * @returns {{rows: object[], errors: {table: string, key: string, field: string, reason: string}[],
 *   stats: {orders: number, ordersUsed: number, ordersSkipped: number, lines: number, linesUsed: number, linesExcluded: number}}}
 */
export function buildShipments(orders, lines, { unit = "元", excludeStatuses = DEFAULT_EXCLUDED_ORDER_STATUSES } = {}) {
  const factor = UNIT_TO_THOUSANDS[unit];
  if (factor === undefined) throw new TypeError("unknown amount unit " + unit);
  const skip = new Set(excludeStatuses);
  const errors = [];
  const stats = { orders: orders.length, ordersUsed: 0, ordersSkipped: 0, lines: lines.length, linesUsed: 0, linesExcluded: 0 };

  const seen = new Map();
  for (const o of orders) seen.set(o.id, (seen.get(o.id) ?? 0) + 1);
  const byId = new Map();
  for (const o of orders) {
    if (seen.get(o.id) > 1) {
      errors.push({ table: "orders", key: o.id, field: "id", reason: "订单内码重复" });
      continue;
    }
    if (o.status !== undefined && skip.has(o.status)) {
      stats.ordersSkipped++;
      byId.set(o.id, null);
      continue;
    }
    byId.set(o.id, o);
  }

  const groups = new Map();
  const used = new Set();
  lines.forEach((l, i) => {
    const order = byId.get(l.orderId);
    if (order === null) return; // order status excluded by policy: not an error
    const key = l.orderId ? l.orderId + "#" + (i + 1) : "#" + (i + 1);
    const bad = (field, reason) => {
      errors.push({ table: "orderLines", key, field, reason });
      stats.linesExcluded++;
    };
    if (!order) return bad("orderId", "订单不存在或已排除");
    if (!l.productCode) return bad("productCode", "必填");
    if (typeof l.amount !== "number" || !Number.isFinite(l.amount)) return bad("amount", "应为数字");
    const month = order.date.slice(0, 7);
    const g = order.customerCode + "\u0000" + l.productCode + "\u0000" + month;
    let row = groups.get(g);
    if (!row) {
      row = { customerCode: order.customerCode, productCode: l.productCode, month, amount: 0, ids: new Set(), lastOrderDate: order.date };
      groups.set(g, row);
    }
    row.amount += l.amount * factor;
    row.ids.add(order.id);
    if (order.date > row.lastOrderDate) row.lastOrderDate = order.date;
    used.add(order.id);
    stats.linesUsed++;
  });
  stats.ordersUsed = used.size;

  const rows = [...groups.values()]
    .map(({ ids, amount, ...r }) => ({ ...r, amount: round(amount), orders: ids.size }))
    .sort((a, b) =>
      a.customerCode < b.customerCode ? -1 : a.customerCode > b.customerCode ? 1
        : a.productCode < b.productCode ? -1 : a.productCode > b.productCode ? 1
          : a.month < b.month ? -1 : a.month > b.month ? 1 : 0,
    );
  return { rows, errors, stats };
}

/**
 * Are the supplied per-family prior-year amounts on the same basis as the
 * customer totals derived from shipments? Family amounts arrive pre-computed
 * (customerFamilies), so their basis cannot be checked row by row; but a part
 * can never exceed the whole. When the families' prior total is clearly above
 * the customers' prorated prior total (whole prior month against the elapsed
 * share is the usual cause), family comparisons are withheld: the screen shows
 * 暂无 instead of rows that contradict the headline.
 *
 * @param {object} dataset after deriveFromShipments
 * @returns {{familyPrior?: boolean}} merged into dataQuality; empty when there is nothing to judge
 */
export function familyBasis(dataset) {
  if (dataset.dataQuality?.baseline !== "prorated" || !dataset.customerFamilies?.length) return {};
  const scoped = new Set(dataset.customerFamilies.map((r) => r.customerCode));
  let month = 0, quarter = 0, familyMonth = 0, familyQuarter = 0;
  for (const m of dataset.customerMetrics)
    if (scoped.has(m.customerCode)) {
      month += Math.max(0, m.monthPrior);
      quarter += Math.max(0, m.quarterPrior);
    }
  for (const r of dataset.customerFamilies) {
    familyMonth += r.monthPrior;
    familyQuarter += r.quarterPrior;
  }
  // 5 % and one thousand yuan of slack for rounding of the family rows.
  const above = (part, whole) => part > whole * 1.05 + 1;
  return { familyPrior: !(above(familyMonth, month) || above(familyQuarter, quarter)) };
}
