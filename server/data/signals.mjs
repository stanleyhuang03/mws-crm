// Deterministic signal rules: "who to contact today, and why".
//
// Inputs are system-of-record data ONLY:
//   - dataset.shipments  金蝶出库 monthly aggregates (see Shipment in server/types.mjs)
//   - case dates on dataset.engagements / dataset.samples (飞书审批 / 样品记录)
// Never read: rep self-reported stock, sales, usage (engagements.stock/sold/usage/…),
// pre-computed metrics (customerMetrics.*, sales.late/interval/age), or any model.
// Pure: same input -> identical output. No I/O, no clock (asOf is passed in).
// Complexity: one pass over shipments to index them by customer, then O(months)
// per customer. See docs/signals.md for the business description of each rule.

import { overdueDays } from "../../src/caseRules.js";

/** Defaults mirror demo/masterdata.json policy.signals; master data overrides them. */
export const DEFAULT_SIGNAL_POLICY = Object.freeze({
  minOrdersForInterval: 3,
  lateRatio: 1.5,
  severeRatio: 2,
  stockUpMinRatio: 1.5,
  stockUpCap: 3,
  declinePct: 20,
  declineWindows: 2,
  monthToDateFromDay: 11,
  declineOrderSlack: 0,
  sampleStallDays: 14,
  rdReplyDays: 7,
  dealerMinAnnualWan: 5,
  terminalMinAnnualWan: 0,
  visitQuietDays: 14,
});
/** Share of trailing-12-month revenue covered by the "top accounts" monitored set. */
export const TOP_REVENUE_SHARE = 0.8;
/** Order-months of history used for the cadence (median interval) estimate. */
export const CADENCE_MONTHS = 13;
/** Floor for the usual interval: below this the monthly aggregate cannot resolve the rhythm. */
export const MIN_INTERVAL_DAYS = 3;
/** Candidate date fields, first valid one wins. Absent everywhere -> no case signal. */
export const STAGE_DATE_FIELDS = Object.freeze(["stageSince", "stageEnteredAt", "stageDate", "updatedAt", "lastUpdate"]);
export const RD_DATE_FIELDS = Object.freeze(["rdSince", "rdRequestedAt", "requestedAt", ...STAGE_DATE_FIELDS]);
const DEALER = 1; // customers.channel: 1 经销商, 2 工业终端, 3 餐饮终端
const LAST_STAGE = 6;
const KIND_ORDER = { cliff: 0, replenish: 1, sampleStall: 2, rdReply: 3 };
/** Cards the owning rep closes by visiting the customer (rdReply waits on R&D, not on a visit). */
const QUIETED_BY_VISIT = new Set(["cliff", "replenish", "sampleStall"]);
/** Signal -> day the condition started (last shipment / stage date), for the "followed up" note. Not part of the Signal. */
const STARTED = new WeakMap();

// ---------------------------------------------------------------- date math (UTC day numbers)
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH = /^(\d{4})-(\d{2})$/;
/** "YYYY-MM-DD" -> integer day number, or null when not a real calendar date. */
export function dayNumber(s) {
  const m = typeof s === "string" && DATE.exec(s);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return t / 86_400_000;
}
/** "YYYY-MM" -> year*12 + month0, or null. */
export function monthIndex(s) {
  const m = typeof s === "string" && MONTH.exec(s);
  if (!m || +m[2] < 1 || +m[2] > 12) return null;
  return +m[1] * 12 + (+m[2] - 1);
}
export const daysInMonth = (year, month1) => new Date(Date.UTC(year, month1, 0)).getUTCDate();

// ---------------------------------------------------------------- formatting
const wan = (qian) => Math.round(qian) / 10; // 千元 -> 万元, 1 decimal
const fmtWan = (qian) => String(wan(qian));
const pct = (x) => (x < 0 ? "−" : "+") + Math.abs(Math.round(x * 100)) + "%";
const num = (x) => Number.isFinite(x) ? x : 0;

// ---------------------------------------------------------------- policy
export function resolvePolicy(policy = {}) {
  const s = { ...DEFAULT_SIGNAL_POLICY };
  for (const [k, v] of Object.entries(policy?.signals ?? {}))
    if (k in s && typeof v === "number" && Number.isFinite(v) && v >= 0) s[k] = v;
  const keyAccountWan = typeof policy?.keyAccountWan === "number" && Number.isFinite(policy.keyAccountWan)
    ? policy.keyAccountWan : 100;
  return { keyAccountWan, ...s, calendar: quietCalendar(policy?.calendar) };
}

