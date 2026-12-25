// Fictional 金蝶出库 history for the static demo (Shipment rows, see server/types.mjs).
// Pure and deterministic: no randomness, no clock. Used ONLY as input to the
// signal rules (server/data/signals.mjs); it never replaces the now/old/priorYearWan
// figures the demo screens show. See demo/DERIVED.md, "Demo shipments".
//
// Per sales row, consistent with what the screens show for that customer:
//   - one shipment every `interval` days, the last one `age` days before asOf; one earlier
//     shipment in four arrived 15–60 % of an interval late;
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
/** How late the late orders were, as a share of the customer's interval. */
const LATE = [0.3, 0.6, 0.15, 0.45];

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
    // One earlier order in four arrived late (LATE, fixed per customer and order), as real
    // reorders do: without it nobody was ever late, and 本月落点 would read an order one day
    // overdue as lost. The latest order stays `age` days back; the median interval is unchanged.
    for (let grid = asOf - r.age * DAY, k = 0; monthOf(grid) >= start; grid -= r.interval * DAY, k++) {
      const slip = k && (r.id + k) % 4 === 2 ? Math.round(r.interval * LATE[(r.id + (k >> 2)) % LATE.length]) : 0;
      const t = grid + slip * DAY;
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
      for (let mi = year * 12; mi < quarterStart; mi++)
        if (months.has(mi)) {
          const k = (mi - year * 12 + 1) / (quarterStart - year * 12 + 1);
          amount.set(mi, Math.round(level + (pace - level) * k));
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
