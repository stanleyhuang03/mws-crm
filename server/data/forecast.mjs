// 本月落点: where this month will land, from system-of-record shipments only.
//
//   landing = shipped so far + orders still expected before month end
//
// Each expected order belongs to a named customer: its own reorder rhythm says
// when (signals.mjs cadence), its recent orders say how much, and what all
// customers did in the past after waiting that long says how likely. The
// landing of any slice (region, rep, channel) is the sum of its customers.
// The same function replays past months with earlier data only; those misses
// are the track record and the range. Nothing about accuracy is assumed.
//
// Never read: rep input, project estimates, targets, pre-computed metrics, any
// model. Pure: no I/O, no clock. One pass over shipments (indexShipments), then
// O(order months) per customer and replayed month.
// Method, evidence and limits: docs/forecast.md.
import {
  daysInMonth, dayNumber, indexShipments, monthIndex, resolvePolicy, CADENCE_MONTHS,
  MIN_INTERVAL_DAYS,
} from "./signals.mjs";

/** The single place for the numbers of the method. Sent to the browser as `landing.policy` where it needs them. */
export const FORECAST_POLICY = Object.freeze({
  /** Past months replayed for the track record, when the history is long enough. */
  trackMonths: 12,
  /** Replayed months a scope needs before any number is shown, and before the rhythm method may replace "copy last month". */
  minTrackMonths: 6,
  /** Complete months a replayed month needs before it. */
  warmupMonths: 3,
  /** Track record worse than this (summed absolute miss ÷ summed actual, %) hides the number. */
  maxErrorPct: 15,
  /** Order months that define the usual order size. */
  sizeMonths: 3,
  /** Stock-up window before a festival and lull after it, in days. A convention, not fitted. */
  preDays: 30,
  postDays: 15,
  /** A month touched by a festival for at least this many days needs last year's festival to be judged. */
  minFestivalDays: 5,
  /** Fewer exact reorder gaps than this: no arrival odds, nobody is forecast. */
  minGaps: 30,
});
const P = FORECAST_POLICY;

/** 春节 and 中秋 (public calendar). Months after the last entry are not forecast in festival season. */
export const FESTIVALS = Object.freeze({
  spring: ["2022-02-01", "2023-01-22", "2024-02-10", "2025-01-29", "2026-02-17", "2027-02-06", "2028-01-26",
    "2029-02-13", "2030-02-03", "2031-01-23"],
  midAutumn: ["2022-09-10", "2023-09-29", "2024-09-17", "2025-10-06", "2026-09-25", "2027-09-15", "2028-10-03",
    "2029-09-22", "2030-09-12", "2031-10-01"],
});
export const FESTIVAL_NAMES = Object.freeze({ spring: "春节", midAutumn: "中秋" });
const KINDS = Object.keys(FESTIVALS);
const FESTIVAL_DAYS = Object.fromEntries(KINDS.map((k) => [k, FESTIVALS[k].map(dayNumber)]));
const CALENDAR_END = Math.min(...KINDS.map((k) => FESTIVAL_DAYS[k].at(-1))) + 200;
/** Gaps for the arrival odds come only from customers ordering about monthly or slower:
 *  with one order in a month, the gap between two lastOrderDates is exact, not an average. */
const EXACT_GAP_DAYS = 20;
const CHANNEL_KEYS = [1, 2, 3];
/** An order this many intervals past its due date is no longer listed as due. */
const LOST_AFTER = 3;

const round = (x) => Math.round(x * 10) / 10 + 0;
export const firstDay = (mi) => Date.UTC(Math.floor(mi / 12), mi % 12, 1) / 86_400_000;
export const lastDay = (mi) => firstDay(mi) + daysInMonth(Math.floor(mi / 12), (mi % 12) + 1) - 1;
const isoDay = (day) => new Date(day * 86_400_000).toISOString().slice(0, 10);
export const monthKey = (mi) => Math.floor(mi / 12) + "-" + String((mi % 12) + 1).padStart(2, "0");
const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0) + 1);

// ---------------------------------------------------------------- festivals
/**
 * Days of [from, to] inside each festival's stock-up window and lull.
 * @returns {null | Record<string, {pre:number, post:number, festival:number|null}>} null past the calendar
 */
export function exposure(from, to) {
  if (to > CALENDAR_END) return null;
  const out = {};
  for (const kind of KINDS) {
    const e = (out[kind] = { pre: 0, post: 0, festival: null });
    for (const f of FESTIVAL_DAYS[kind]) {
      const pre = overlap(from, to, f - P.preDays, f - 1), post = overlap(from, to, f, f + P.postDays - 1);
      if (pre + post > e.pre + e.post) Object.assign(e, { pre, post, festival: f });
    }
  }
  return out;
}
const monthExposure = (mi) => exposure(firstDay(mi), lastDay(mi));
const touched = (e) => e === null || KINDS.some((k) => e[k].pre + e[k].post > 0);

