// Fictional 金蝶出库 history for the static demo (Shipment rows, see server/types.mjs).
// Pure and deterministic: no randomness, no clock. Used ONLY as input to the
// signal rules (server/data/signals.mjs); it never replaces the now/old/priorYearWan
// figures the demo screens show. See demo/DERIVED.md, "Demo shipments".
//
// Per sales row, consistent with what the screens show for that customer:
//   - one shipment every `interval` days, the last one `age` days before asOf. Before the
//     current quarter, about four in ten were not on the day: late by part of an interval,
//     late by most of one, missed altogether, or a little early (PUNCTUALITY);
//   - the calendar year before asOf sums to `priorYearWan`;
//   - Oct..asOf of the current quarter sums to `now[1]`; the current month holds
//     `now[0]` only when a shipment falls in it (age < day of month), else 0;
//   - the prior-year quarter follows `old[1]`; other months interpolate.
// Scenario shapes (the only tuning knob): rows in DECLINING ship less in the
// second-to-last month than the one before, so the cliff radar sees two falling
// months. All amounts are 千元, rounded to whole numbers.
import { customerCode, productCode } from "../server/data/sources/fixture.mjs";

/** Sales ids whose current-quarter shipments fall month over month (demo scenario). */
export const DECLINING = Object.freeze(new Set([4, 24, 32, 36]));
/** Share of the quarter's pre-current-month amount shipped in its first vs second month. */
const SPLIT = { flat: [1, 1], declining: [62, 38] };
export const HISTORY_MONTHS = 36;
/** New customers (no prior-year business) start shipping this many months before asOf. */
const NEW_CUSTOMER_MONTHS = 6;
const DAY = 86_400_000;
/**
 * How punctual the earlier orders were: [share of orders, slip as a share of the customer's interval,
 * from..to]. null = the order did not come that cycle. Invented, and stated in DERIVED.md: a history
 * in which nobody is ever late teaches 本月落点 that a late order is lost, one in which late orders
 * always arrive teaches it that lateness is harmless.
 */