/**
 * Policy hook for a promotion / holiday calendar: policy.calendar =
 * [{from:"YYYY-MM-DD", to:"YYYY-MM-DD", label}] lists periods in which no
 * shipment is expected (plant closed for 春节, the weeks a promotion pulled
 * forward). Days inside them do not count towards "days since last shipment".
 * No source supplies it yet (it would be a new master-data table), so it is
 * empty by default and changes nothing. Invalid entries are dropped.
 * @returns {{from:number, to:number, label:string}[]} day numbers, sorted, non-overlapping
 */
export function quietCalendar(list) {
  const spans = [];
  for (const w of Array.isArray(list) ? list : []) {
    const from = dayNumber(w?.from), to = dayNumber(w?.to);
    if (from !== null && to !== null && to >= from) spans.push({ from, to, label: typeof w.label === "string" ? w.label : "" });
  }
  spans.sort((a, b) => a.from - b.from || a.to - b.to);
  const out = [];
  for (const w of spans) {
    const prev = out[out.length - 1];
    if (prev && w.from <= prev.to + 1) {
      if (w.to > prev.to) prev.to = w.to;
      if (w.label && !prev.label.split("、").includes(w.label)) prev.label = prev.label ? prev.label + "、" + w.label : w.label;
    } else out.push({ ...w });
  }
  return out;
}
/** Calendar days in (lastDay, asOfDay] that fall inside the quiet calendar, with their labels. */
export function quietDays(calendar, lastDay, asOfDay) {
  let days = 0;
  const labels = [];
  for (const w of calendar ?? []) {
    const n = Math.min(w.to, asOfDay) - Math.max(w.from, lastDay + 1) + 1;
    if (n > 0) {
      days += n;
      if (w.label) labels.push(w.label);
    }
  }
  return { days, labels };
}

// ---------------------------------------------------------------- shipment index
/**
 * One pass over Shipment rows. Rows after asOf, with an unknown month, or for
 * customers not in `known` (when given) are ignored. Only amount, orders,
 * lastOrderDate, month, productCode and customerCode are read.
 * Order occasions: one delivery usually carries several products, i.e. several
 * rows with the same documents. The month's order count is therefore the MAX of
 * `orders` across its product rows (a lower bound on distinct deliveries), never the sum.
 * @returns {Map<string, {months: Map<number,{amount:number, orders:number, last:number|null, products:Set<string>}>}>}
 *   plus a `maxDay` property: the latest shipment date in the load (any customer), or null
 */
export function indexShipments(shipments, asOfDay, asOfMonth, known) {
  const byCustomer = new Map();
  let maxDay = null; // latest shipment date in the whole load (any customer), ≤ asOf
  // Dates and months repeat across rows: parse each distinct string once.
  const dayCache = new Map();
  const monthCache = new Map();
  const memo = (cache, fn, k) => {
    let v = cache.get(k);
    if (v === undefined && !cache.has(k)) cache.set(k, (v = fn(k)));
    return v;
  };
  for (const s of shipments ?? []) {
    if (!s || typeof s.customerCode !== "string") continue;
    const mi = memo(monthCache, monthIndex, s.month);
    if (mi === null || mi > asOfMonth) continue;
    if (Number.isInteger(s.orders) && s.orders > 0) {
      const day = memo(dayCache, dayNumber, s.lastOrderDate);
      if (day !== null && day <= asOfDay && (maxDay === null || day > maxDay)) maxDay = day;
    }
    if (known && !known.has(s.customerCode)) continue;
    let c = byCustomer.get(s.customerCode);
    if (!c) byCustomer.set(s.customerCode, (c = { months: new Map() }));
    let m = c.months.get(mi);
    if (!m) c.months.set(mi, (m = { amount: 0, orders: 0, last: null, products: new Set() }));
    m.amount += num(s.amount);
    const orders = Number.isInteger(s.orders) && s.orders > 0 ? s.orders : 0;
    const last = memo(dayCache, dayNumber, s.lastOrderDate);
    if (orders > 0 && last !== null && last <= asOfDay) {
      if (orders > m.orders) m.orders = orders;
      if (m.last === null || last > m.last) m.last = last;
    }
    if (num(s.amount) > 0 && typeof s.productCode === "string") m.products.add(s.productCode);
  }
  byCustomer.maxDay = maxDay;
  return byCustomer;
}