/**
 * How much a channel moved around earlier festivals of one kind, from months before `month` only:
 * month ÷ (the 3 untouched months before the season) − 1 = lift × share of stock-up days − dip × share of lull days.
 * Least squares over the one or two latest seasons that are complete.
 * @returns {{lift:number, dip:number}|null} null = no earlier season to learn from
 */
export function festivalEffect(totals, kind, month, firstMonth) {
  const xs = [];
  let seasons = 0;
  for (let i = FESTIVAL_DAYS[kind].length - 1; i >= 0 && seasons < 2; i--) {
    const f = FESTIVAL_DAYS[kind][i];
    const from = monthOfDay(f - P.preDays), to = monthOfDay(f + P.postDays - 1);
    if (to >= month) continue;
    const base = [];
    for (let mi = from - 1; mi >= firstMonth && mi >= from - 8 && base.length < 3; mi--)
      if (!touched(monthExposure(mi)) && (totals.get(mi) ?? 0) > 0) base.push(totals.get(mi));
    if (base.length < 2) break;
    const level = base.reduce((a, b) => a + b) / base.length;
    for (let mi = from; mi <= to; mi++) {
      const e = monthExposure(mi)[kind], days = lastDay(mi) - firstDay(mi) + 1;
      xs.push([e.pre / days, e.post / days, (totals.get(mi) ?? 0) / level - 1]);
    }
    seasons++;
  }
  if (!seasons) return null;
  let sxx = 0, sxy = 0, syy = 0, sxr = 0, syr = 0;
  for (const [x, y, r] of xs) {
    sxx += x * x; sxy += x * y; syy += y * y; sxr += x * r; syr += y * r;
  }
  const det = sxx * syy - sxy * sxy;
  let lift, dip;
  if (det > 1e-9) {
    lift = (sxr * syy - syr * sxy) / det;
    dip = -(syr * sxx - sxr * sxy) / det;
  } else {
    lift = sxx > 0 ? sxr / sxx : 0;
    dip = 0;
  }
  return { lift: Math.min(2, Math.max(0, lift)), dip: Math.min(0.9, Math.max(0, dip)) };
}
function monthOfDay(day) {
  const d = new Date(day * 86_400_000);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

/**
 * Festival factor of the days [from, to] for one channel: 1 when no festival is near.
 * @returns {{factor:number, unknown:string|null}} unknown = festival that matters here but has no earlier season
 */
function festivalFactor(effects, from, to) {
  const e = exposure(from, to);
  if (e === null) return { factor: 1, unknown: "节日" };
  const days = to - from + 1;
  let factor = 1, unknown = null;
  for (const kind of KINDS) {
    if (!(e[kind].pre + e[kind].post > 0)) continue;
    const fx = effects[kind];
    if (fx) factor += (fx.lift * e[kind].pre - fx.dip * e[kind].post) / days;
    else if (e[kind].pre + e[kind].post >= P.minFestivalDays) unknown = FESTIVAL_NAMES[kind];
  }
  return { factor: Math.max(0.2, factor), unknown };
}

// ---------------------------------------------------------------- will it come, and when
/**
 * Share of orders still not in after r × the customer's usual interval
 * (Kaplan–Meier over all customers). A gap still open at the cut counts as
 * "not yet", so customers that never came back lower the odds of late orders.
 * @param {{ratio:number, closed:boolean}[]} gaps
 * @returns {(r:number)=>number}
 */
export function arrivalCurve(gaps) {
  return curveOf(
    Float64Array.from(gaps.filter((g) => g.closed), (g) => g.ratio),
    Float64Array.from(gaps.filter((g) => !g.closed), (g) => g.ratio),
  );
}
/** arrivalCurve() from the two lists of ratios apart (typed arrays; sorted in place). */
function curveOf(closed, open) {
  closed.sort();
  open.sort();
  const at = new Float64Array(closed.length), left = new Float64Array(closed.length);
  let s = 1, j = 0;
  for (let i = 0; i < closed.length; i++) {
    // Still waiting just before this arrival: later arrivals, and open waits at least as long.
    while (j < open.length && open[j] < closed[i]) j++;
    s *= 1 - 1 / (closed.length - i + open.length - j);
    at[i] = closed[i];
    left[i] = s;
  }
  return (r) => {
    let lo = 0, hi = at.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at[mid] <= r) lo = mid + 1; else hi = mid;
    }
    return lo ? left[lo - 1] : 1;
  };
}

