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

/** Defaults mirror demo/masterdata.json policy.signals; master data overrides them. */
export const DEFAULT_SIGNAL_POLICY = Object.freeze({
  minOrdersForInterval: 3,
  lateRatio: 1.5,
  declinePct: 20,
  declineWindows: 2,
  sampleStallDays: 14,
  rdReplyDays: 7,
  dealerMinAnnualWan: 5,
});
/** Share of trailing-12-month revenue covered by the "top accounts" monitored set. */
export const TOP_REVENUE_SHARE = 0.8;
/** Order-months of history used for the cadence (median interval) estimate. */
export const CADENCE_MONTHS = 13;
/** Candidate date fields, first valid one wins. Absent everywhere -> no case signal. */
export const STAGE_DATE_FIELDS = Object.freeze(["stageSince", "stageEnteredAt", "stageDate", "updatedAt", "lastUpdate"]);
export const RD_DATE_FIELDS = Object.freeze(["rdSince", "rdRequestedAt", "requestedAt", ...STAGE_DATE_FIELDS]);
const DEALER = 1; // customers.channel: 1 经销商, 2 工业终端, 3 餐饮终端
const LAST_STAGE = 6;
const KIND_ORDER = { cliff: 0, replenish: 1, sampleStall: 2, rdReply: 3 };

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
  return { keyAccountWan, ...s };
}

// ---------------------------------------------------------------- shipment index
/**
 * One pass over Shipment rows. Rows after asOf, with an unknown month, or for
 * customers not in `known` (when given) are ignored. Only amount, orders,
 * lastOrderDate, month, productCode and customerCode are read.
 * @returns {Map<string, {months: Map<number,{amount:number, orders:number, last:number|null, products:Set<string>}>}>}
 */
export function indexShipments(shipments, asOfDay, asOfMonth, known) {
  const byCustomer = new Map();
  for (const s of shipments ?? []) {
    if (!s || typeof s.customerCode !== "string") continue;
    if (known && !known.has(s.customerCode)) continue;
    const mi = monthIndex(s.month);
    if (mi === null || mi > asOfMonth) continue;
    let c = byCustomer.get(s.customerCode);
    if (!c) byCustomer.set(s.customerCode, (c = { months: new Map() }));
    let m = c.months.get(mi);
    if (!m) c.months.set(mi, (m = { amount: 0, orders: 0, last: null, products: new Set() }));
    m.amount += num(s.amount);
    const orders = Number.isInteger(s.orders) && s.orders > 0 ? s.orders : 0;
    const last = dayNumber(s.lastOrderDate);
    if (orders > 0 && last !== null && last <= asOfDay) {
      m.orders += orders;
      if (m.last === null || last > m.last) m.last = last;
    }
    if (num(s.amount) > 0 && typeof s.productCode === "string") m.products.add(s.productCode);
  }
  return byCustomer;
}

// ---------------------------------------------------------------- per-customer measures
/**
 * Order cadence from monthly aggregates. Between consecutive order-months the
 * n orders of the later month are assumed evenly spaced over the gap between
 * the two lastOrderDates; the median is weighted by those n intervals.
 * @returns {{median:number, orders:number, lastDay:number, daysSince:number}|null} null = insufficient history
 */
export function cadence(months, asOfDay, minOrders) {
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
  const median = weightedMedian(parts);
  if (!(median > 0)) return null;
  const lastDay = recent[recent.length - 1].last;
  return { median, orders, lastDay, daysSince: asOfDay - lastDay };
}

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
 * Month-over-month changes of the last `windows` months, current partial month
 * prorated to a full month (amount × daysInMonth / asOf day).
 * @returns {{changes:number[], fired:boolean, prorated:boolean}|null} null = not enough history
 */
export function decline(months, asOfMonth, asOfDayOfMonth, dim, windows, declinePct) {
  const w = Math.max(1, Math.round(windows));
  const amt = (mi) => {
    const a = months.get(mi)?.amount ?? 0;
    return mi === asOfMonth ? (a * dim) / asOfDayOfMonth : a;
  };
  const changes = [];
  for (let k = w - 1; k >= 0; k--) {
    const prev = amt(asOfMonth - k - 1);
    if (!(prev > 0)) return null;
    changes.push(amt(asOfMonth - k) / prev - 1);
  }
  return { changes, fired: changes.every((c) => c < -declinePct / 100), prorated: asOfDayOfMonth < dim };
}