// ---------------------------------------------------------------- per-customer measures
/**
 * Order cadence from monthly aggregates. Between consecutive order-months the
 * n orders of the later month are assumed evenly spaced over the gap between
 * the two lastOrderDates; the median is weighted by those n intervals.
 * @returns {{median:number, orders:number, lastDay:number, daysSince:number, usualOrder:number|null, lastOrderRatio:number, quiet:{days:number, labels:string[]}}|null}
 *   null = insufficient history; daysSince excludes `quiet.days` (policy calendar)
 */
export function cadence(months, asOfDay, minOrders, calendar) {
  const om = [...months.entries()].filter(([, m]) => m.orders > 0 && m.last !== null).sort((a, b) => a[0] - b[0]);
  const recent = om.slice(-CADENCE_MONTHS).map(([, m]) => m);
  if (recent.length < 2) return null;
  let orders = 0;
  for (const m of recent) orders += m.orders;
  if (orders < Math.max(2, minOrders)) return null;
  const parts = [];
  for (let i = 1; i < recent.length; i++) {
    const span = recent[i].last - recent[i - 1].last;
    if (span > 0) parts.push([span / recent[i].orders, recent[i].orders]);
  }
  const raw = weightedMedian(parts);
  if (!(raw > 0)) return null;
  const median = Math.max(MIN_INTERVAL_DAYS, raw);
  const last = recent[recent.length - 1];
  // Usual order size: median over order-months of (month amount ÷ month orders), weighted by orders.
  const usualOrder = weightedMedian(recent.filter((m) => m.amount > 0).map((m) => [m.amount / m.orders, m.orders]));
  // Last order-month against the usual: perOrder = its average order ÷ the usual order
  // (the test for "was this a stock-up"); lastOrderRatio = order-equivalents bought beyond
  // its own order count (1 = nothing extra; a single order three times the usual size = 3).
  const perOrder = usualOrder > 0 ? last.amount / last.orders / usualOrder : 1;
  const lastOrderRatio = usualOrder > 0 ? Math.max(1, last.amount / usualOrder - last.orders + 1) : 1;
  const quiet = quietDays(calendar, last.last, asOfDay);
  return {
    median, orders, months: recent.length, lastDay: last.last, daysSince: asOfDay - last.last - quiet.days, quiet,
    usualOrder: usualOrder > 0 ? usualOrder : null, lastOrderRatio, lastPerOrder: perOrder,
  };
}

/**
 * Stock-up allowance: a customer whose last order-month carried k usual orders
 * in one go is expected to stay quiet about k times as long. A month whose
 * average order is below stockUpMinRatio × the usual order is ordinary
 * variation (factor 1; averaging over the month's orders keeps a frequent
 * buyer's normal spread from reading as a stock-up); the factor is capped at
 * stockUpCap so a final large order cannot hide a stop for long. Cap 1 = off.
 */
export function stockUpFactor(c, p) {
  if (!c || !(c.lastPerOrder >= p.stockUpMinRatio) || !(p.stockUpCap > 1)) return 1;
  return Math.min(c.lastOrderRatio, p.stockUpCap);
}
const stockUpNote = (c, factor, w) =>
  (c.quiet.days ? `（已扣除停发期 ${c.quiet.days} 天${c.quiet.labels.length ? "：" + c.quiet.labels.join("、") : ""}）` : "") +
  (factor > 1 ? `；上一${w.noun}月进货约为常规一单的 ${Math.round(c.lastOrderRatio * 10) / 10} 倍，到期线按 ${Math.round(factor * 10) / 10} 倍放宽` : "");

/** Median of values with integer weights; mean of the two middle values when the total is even. */
export function weightedMedian(parts) {
  const total = parts.reduce((s, [, w]) => s + w, 0);
  if (!total) return NaN;
  const sorted = [...parts].sort((a, b) => a[0] - b[0]);
  const at = (k) => { // k-th (0-based) value of the expanded list
    let acc = 0;
    for (const [v, w] of sorted) if ((acc += w) > k) return v;
    return sorted[sorted.length - 1][0];
  };
  return total % 2 ? at((total - 1) / 2) : (at(total / 2 - 1) + at(total / 2)) / 2;
}