/** Chance that an order not in at `from` comes by `to` (both in usual intervals since the last one). */
export function chanceBetween(curve, from, to) {
  const waiting = curve(from);
  return waiting > 1e-9 ? Math.min(1, Math.max(0, 1 - curve(to) / waiting)) : 0;
}

/** Orders expected in (from, end]: the chance of the next one, and how many there are if it comes. */
function expectedOrders({ median, lastDay: last }, curve, from, end) {
  const chance = chanceBetween(curve, (from - last) / median, (end - last) / median);
  const after = Math.max(0, end - Math.max(last + median, from + 1)) / median;
  // The first may come anywhere in its interval, so on average half a step is lost.
  return { chance, count: 1 + (after < 1 ? (after * after) / 2 : after - 0.5) };
}

const byValue = (a, b) => a[0] - b[0];
/** weightedMedian() of `sorted` [value, weight] pairs without entry `skip`, whose remaining weights sum to `total`. No allocation. */
function medianWithout(sorted, skip, total) {
  if (!(total > 0)) return NaN;
  const at = (k) => {
    let acc = 0, last = NaN;
    for (let i = 0; i < sorted.length; i++) {
      if (i === skip) continue;
      last = sorted[i][0];
      if ((acc += sorted[i][1]) > k) return last;
    }
    return last;
  };
  return total % 2 ? at((total - 1) / 2) : (at(total / 2 - 1) + at(total / 2)) / 2;
}

// ---------------------------------------------------------------- history as it looked on a day
/**
 * Rhythm and usual order size from months ≤ `until` only. `deflate(mi)` removes a festival month's lift.
 * The rhythm is signals.mjs cadence() over the same order months, computed here in one pass because
 * every replayed month asks for it per customer (a test holds the two equal). `parts` are the
 * intervals behind the median, sorted: [days, weight].
 */
function historyOf(orderMonths, until, asOfDay, minOrders, deflate) {
  let n = orderMonths.length;
  while (n && orderMonths[n - 1][0] > until) n--;
  // cadence() reads the latest CADENCE_MONTHS order months; older ones are not needed.
  const from = Math.max(0, n - CADENCE_MONTHS);
  let amount = 0, sized = 0;
  for (let i = n - 1; i >= from && i >= n - P.sizeMonths; i--) {
    amount += orderMonths[i][1].amount / deflate(orderMonths[i][0]);
    sized += orderMonths[i][1].orders;
  }
  let rhythm = null;
  if (n - from >= 2) {
    let orders = orderMonths[from][1].orders, weight = 0;
    const parts = [];
    for (let i = from + 1; i < n; i++) {
      const m = orderMonths[i][1], span = m.last - orderMonths[i - 1][1].last;
      orders += m.orders;
      if (span > 0) {
        parts.push([span / m.orders, m.orders]);
        weight += m.orders;
      }
    }
    if (orders >= Math.max(2, minOrders) && parts.length) {
      parts.sort(byValue);
      const raw = medianWithout(parts, -1, weight);
      if (raw > 0) {
        const lastDay = orderMonths[n - 1][1].last;
        rhythm = { median: Math.max(MIN_INTERVAL_DAYS, raw), orders, lastDay, daysSince: asOfDay - lastDay, parts, weight };
      }
    }
  }
  // Returns can push a month below zero; an order is never forecast negative.
  return { rhythm, size: sized ? Math.max(0, amount / sized) : 0 };
}

/**
 * @param {object} dataset validated dataset with `shipments`
 * @param {object} viewmodel buildViewModel() output
 */
export function buildModel(dataset, viewmodel) {
  const asOfDay = dayNumber(dataset.asOf);
  const month = monthIndex(dataset.asOf.slice(0, 7));
  const { minOrdersForInterval: minOrders } = resolvePolicy(dataset.policy);
  const ids = new Map(viewmodel.customerCodes.map((code, id) => [code, id]));
  const customers = [];
  const totals = new Map(CHANNEL_KEYS.map((ch) => [ch, new Map()]));
  let firstMonth = month;
  for (const [code, { months }] of indexShipments(dataset.shipments, asOfDay, month, ids)) {
    const entries = [...months].sort((a, b) => a[0] - b[0]);
    const row = viewmodel.sales[ids.get(code)];
    const sum = totals.get(row.ch);
    if (!sum) continue;
    if (entries[0][0] < firstMonth) firstMonth = entries[0][0];
    for (const [mi, m] of entries) {
      sum.set(mi, (sum.get(mi) ?? 0) + m.amount);
    }
    // Months with a dated order: the only ones rhythm and order size read.
    const orderMonths = entries.filter(([, m]) => m.orders > 0 && m.last !== null);
    customers.push({ id: row.id, ch: row.ch, area: row.area, p: row.p, months, first: entries[0][0], orderMonths });
  }
  customers.sort((a, b) => a.id - b.id);
  return { customers, totals, firstMonth, month, asOfDay, minOrders };
}