export const PUNCTUALITY = Object.freeze([
  [0.58, 0, 0],
  [0.2, 0.1, 0.4],
  [0.1, 0.5, 1],
  [0.08, null, null],
  [0.04, -0.25, -0.1],
]);
/** Which fixed pattern of the many possible ones; this one leaves the demo prompts as they were. */
const PATTERN = 5;
/** Deterministic stand-in for chance: a fraction in [0, 1) per customer, order and draw. */
function fraction(id, k, draw) {
  let h = Math.imul(id + 1, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca6b) ^ Math.imul(draw + 1 + PATTERN * 2, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

const iso = (t) => new Date(t).toISOString().slice(0, 10);
const monthKey = (mi) => Math.floor(mi / 12) + "-" + String((mi % 12) + 1).padStart(2, "0");
const monthOf = (t) => {
  const d = new Date(t);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};

/** Splits integer `total` over `weights` so the parts sum exactly to the rounded total. */
function spread(total, weights) {
  const w = weights.reduce((s, x) => s + x, 0);
  if (!w) return weights.map(() => 0);
  let acc = 0;
  return weights.map((x) => {
    const from = Math.round((total * acc) / w);
    acc += x;
    return Math.round((total * acc) / w) - from;
  });
}

/**
 * @param {{sales: object[]}} data  demo rows (fixtures or derive() output)
 * @param {{asOf: string}} meta     demo master data
 * @returns {import("../server/types.mjs").Shipment[]}
 */
export function demoShipments(data, meta) {
  const asOf = Date.parse(meta.asOf + "T00:00:00Z");
  const asOfMonth = monthOf(asOf);
  const year = Math.floor(asOfMonth / 12);
  const quarterStart = asOfMonth - (asOfMonth % 3);
  const first = asOfMonth - HISTORY_MONTHS + 1;
  const out = [];
  for (const r of data.sales) {
    const isNew = !(r.priorYearWan > 0);
    const start = isNew ? asOfMonth - NEW_CUSTOMER_MONTHS + 1 : first;

    // Shipment dates: every `interval` days back from the last one.
    const months = new Map(); // month index -> {orders, last}
    // Orders before the current quarter follow PUNCTUALITY (fixed per customer and order). The
    // current quarter stays on the grid, so the figures and prompts of the screens do not move;
    // the latest order stays `age` days back.
    for (let grid = asOf - r.age * DAY, k = 0; monthOf(grid) >= start; grid -= r.interval * DAY, k++) {
      let slip = 0;
      if (monthOf(grid) < quarterStart) {
        let u = fraction(r.id, k, 0), band = PUNCTUALITY[0];
        for (const b of PUNCTUALITY) {
          band = b;
          if ((u -= b[0]) < 0) break;
        }
        if (band[1] === null) continue;
        slip = Math.round(r.interval * (band[1] + (band[2] - band[1]) * fraction(r.id, k, 1)));
      }
      const t = grid + slip * DAY;
      if (monthOf(t) < start) continue;
      const m = months.get(monthOf(t)) ?? { orders: 0, last: t };
      m.orders++;
      if (t > m.last) m.last = t;
      months.set(monthOf(t), m);
    }

    // Monthly targets (千元) per block, spread over the months that have shipments.
    const amount = new Map();
    const fill = (from, to, total, weights) => {
      const ms = [];
      for (let mi = from; mi <= to; mi++) if (months.has(mi)) ms.push(mi);
      const w = weights ?? ms.map(() => 1);
      spread(Math.round(total), weights ? w.filter((_, i) => months.has(from + i)) : w)
        .forEach((a, i) => amount.set(ms[i], a));
    };
    const current = months.has(asOfMonth) ? r.now[0] : 0;
    if (current) amount.set(asOfMonth, current);
    const split = DECLINING.has(r.id) ? SPLIT.declining : SPLIT.flat;
    fill(quarterStart, asOfMonth - 1, r.now[1] - current, split);
    if (!isNew) {
      const priorYear = r.priorYearWan * 10;
      const priorQuarter = Math.min(r.old[1], priorYear);
      const level = (priorYear - priorQuarter) / 9; // average month of last year's Jan..Sep
      fill(year * 12 - 3, year * 12 - 1, priorQuarter);
      fill((year - 1) * 12, year * 12 - 4, priorYear - priorQuarter);
      fill(first, (year - 1) * 12 - 1, level * 0.92 * ((year - 1) * 12 - first));
      // Current year before this quarter: drift from last year's level to this quarter's pace.
      const pace = (r.now[1] - current) / Math.max(1, asOfMonth - quarterStart);
      // A month without a shipment (a missed or late order) is made up by the next one.
      let owed = 0;
      for (let mi = year * 12; mi < quarterStart; mi++) {
        const k = (mi - year * 12 + 1) / (quarterStart - year * 12 + 1);
        owed += Math.round(level + (pace - level) * k);
        if (months.has(mi)) {
          amount.set(mi, owed);
          owed = 0;
        }
      }
    } else {
      fill(start, quarterStart - 1, (r.now[1] - current) * (quarterStart - start) / 3);
    }

    for (const [mi, m] of [...months].sort((a, b) => a[0] - b[0]))
      out.push({
        customerCode: customerCode(r.id),
        productCode: productCode(r.product),
        month: monthKey(mi),
        amount: Math.max(0, amount.get(mi) ?? 0),
        orders: m.orders,
        lastOrderDate: iso(m.last),
      });
  }
  return out;
}

/**
 * The same history as 本月落点 has to read it. The demo screens count ORDERS TAKEN this month
 * (`now[0]`), while the rows above carry shipments, and most of this month's orders have not
 * shipped yet. An engine that only sees shipments would wait for orders the page already counts
 * and add them a second time. So every customer with orders this month and no shipment this month
 * gets that order as this month's row: dated on its usual day when that has passed, otherwise
 * within the last few days. Production has one record (金蝶出库) for both and needs none of this.
 * The prompts keep reading demoShipments(): they are about shipments.
 * @param {import("../server/types.mjs").Shipment[]} shipments demoShipments() output
 */
export function withOrdersTaken(shipments, data, meta) {
  const asOf = Date.parse(meta.asOf + "T00:00:00Z");
  const month = meta.asOf.slice(0, 7), monthStart = Date.parse(month + "-01T00:00:00Z");
  const shipped = new Set(shipments.filter((s) => s.month === month).map((s) => s.customerCode));
  const out = [...shipments];
  for (const r of data.sales) {
    const code = customerCode(r.id);
    if (!(r.now[0] > 0) || shipped.has(code)) continue;
    const usual = asOf - r.age * DAY + r.interval * DAY;
    out.push({
      customerCode: code,
      productCode: productCode(r.product),
      month,
      amount: r.now[0],
      orders: 1,
      lastOrderDate: iso(Math.max(monthStart, usual <= asOf ? usual : asOf - (r.id % 5) * DAY)),
    });
  }
  return out;
}