/**
 * Month-over-month changes of the last `windows` months. Before day
 * `monthToDateFromDay` of the month the current month is too thin to scale up
 * (on the 1st, with T−1 data, it is empty and reads −100%), so only complete
 * months are compared. From that day on the current partial month is included,
 * prorated to a full month (amount × daysInMonth / asOf day).
 * `slack` (千元, usually one usual order): a month counts as down only if it would
 * still be down with that much added. A customer on two or three orders a month
 * swings ±1 order between calendar months without anything having changed.
 * @returns {{changes:number[], fired:boolean, prorated:boolean}|null} null = not enough history
 */
export function decline(months, asOfMonth, asOfDayOfMonth, dim, windows, declinePct, monthToDateFromDay = 1, slack = 0) {
  const w = Math.max(1, Math.round(windows));
  const partial = asOfDayOfMonth >= monthToDateFromDay;
  const end = partial ? asOfMonth : asOfMonth - 1;
  const amt = (mi) => {
    const a = months.get(mi)?.amount ?? 0;
    return mi === asOfMonth ? (a * dim) / asOfDayOfMonth : a;
  };
  const changes = [];
  let robust = true;
  for (let k = w - 1; k >= 0; k--) {
    const prev = amt(end - k - 1);
    if (!(prev > 0)) return null;
    changes.push(amt(end - k) / prev - 1);
    // Would the month still be down if one more usual order had landed in it?
    if (!((amt(end - k) + slack) / prev - 1 < -declinePct / 100)) robust = false;
  }
  return { changes, fired: robust && changes.every((c) => c < -declinePct / 100), prorated: partial && asOfDayOfMonth < dim };
}

/**
 * Quarter-level decline with rolling 3-month windows ending on asOf. Months are
 * assumed uniform inside, so a window ending on day d of month t is
 * M[t] + M[t-1] + M[t-2] + (1 − d/dim)·M[t-3]; the earlier windows shift by 3 months
 * and take d/dim of their end month. No scaling-up of the partial month, so day 1 is not noisy.
 * Fires when BOTH of the last two windows are more than declinePct below the
 * window before them (a step down that has lasted two quarters, or a steady slide).
 * `slack` (千元): both windows must still be down with that much added (see decline()).
 * @returns {{q:number[], changes:number[], fired:boolean}|null} q = [base, previous, recent] 千元
 */
export function quarterDecline(months, asOfMonth, asOfDayOfMonth, dim, declinePct, slack = 0) {
  const f = Math.min(1, asOfDayOfMonth / dim);
  const a = (mi) => months.get(mi)?.amount ?? 0;
  // The current month already holds only days 1..d; earlier end-months contribute their first d/dim.
  const win = (end) => (end === asOfMonth ? a(end) : f * a(end)) + a(end - 1) + a(end - 2) + (1 - f) * a(end - 3);
  const recent = win(asOfMonth);
  const previous = win(asOfMonth - 3);
  const base = win(asOfMonth - 6);
  if (!(base > 0)) return null;
  const changes = [previous / base - 1, recent / base - 1];
  const robust = [previous, recent].every((v) => (v + slack) / base - 1 < -declinePct / 100);
  return { q: [base, previous, recent], changes, fired: robust && changes.every((c) => c < -declinePct / 100) };
}

/**
 * Product breadth: distinct products with positive shipments in months t-2..t vs
 * t-5..t-3. Fires only when a REGULAR product was lost: shipped in ≥ 2 of the 3
 * earlier months and in none of the recent 3 (a one-off purchase dropping out is noise).
 */
export function productBreadth(months, asOfMonth) {
  const recentSet = new Set();
  for (let mi = asOfMonth - 2; mi <= asOfMonth; mi++) for (const p of months.get(mi)?.products ?? []) recentSet.add(p);
  const seen = new Map();
  for (let mi = asOfMonth - 5; mi <= asOfMonth - 3; mi++)
    for (const p of months.get(mi)?.products ?? []) seen.set(p, (seen.get(p) ?? 0) + 1);
  let lost = 0;
  for (const [p, n] of seen) if (n >= 2 && !recentSet.has(p)) lost++;
  const recent = recentSet.size, prior = seen.size;
  return { recent, prior, lost, fired: lost > 0 && recent < prior };
}

const sumMonths = (months, from, to) => {
  let s = 0;
  for (const [mi, m] of months) if (mi >= from && mi <= to) s += m.amount;
  return s;
};