/**
 * Forecast of `month` as it looked at the end of `asOfDay`: the day before the
 * month starts (a replay) or a day inside it (today). Nothing after that day is read.
 * @returns {{rows:Map<number,object>, unknown:string|null, factors:Record<number,number>}}
 *   rows by customer id: {expected, chance, amount, rhythm, size}; expected = chance × amount, 千元.
 *   unknown: a festival that touches the rest of the month and cannot be judged from earlier seasons.
 */
export function forecastMonth(model, month, asOfDay) {
  const { customers, totals, firstMonth, minOrders } = model;
  const start = firstDay(month) - 1, end = lastDay(month);
  const inside = asOfDay > start;
  const from = Math.min(end, Math.max(start, asOfDay));

  const effects = {}, deflators = {}, factors = {};
  let unknown = null;
  for (const ch of CHANNEL_KEYS) {
    // Months of the forecast month itself must not teach the festival effect: only complete seasons before it.
    effects[ch] = Object.fromEntries(KINDS.map((k) => [k, festivalEffect(totals.get(ch), k, month, firstMonth)]));
    const memo = new Map();
    deflators[ch] = (mi) => {
      let f = memo.get(mi);
      if (f === undefined) memo.set(mi, (f = festivalFactor(effects[ch], firstDay(mi), lastDay(mi)).factor));
      return f;
    };
    const rest = from < end ? festivalFactor(effects[ch], from + 1, end) : { factor: 1, unknown: null };
    factors[ch] = rest.factor;
    if (rest.unknown && (totals.get(ch).get(month - 1) ?? 0) > 0) unknown ??= rest.unknown;
  }

  const state = [], closed = [], open = [];
  for (const c of customers) {
    if (c.first > (inside ? month : month - 1)) continue;
    const opening = historyOf(c.orderMonths, month - 1, start, minOrders, deflators[c.ch]);
    state.push({ c, now: inside ? historyOf(c.orderMonths, month, asOfDay, minOrders, deflators[c.ch]) : opening });
    const rhythm = opening.rhythm;
    if (!rhythm || rhythm.median < EXACT_GAP_DAYS) continue;
    const { parts, weight } = rhythm;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i][1] !== 1) continue;
      // Each past gap is measured against the interval the customer's OTHER gaps give: that is how
      // the next gap will be met. Measured against a median it helped to set, every gap looks more
      // punctual than the next one will be.
      const usual = medianWithout(parts, i, weight - 1);
      if (!(usual > 0)) continue;
      closed.push(parts[i][0] / Math.max(MIN_INTERVAL_DAYS, usual));
    }
    // The wait still open counts as "not yet" only while it is as recent as the gaps above. A customer
    // silent for longer than that window is not waiting; counting it forever drags every odd down.
    if (monthOfDay(rhythm.lastDay) >= month - CADENCE_MONTHS)
      open.push(rhythm.daysSince / rhythm.median);
  }
  const curve = closed.length >= P.minGaps ? curveOf(Float64Array.from(closed), Float64Array.from(open)) : null;

  const rows = new Map();
  for (const { c, now } of state) {
    const { rhythm, size } = now;
    const row = { expected: 0, chance: null, amount: 0, rhythm, size };
    if (rhythm && curve && from < end) {
      const o = expectedOrders(rhythm, curve, from, end);
      row.chance = o.chance;
      row.amount = o.count * size * factors[c.ch];
      row.expected = o.chance * row.amount;
    }
    rows.set(c.id, row);
  }
  return { rows, unknown: curve ? unknown : null, factors, curve: curve !== null };
}

// ---------------------------------------------------------------- the block the server scopes
/**
 * @param {{dataset:object, viewmodel:object}} input validated dataset with `shipments`, and buildViewModel() output
 * @returns {null|object} null without shipment history. Otherwise (千元, see Landing in server/types.mjs):
 *   `orders`: one line per customer whose next order is due or counted before month end.
 *   `cells`: per region × rep × channel, the replayed months (forecast, actual, month before) and the
 *   customers left out for lack of history. Every figure on screen is a sum of cells and orders, so
 *   trimming both to the principal's customers is all the scoping there is.
 */