/** Distinct products with positive shipments: months t-2..t vs t-5..t-3. */
export function productBreadth(months, asOfMonth) {
  const count = (from, to) => {
    const set = new Set();
    for (let mi = from; mi <= to; mi++) for (const p of months.get(mi)?.products ?? []) set.add(p);
    return set.size;
  };
  const recent = count(asOfMonth - 2, asOfMonth);
  const prior = count(asOfMonth - 5, asOfMonth - 3);
  return { recent, prior, fired: prior > 0 && recent < prior };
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
function buildContext({ dataset, viewmodel, asOf, policy }) {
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
  const hasCodes = sales.some((r) => r && typeof r.code === "string");
  if (hasCodes) {
    for (const r of sales) if (r && typeof r.code === "string" && Number.isInteger(r.id)) salesIdOf.set(r.code, r.id);
  } else if (sales.length === customers.length) {
    customers.forEach((c, i) => {
      const r = sales[i];
      if (r && Number.isInteger(r.id) && (r.client === undefined || r.client === c.name)) salesIdOf.set(c.code, r.id);
    });
  }
  const customer = new Map(customers.filter((c) => salesIdOf.has(c.code)).map((c) => [c.code, c]));
  const clientName = new Map([...customer].map(([code, c]) => [code, c.name]));

  const caseIds = (dsRows, vmRows) => {
    const rows = [...(dsRows ?? [])].filter((r) => r && typeof r.code === "string").sort(byCode);
    const list = Array.isArray(vmRows) ? vmRows : [];
    const out = new Map();
    if (list.some((r) => r && typeof r.code === "string")) {
      for (const r of list) if (r && typeof r.code === "string" && Number.isInteger(r.id)) out.set(r.code, r.id);
    } else if (list.length === rows.length) rows.forEach((r, i) => Number.isInteger(list[i]?.id) && out.set(r.code, list[i].id));
    return { rows, ids: out };
  };

  return {
    ds, p, asOfStr, asOfDay,
    asOfMonth: y * 12 + (m - 1),
    dom: d,
    dim: daysInMonth(y, m),
    year: y,
    customer, salesIdOf, clientName,
    engagements: caseIds(ds.engagements, vm.portfolio),
    samples: caseIds(ds.samples, vm.samples),
    engineers: new Set((ds.staff ?? []).filter((s) => s?.engineer).map((s) => s.code)),
    shipmentSource: "金蝶出库 · 截至 " + asOfStr,
  };
}

/** Per-customer measures shared by cliff and replenish (computed once per call). */
function measure(ctx) {
  const index = indexShipments(ctx.ds.shipments, ctx.asOfDay, ctx.asOfMonth, ctx.customer);
  const { p, asOfMonth } = ctx;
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
    x.cadence = cadence(x.months, ctx.asOfDay, p.minOrdersForInterval);
  }
  return out;
}

const signal = (o) => {
  const s = { id: o.kind + ":" + (o.caseId ?? o.salesId), kind: o.kind, salesId: o.salesId };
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
    if (x.cadence && x.cadence.daysSince > p.lateRatio * x.cadence.median) {
      late = true;
      parts.push(`惯常 ${Math.round(x.cadence.median)} 天补货，已 ${x.cadence.daysSince} 天未出库`);
    }
    const dec = decline(x.months, ctx.asOfMonth, ctx.dom, ctx.dim, p.declineWindows, p.declinePct);
    if (dec?.fired)
      parts.push(`近 ${dec.changes.length} 个月出库环比 ${dec.changes.map(pct).join("、")}` +
        (dec.prorated ? `（本月按 ${ctx.dom}/${ctx.dim} 天折算）` : ""));
    const br = productBreadth(x.months, ctx.asOfMonth);
    if (br.fired) parts.push(`近 3 个月出库品种 ${br.recent} 个，前 3 个月 ${br.prior} 个`);
    if (!parts.length) continue;
    const who = x.key ? `重点客户（去年出库 ${fmtWan(x.priorYear)} 万元）` : `前 80% 营收客户（近 12 个月 ${fmtWan(x.t12)} 万元）`;
    out.push(signal({
      kind: "cliff",
      salesId: ctx.salesIdOf.get(x.code),
      severity: parts.length >= 2 || (x.key && late) ? 3 : 2,
      reason: `${who}：${parts.join("；")}。`,
      source: ctx.shipmentSource,
      action: "今天联系客户决策人，确认停单或减量原因（换供应商、停产、资金、质量），约定下一单日期；必要时请大区经理同行。",
      flow: "拜访记录",
    }));
  }
  return out;
}

/** Rule 2: dealer replenishment due / slightly late (before it becomes a cliff). */
export function replenish(ctx, measures = measure(ctx)) {
  const { p } = ctx;
  const out = [];
  for (const x of measures.values()) {
    const c = ctx.customer.get(x.code);
    if (c?.channel !== DEALER || wan(x.t12) < p.dealerMinAnnualWan || !x.cadence) continue;
    const ratio = x.cadence.daysSince / x.cadence.median;
    if (!(ratio > 1) || ratio > p.lateRatio) continue;
    const orderMonths = [...x.months.entries()].filter(([, m]) => m.orders > 0).sort((a, b) => b[0] - a[0]).slice(0, 3);
    const suggest = orderMonths.reduce((s, [, m]) => s + m.amount, 0) / orderMonths.length;
    out.push(signal({
      kind: "replenish",
      salesId: ctx.salesIdOf.get(x.code),
      severity: 2,
      reason: `惯常 ${Math.round(x.cadence.median)} 天补货，已 ${x.cadence.daysSince} 天未出库；建议量 ${fmtWan(suggest)} 万元为推算（近 ${orderMonths.length} 个有出库月份的平均额）。`,
      source: ctx.shipmentSource,
      action: `联系经销商确认库存与补货计划，建议补货约 ${fmtWan(suggest)} 万元（推算）。`,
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
    out.push(signal({
      kind: "sampleStall", salesId, caseId,
      severity: days > 2 * limit ? 3 : 2,
      reason: `第 ${num(e.stage) + 1} 阶段已停留 ${days} 天（阈值 ${limit} 天）。`,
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

export const RULES = Object.freeze({ cliff, replenish, sampleStall, rdReply });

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
  return [...cliffs, ...due, ...sampleStall(ctx), ...rdReply(ctx)].sort(compareSignals);
}