// ---------------------------------------------------------------- context
/**
 * Joins dataset rows to view-model ids. A view-model row is matched by `code`
 * when present, else by the documented ordering (rows sorted by code) with a
 * name check. Anything that cannot be matched is left out: no signal ever
 * points at a row the view-model does not have.
 */
function buildContext(input) {
  const { dataset, viewmodel, asOf, policy } = input;
  const ds = dataset ?? {};
  const vm = viewmodel ?? {};
  const asOfStr = asOf ?? ds.asOf ?? vm.meta?.asOf;
  const asOfDay = dayNumber(asOfStr);
  if (asOfDay === null) throw TypeError("computeSignals: asOf must be YYYY-MM-DD");
  const [y, m, d] = asOfStr.split("-").map(Number);
  const p = resolvePolicy(policy ?? vm.meta?.policy ?? ds.policy);

  const byCode = (a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
  const customers = [...(ds.customers ?? [])].filter((c) => c && typeof c.code === "string").sort(byCode);
  const sales = Array.isArray(vm.sales) ? vm.sales : [];
  const salesIdOf = new Map();
  if (sales.length === customers.length) {
    customers.forEach((c, i) => {
      const r = sales[i];
      if (r && Number.isInteger(r.id) && (r.client === undefined || r.client === c.name)) salesIdOf.set(c.code, r.id);
    });
  }
  const customer = new Map(customers.filter((c) => salesIdOf.has(c.code)).map((c) => [c.code, c]));

  const caseIds = (dsRows, vmRows) => {
    const rows = [...(dsRows ?? [])].filter((r) => r && typeof r.code === "string").sort(byCode);
    const list = Array.isArray(vmRows) ? vmRows : [];
    const out = new Map();
    if (list.length === rows.length) rows.forEach((r, i) => Number.isInteger(list[i]?.id) && out.set(r.code, list[i].id));
    return { rows, ids: out };
  };

  // Wording follows what the amounts are (dataset.amountSource, set by the
  // pipeline). A base that reads sales orders must not say 出库; statuses the
  // mapping leaves out (e.g. orders awaiting review) are named in the source.
  const src = ds.amountSource;
  const left = src?.excludedStatuses?.length ? `（不含${src.excludedStatuses.join("、")}）` : "";
  const w = src?.basis === "orders"
    ? { noun: "订单", none: "未下单", stopped: "停止下单", source: "销售订单" + left }
    : { noun: "出库", none: "未出库", stopped: "停止出库", source: "金蝶出库" };

  // The date the shipment data runs to, when the source reports one (settings.dataThrough).
  const reported = dayNumber(input.dataThrough ?? ds.dataThrough);
  return {
    ds, p, asOfStr, asOfDay,
    asOfMonth: y * 12 + (m - 1),
    year: y,
    data: dataClock(reported !== null && reported <= asOfDay ? reported : asOfDay, asOfDay, w),
    dataReported: reported !== null && reported <= asOfDay,
    customer, salesIdOf,
    engagements: caseIds(ds.engagements, vm.portfolio),
    samples: caseIds(ds.samples, vm.samples),
    engineers: new Set((ds.staff ?? []).filter((s) => s?.engineer).map((s) => s.code)),
    w,
    lastVisit: lastVisits(ds.visits, salesIdOf, asOfDay),
  };
}

const isoDay = (day) => new Date(day * 86_400_000).toISOString().slice(0, 10);
/**
 * The clock of the shipment rules. Shipment data is measured against the date
 * the data runs to, not against today: when a sync is days behind, "days since
 * the last shipment" must not keep growing for every customer at once.
 */
function dataClock(day, asOfDay, w) {
  const str = isoDay(day);
  const [y, m, d] = str.split("-").map(Number);
  const lag = asOfDay - day;
  return {
    day, str, month: y * 12 + (m - 1), dom: d, dim: daysInMonth(y, m), lag,
    source: w.source + " · 数据截至 " + str + (lag > 1 ? `（比今天早 ${lag} 天）` : ""),
  };
}

/** salesId -> day number of the customer's latest filed visit on or before asOf. */
function lastVisits(visits, salesIdOf, asOfDay) {
  const out = new Map();
  for (const v of visits ?? []) {
    const id = salesIdOf.get(v?.customerCode), day = dayNumber(v?.date);
    if (id === undefined || day === null || day > asOfDay) continue;
    if (!(out.get(id) >= day)) out.set(id, day);
  }
  return out;
}

/** Per-customer measures shared by cliff and replenish (computed once per call). */
function measure(ctx) {
  const index = indexShipments(ctx.ds.shipments, ctx.asOfDay, ctx.asOfMonth, ctx.customer);
  // Data date: what the source reports, else the latest shipment in this load, else asOf.
  if (!ctx.dataReported && index.maxDay !== null) ctx.data = dataClock(index.maxDay, ctx.asOfDay, ctx.w);
  const { p } = ctx;
  const asOfMonth = ctx.data.month;
  const out = new Map();
  let total = 0;
  for (const [code, c] of index) {
    const t12 = sumMonths(c.months, asOfMonth - 11, asOfMonth);
    const priorYear = sumMonths(c.months, (ctx.year - 1) * 12, (ctx.year - 1) * 12 + 11);
    total += Math.max(0, t12);
    out.set(code, { code, months: c.months, t12, priorYear, top: false });
  }
  // Top accounts: largest trailing-12-month first (ties by code) until 80% of revenue is covered.
  const ranked = [...out.values()].filter((x) => x.t12 > 0).sort((a, b) => b.t12 - a.t12 || (a.code < b.code ? -1 : 1));
  let acc = 0;
  for (const x of ranked) {
    if (acc >= TOP_REVENUE_SHARE * total) break;
    x.top = true;
    acc += x.t12;
  }
  for (const x of out.values()) {
    x.key = wan(x.priorYear) >= p.keyAccountWan;
    x.cadence = cadence(x.months, ctx.data.day, p.minOrdersForInterval, p.calendar);
  }
  return out;
}

const signal = (o) => {
  const s = { id: o.kind + ":" + (o.caseId ?? o.salesId), kind: o.kind, salesId: o.salesId };
  if (o.since !== undefined && o.since !== null) STARTED.set(s, o.since);
  if (o.caseId !== undefined) s.caseId = o.caseId;
  Object.assign(s, { severity: o.severity, reason: o.reason, source: o.source, action: o.action });
  if (o.flow) s.flow = o.flow;
  return s;
};

// ---------------------------------------------------------------- rules
/** Rule 1: key-account cliff radar. */
export function cliff(ctx, measures = measure(ctx)) {
  const { p } = ctx;
  const out = [];
  for (const x of measures.values()) {
    if (!x.key && !x.top) continue;
    const parts = [];
    let late = false;
    const factor = stockUpFactor(x.cadence, p);
    if (x.cadence && overdueDays(x.cadence.daysSince, x.cadence.median, p.lateRatio, factor) > 0) {
      late = true;
      parts.push(`惯常 ${Math.round(x.cadence.median)} 天补货，已 ${x.cadence.daysSince} 天${ctx.w.none}` + stockUpNote(x.cadence, factor, ctx.w));
    }
    const { month, dom, dim } = ctx.data;
    const slack = p.declineOrderSlack * (x.cadence?.usualOrder ?? 0);
    const dec = decline(x.months, month, dom, dim, p.declineWindows, p.declinePct, p.monthToDateFromDay, slack);
    if (dec?.fired)
      parts.push(`近 ${dec.changes.length} 个${dom < p.monthToDateFromDay ? "完整" : ""}月${ctx.w.noun}环比 ${dec.changes.map(pct).join("、")}` +
        (dec.prorated ? `（本月按 ${dom}/${dim} 天折算）` : ""));
    const qd = quarterDecline(x.months, month, dom, dim, p.declinePct, slack);
    if (qd?.fired)
      parts.push(`近两个季度${ctx.w.noun} ${fmtWan(qd.q[1])}、${fmtWan(qd.q[2])} 万元，较再前一季度 ${fmtWan(qd.q[0])} 万元 ${qd.changes.map(pct).join("、")}`);
    const br = productBreadth(x.months, month);
    if (br.fired) parts.push(`${br.lost} 个常购品种近 3 个月${ctx.w.stopped}（品种 ${br.prior}→${br.recent} 个）`);
    if (!parts.length) continue;
    const who = x.key ? `重点客户（去年${ctx.w.noun} ${fmtWan(x.priorYear)} 万元）` : `前 80% 营收客户（近 12 个月 ${fmtWan(x.t12)} 万元）`;
    out.push(signal({
      kind: "cliff",
      salesId: ctx.salesIdOf.get(x.code),
      since: x.cadence?.lastDay,
      severity: parts.length >= 2 || (x.key && late) ? 3 : 2,
      reason: `${who}：${parts.join("；")}。`,
      source: ctx.data.source,
      action: "今天联系客户决策人，确认停单或减量原因（换供应商、停产、资金、质量），约定下一单日期；必要时请大区经理同行。",
      flow: "拜访记录",
    }));
  }
  return out;
}

/**
 * Rule 2: dealer replenishment due. Nothing before the due line (lateRatio ×
 * the usual interval: a healthy dealer is past its own median on half of its
 * cycles). Past the due line -> severity 2; past severeRatio -> severity 3
 * "已严重超期" (covers dealers outside the cliff monitored set; computeSignals
 * drops it when the same customer has a cliff).
 */
export function replenish(ctx, measures = measure(ctx)) {
  const { p } = ctx;
  const out = [];
  for (const x of measures.values()) {
    const c = ctx.customer.get(x.code);
    // Dealers above dealerMinAnnualWan; terminals only when a floor is set (terminalMinAnnualWan > 0).
    const dealer = c?.channel === DEALER;
    const floor = dealer ? p.dealerMinAnnualWan : p.terminalMinAnnualWan > 0 ? p.terminalMinAnnualWan : Infinity;
    if (!c || wan(x.t12) < floor || !x.cadence) continue;
    const factor = stockUpFactor(x.cadence, p);
    const over = overdueDays(x.cadence.daysSince, x.cadence.median, p.lateRatio, factor);
    if (!(over > 0)) continue;
    const severe = overdueDays(x.cadence.daysSince, x.cadence.median, Math.max(p.lateRatio, p.severeRatio), factor) > 0;
    // Suggested amount = the usual size of ONE order (not a month's volume), an estimate.
    const usual = x.cadence.usualOrder;
    out.push(signal({
      kind: "replenish",
      salesId: ctx.salesIdOf.get(x.code),
      since: x.cadence.lastDay,
      severity: severe ? 3 : 2,
      reason: `惯常 ${Math.round(x.cadence.median)} 天补货，已 ${x.cadence.daysSince} 天${ctx.w.none}，超过到期线（${p.lateRatio} 倍）${over} 天${severe ? "，已严重超期" : ""}${stockUpNote(x.cadence, factor, ctx.w)}` +
        (usual ? `；常规一单约 ${fmtWan(usual)} 万元（推算：近 ${x.cadence.months} 个有${ctx.w.noun}月份单均额的中位数）。` : "。"),
      source: ctx.data.source,
      action: !dealer
        ? "联系客户确认用量变化和下一单日期" + (usual ? `；常规一单约 ${fmtWan(usual)} 万元（推算）。` : "。")
        : factor > 1
          ? "上一次是备货量：先核实经销商的动销和剩余库存，再谈下一单，不要直接催补货。"
          : "联系经销商确认库存与补货计划" + (usual ? `；常规一单约 ${fmtWan(usual)} 万元（推算）。` : "。"),
      flow: "拜访记录",
    }));
  }
  return out;
}

const firstDate = (row, fields) => {
  for (const f of fields) {
    const d = dayNumber(row?.[f]);
    if (d !== null) return { field: f, day: d };
  }
  return null;
};
const open = (r) => r && r.done !== true && r.won !== true && !(Number.isInteger(r.stage) && r.stage >= LAST_STAGE);

/** Rule 3: a development/project case stuck in its stage -> owning rep. */
export function sampleStall(ctx) {
  const out = [];
  const limit = ctx.p.sampleStallDays;
  for (const e of ctx.engagements.rows) {
    // Only development cases (1 经销商开发, 3 终端项目); cases waiting on R&D go to rdReply.
    if (!(e.type === 1 || e.type === 3) || !open(e) || ctx.engineers.has(e.assignee)) continue;
    const caseId = ctx.engagements.ids.get(e.code);
    const salesId = ctx.salesIdOf.get(e.customerCode);
    const since = firstDate(e, STAGE_DATE_FIELDS);
    if (caseId === undefined || salesId === undefined || !since) continue;
    const days = ctx.asOfDay - since.day;
    if (days <= limit) continue;
    // A next date agreed with the customer and not yet passed: the case is waiting, not stuck.
    const due = dayNumber(e.due);
    if (due !== null && due >= ctx.asOfDay) continue;
    out.push(signal({
      kind: "sampleStall", salesId, caseId, since: since.day,
      severity: days > 2 * limit ? 3 : 2,
      reason: `第 ${num(e.stage) + 1} 阶段已停留 ${days} 天（阈值 ${limit} 天）` +
        (due !== null ? `，约定的下一步日期 ${e.due} 已过 ${ctx.asOfDay - due} 天。` : "。"),
      source: "飞书审批 · 阶段日期 · 截至 " + ctx.asOfStr,
      action: "确认卡点（客户反馈、报价、试产排期），推进到下一阶段或标记暂不推进。",
    }));
  }
  return out;
}

/** Rule 4: a case waiting on R&D too long -> R&D (role 3). */
export function rdReply(ctx) {
  const out = [];
  const limit = ctx.p.rdReplyDays;
  const push = (row, caseId, fields, source) => {
    const salesId = ctx.salesIdOf.get(row.customerCode);
    const since = firstDate(row, fields);
    if (caseId === undefined || salesId === undefined || !since) return;
    const days = ctx.asOfDay - since.day;
    if (days <= limit) return;
    out.push(signal({
      kind: "rdReply", salesId, caseId,
      severity: days > 2 * limit ? 3 : 2,
      reason: `等待研发答复已 ${days} 天（阈值 ${limit} 天）。`,
      source: source + " · 截至 " + ctx.asOfStr,
      action: "研发给出测试结论或预计答复日期，并同步给负责业务。",
    }));
  };
  for (const e of ctx.engagements.rows)
    if (open(e) && ctx.engineers.has(e.assignee)) push(e, ctx.engagements.ids.get(e.code), RD_DATE_FIELDS, "飞书审批");
  for (const s of ctx.samples.rows) if (open(s)) push(s, ctx.samples.ids.get(s.code), RD_DATE_FIELDS, "样品记录");
  return out;
}

/** Ordering: severity desc, salesId asc, kind, caseId. */
export function compareSignals(a, b) {
  return b.severity - a.severity || a.salesId - b.salesId || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    (a.caseId ?? -1) - (b.caseId ?? -1);
}

/** Exposed for tests and for callers that want one rule only. */
export const signalContext = buildContext;

/**
 * @param {{dataset: object, viewmodel: object, asOf?: string, policy?: object}} input
 *   dataset: validated dataset (+ optional `shipments: Shipment[]`); viewmodel: buildViewModel() output;
 *   policy: master-data policy ({keyAccountWan, signals:{…}}).
 * @returns {import("../types.mjs").Signal[]}
 */
export function computeSignals(input) {
  const ctx = buildContext(input);
  const measures = measure(ctx);
  const cliffs = cliff(ctx, measures);
  const cliffCustomers = new Set(cliffs.map((s) => s.salesId));
  // One card per customer for shipment rules: a cliff supersedes "replenishment due".
  const due = replenish(ctx, measures).filter((s) => !cliffCustomers.has(s.salesId));
  return followedUp(ctx, [...cliffs, ...due, ...sampleStall(ctx), ...rdReply(ctx)]).sort(compareSignals);
}

/**
 * A filed 拜访记录 closes the customer's cards for visitQuietDays (measured against
 * today: a visit is a 飞书 record, not shipment data). When the quiet period is
 * over and the condition still holds the card returns and says it was followed up.
 * Only visits on or after the day the condition started are mentioned.
 */
export function followedUp(ctx, signals) {
  const quiet = ctx.p.visitQuietDays;
  if (!(quiet > 0) || !ctx.lastVisit.size) return signals;
  const out = [];
  for (const s of signals) {
    const visit = QUIETED_BY_VISIT.has(s.kind) ? ctx.lastVisit.get(s.salesId) : undefined;
    if (visit === undefined) out.push(s);
    else if (ctx.asOfDay - visit < quiet) continue;
    else if (visit >= (STARTED.get(s) ?? ctx.asOfDay - 90)) {
      const [, m, d] = isoDay(visit).split("-").map(Number);
      out.push({ ...s, reason: `${s.reason}${m} 月 ${d} 日已登记拜访，${quiet} 天静默期已过，情况未恢复。` });
    } else out.push(s);
  }
  return out;
}
