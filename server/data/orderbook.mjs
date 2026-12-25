// Per-customer order book for the customer page, derived from the monthly
// shipment aggregates only (Shipment, types.mjs): what a rep needs before a
// call when no richer plan data exists. Pure, one pass over shipments.
//
// Everything here is a count, a date, a sum or a median of source rows. The one
// estimate is the usual interval between orders (monthly aggregates cannot give
// exact order dates); it comes from the same cadence() the signal rules use, so
// the customer page and the prompts never disagree, and the UI labels it 推算.
// No cost, price or quantity is read: only amount, orders, lastOrderDate.
import { indexShipments, cadence, resolvePolicy, dayNumber, monthIndex } from "./signals.mjs";

/** Calendar months shown, the data month included. */
export const BOOK_MONTHS = 6;
/** Product rows listed before the remainder is summed into one row. */
export const BOOK_PRODUCTS = 6;
/** Complete months (the data month excluded) the usual month is taken from. */
export const USUAL_MONTHS = 12;
/** Fewer complete months than this: no usual month is stated. */
export const USUAL_MIN_MONTHS = 3;
/** Stopped = bought in at least STOPPED_MIN_MONTHS of the earlier months, none in the last STOPPED_RECENT. */
export const STOPPED_RECENT = 3;
export const STOPPED_MIN_MONTHS = 2;
export const STOPPED_LIMIT = 5;

const round = (x) => Math.round(x * 1000) / 1000;
const monthText = (index) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
const median = (values) => {
  const v = [...values].sort((a, b) => a - b);
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
};

/**
 * @param {object} dataset validated dataset (asOf, shipments, products, policy)
 * @returns {Map<string, object>} customerCode -> order book for every customer of the dataset; empty
 *   when the source has no shipments. A customer without any row gets the months with no product rows:
 *   "no orders in the data" is a fact worth showing, unlike "no data".
 */
export function buildOrderBooks(dataset) {
  const out = new Map();
  const { asOf, shipments } = dataset;
  if (!Array.isArray(shipments) || !shipments.length) return out;
  const asOfMonth = monthIndex(asOf.slice(0, 7));
  const asOfDay = dayNumber(asOf);
  const productName = new Map((dataset.products ?? []).map((p) => [p.code, p.name]));

  // customer -> { first, last, products: Map(code -> Map(month -> amount)) }
  const acc = new Map();
  let coverage = Infinity; // first month the dataset has any row for: earlier months are unknown, not zero
  for (const s of shipments) {
    const m = monthIndex(s.month);
    if (m === null || m > asOfMonth) continue;
    if (m < coverage) coverage = m;
    let a = acc.get(s.customerCode);
    if (!a) acc.set(s.customerCode, (a = { first: m, last: null, products: new Map() }));
    if (m < a.first) a.first = m;
    if (s.lastOrderDate && s.lastOrderDate <= asOf && (!a.last || s.lastOrderDate > a.last)) a.last = s.lastOrderDate;
    if (m < asOfMonth - USUAL_MONTHS) continue;
    let p = a.products.get(s.productCode);
    if (!p) a.products.set(s.productCode, (p = new Map()));
    p.set(m, (p.get(m) ?? 0) + s.amount);
  }
  if (!acc.size) return out;
  const rhythm = indexShipments(shipments, asOfDay, asOfMonth);
  const minOrders = resolvePolicy(dataset.policy).minOrdersForInterval;

  const from = Math.max(asOfMonth - BOOK_MONTHS + 1, coverage);
  const window = [];
  for (let m = from; m <= asOfMonth; m++) window.push(m);
  const months = window.map(monthText);

  for (const [code, a] of acc) {
    const series = [...a.products].map(([product, byMonth]) => {
      const amounts = window.map((m) => round(byMonth.get(m) ?? 0));
      return { product, byMonth, amounts, total: amounts.reduce((x, y) => x + y, 0) };
    });
    const totalIn = (m) => {
      let t = 0;
      for (const s of series) t += s.byMonth.get(m) ?? 0;
      return t;
    };
    const listed = series
      .filter((s) => s.amounts.some((x) => x !== 0))
      .sort((x, y) => y.total - x.total || (x.product < y.product ? -1 : 1));
    const book = {
      months,
      rows: listed.slice(0, BOOK_PRODUCTS).map((s) => ({ name: productName.get(s.product) ?? s.product, amounts: s.amounts })),
      totals: window.map((m) => round(totalIn(m))),
    };
    const rest = listed.slice(BOOK_PRODUCTS);
    if (rest.length)
      book.rest = { count: rest.length, amounts: window.map((_, i) => round(rest.reduce((t, s) => t + s.amounts[i], 0))) };
    if (a.last) book.lastDate = a.last;

    const c = cadence(rhythm.get(code)?.months ?? new Map(), asOfDay, minOrders);
    if (c) Object.assign(book, { rhythmDays: Math.round(c.median), rhythmOrders: c.orders });

    // Usual month: median of the complete months since the customer (and the data) began.
    const start = Math.max(asOfMonth - USUAL_MONTHS, coverage, a.first);
    const complete = [];
    for (let m = start; m < asOfMonth; m++) complete.push(totalIn(m));
    if (complete.length >= USUAL_MIN_MONTHS) book.usual = { amount: round(median(complete)), months: complete.length };

    // Bought repeatedly before, nothing in the recent months. Only for a customer who is
    // still buying something: one who went quiet altogether has no product-level story,
    // the month table and the last order date already say it.
    const recentFrom = asOfMonth - STOPPED_RECENT + 1;
    const stopped = [];
    let buying = false;
    for (let m = recentFrom; m <= asOfMonth; m++) if (totalIn(m) > 0) buying = true;
    for (const s of buying ? series : []) {
      let bought = 0, sum = 0, last = -1, recent = false;
      for (const [m, amount] of s.byMonth) {
        if (!(amount > 0)) continue;
        if (m >= recentFrom) recent = true;
        else {
          bought++;
          sum += amount;
          if (m > last) last = m;
        }
      }
      if (!recent && bought >= STOPPED_MIN_MONTHS)
        stopped.push({ product: s.product, name: productName.get(s.product) ?? s.product, lastMonth: monthText(last), months: bought, amount: round(sum / bought), sum });
    }
    if (stopped.length)
      book.stopped = stopped
        .sort((x, y) => y.sum - x.sum || (x.product < y.product ? -1 : 1))
        .slice(0, STOPPED_LIMIT)
        .map(({ name, lastMonth, months: n, amount }) => ({ name, lastMonth, months: n, amount }));
    out.set(code, book);
  }
  for (const c of dataset.customers ?? [])
    if (!out.has(c.code)) out.set(c.code, { months, rows: [], totals: window.map(() => 0) });
  return out;
}