export function computeLanding({ dataset, viewmodel }) {
  if (!Array.isArray(dataset?.shipments)) return null;
  const model = buildModel(dataset, viewmodel);
  const { customers, month, asOfDay, firstMonth } = model;
  const complete = Math.max(0, month - firstMonth);
  const needed = P.minTrackMonths + P.warmupMonths;
  const cells = new Map();
  const cellOf = (c) => {
    const key = c.area + "/" + c.p + "/" + c.ch;
    if (!cells.has(key))
      cells.set(key, { area: c.area, p: c.p, ch: c.ch, forecast: [], actual: [], last: [], prev: 0, short: 0, shortRecent: 0, expected: 0, early: 0 });
    return cells.get(key);
  };

  const replayed = [];
  if (complete >= needed) for (let t = month - Math.min(P.trackMonths, complete - P.warmupMonths); t < month; t++) replayed.push(t);
  const judged = [];
  replayed.forEach((t, i) => {
    const { rows, unknown, curve } = forecastMonth(model, t, firstDay(t) - 1);
    // A replayed month that could not have been shown (festival without an earlier season) is not judged.
    judged.push(curve && !unknown);
    for (const c of customers) {
      const cell = cellOf(c);
      const add = (list, v) => (list[i] = (list[i] ?? 0) + v);
      add(cell.forecast, rows.get(c.id)?.expected ?? 0);
      add(cell.actual, c.months.get(t)?.amount ?? 0);
      add(cell.last, c.months.get(t - 1)?.amount ?? 0);
    }
  });

  const { rows, unknown, factors, curve } = forecastMonth(model, month, asOfDay);
  const state = complete < needed ? "short" : !curve ? "sparse" : unknown ? "festival" : "ready";
  const ready = state === "ready";
  const end = lastDay(month);
  const orders = [];
  for (const c of customers) {
    const x = rows.get(c.id);
    // Last month's actual: a fact, sent in every state. It is what "copy last month" lands on.
    const before = c.months.get(month - 1)?.amount ?? 0;
    if (before) cellOf(c).prev += before;
    if (!x?.rhythm) {
      // Bought lately but too few orders for a rhythm: left out, and counted.
      const recent = [1, 2, 3].reduce((s, k) => s + (c.months.get(month - k)?.amount ?? 0), 0);
      if (recent > 0 || (c.months.get(month)?.amount ?? 0) > 0) {
        const cell = cellOf(c);
        cell.short++;
        cell.shortRecent += Math.max(0, recent) / 3;
      }
      continue;
    }
    if (!(x.size > 0) || asOfDay >= end) continue;
    const every = Math.round(x.rhythm.median);
    const due = x.rhythm.lastDay + every;
    const line = { salesId: c.id, due: isoDay(due), late: asOfDay - due, every, size: round(x.size) };
    // Silent for more than LOST_AFTER intervals past the due date: a lost customer, not an order due this month.
    const open = due <= end && line.late <= LOST_AFTER * every;
    if (ready) {
      // What is not shown is not sent: odds and amounts leave the server only in the ready state.
      Object.assign(line, { chance: Math.round(x.chance * 100) / 100, amount: round(x.amount), expected: round(x.expected) });
      cellOf(c).expected += x.expected;
      // Usual date after month end: counted for the small chance it comes early, summed apart, not listed.
      if (due > end) cellOf(c).early += x.expected;
    }
    // Listed: usual date inside the month. An overdue order stays even when it counts for nothing: it is the one to chase.
    if (open) orders.push(line);
  }
  return {
    month: monthKey(month),
    monthEnd: isoDay(end),
    asOf: dataset.asOf,
    state,
    festival: state === "festival" ? unknown : null,
    months: complete,
    needed,
    maxErrorPct: P.maxErrorPct,
    minTrack: P.minTrackMonths,
    // Share by which a festival moves the rest of this month, per channel (经销商, 工业终端, 餐饮终端); 0 in an ordinary month.
    seasonPct: CHANNEL_KEYS.map((ch) => (ready ? Math.round((factors[ch] - 1) * 100) : 0)),
    replays: replayed.map(monthKey),
    judged,
    orders,
    cells: [...cells.values()]
      .sort((a, b) => a.area - b.area || a.p - b.p || a.ch - b.ch)
      .map((c) => ({
        ...c, forecast: c.forecast.map(round), actual: c.actual.map(round), last: c.last.map(round),
        prev: round(c.prev), shortRecent: round(c.shortRecent), expected: round(c.expected), early: round(c.early),
      })),
  };
}
