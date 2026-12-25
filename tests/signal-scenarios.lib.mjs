// Shared helpers for the signal scenario bench (tests/signal-scenarios.test.mjs)
// and the pilot-sized replay (scripts/signal-replay.mjs). Invented data only.
// Every run goes through the real pipeline:
//   buildShipments -> assemble (schema, derive, view-model) -> computeSignals.
import { computeSignals } from "../server/data/signals.mjs";
import { assemble } from "../server/data/service.mjs";
import { buildShipments } from "../server/data/shipments.mjs";
import { TABLES } from "../server/data/schema.mjs";

const DAY = 86_400_000;
export const num = (iso) => Date.parse(iso + "T00:00:00Z") / DAY;
export const iso = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const add = (d, n) => iso(num(d) + n);

/** mulberry32: seeded, so every scenario is reproducible. */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return { next, normal };
}

/** Orders every `step` days from..to; `amount` 千元 number or (date)=>number; jitter in days (seeded). */
export function every(from, step, to, amount, { product = "P1", jitter = 0, seed = 1, skip } = {}) {
  const r = rng(seed), out = [];
  for (let d = num(from); d <= num(to); d += step) {
    const day = iso(d + (jitter ? Math.max(-jitter, Math.min(jitter, Math.round((r.normal() * jitter) / 2))) : 0));
    if (skip?.(day)) continue;
    out.push({ date: day, amount: typeof amount === "function" ? amount(day) : amount, product });
  }
  return out;
}

const PRODUCTS = ["P1", "P2", "P3", "P4", "P5", "P9"];

/**
 * docs: [{customer, date, product, amount(千元), id?, ret?}] -> monthly Shipment rows.
 * path "orders": the pilot order tables (every document counts as an order).
 * path "kingdee": outbound plus separate return bills (returns reduce the
 * amount and never count as an order), as server/kingdee/source.mjs does.
 */
export function shipmentsOf(docs, path = "kingdee") {
  const orders = new Map(), lines = [];
  docs.forEach((d, i) => {
    const id = d.id ?? "O" + i;
    if (!orders.has(id)) orders.set(id, { id, date: d.date, customerCode: d.customer });
    lines.push({ orderId: id, productCode: d.product ?? "P1", amount: d.amount, ret: d.ret || d.amount < 0 });
  });
  if (path === "orders") return buildShipments([...orders.values()], lines, { unit: "千元" }).rows;
  const good = lines.filter((l) => !l.ret && l.amount > 0);
  const rows = buildShipments([...orders.values()], good, { unit: "千元" }).rows;
  const key = (c, p, m) => c + "|" + p + "|" + m;
  const ix = new Map(rows.map((r) => [key(r.customerCode, r.productCode, r.month), r]));
  for (const l of lines) {
    if (!l.ret) continue;
    const o = orders.get(l.orderId), m = o.date.slice(0, 7), k = key(o.customerCode, l.productCode, m);
    let r = ix.get(k);
    if (!r) {
      r = { customerCode: o.customerCode, productCode: l.productCode, month: m, amount: 0, orders: 0 };
      ix.set(k, r);
      rows.push(r);
    }
    r.amount -= Math.abs(l.amount);
  }
  return rows;
}

/**
 * One day of the app: returns the signal list with the customer code attached.
 * `dataThrough` cuts the shipment documents (a sync that stopped early) while the
 * system date `asOf` moves on. `signals` overrides policy.signals (absent = defaults).
 */
export function run({
  customers, docs = [], engagements = [], samples = [], customerTasks = [], visits,
  asOf, dataThrough, path, keyAccountWan = 100, signals, reps = ["S1"],
}) {
  const cut = dataThrough ?? asOf;
  const tables = {
    // The sync job reports how far the data runs; the bench's tiny book cannot show it by itself.
    settings: [{ asOf, keyAccountWan, ...(TABLES.settings.fields.dataThrough && { dataThrough: cut }), ...(signals && { signals }) }],
    regions: [{ code: "R1", name: "示例区" }],
    staff: [
      ...reps.map((c) => ({ code: c, name: "业务" + c, role: 0, regionCode: "R1" })),
      { code: "E1", name: "研发甲", engineer: true },
    ],
    products: PRODUCTS.map((c) => ({ code: c, name: "示例品" + c, reported: true })),
    customers: customers.map((c) => ({ ownerCode: reps[0], ...c })),
    shipments: shipmentsOf(docs.filter((d) => d.date <= cut), path),
    engagements, samples, customerTasks,
  };
  // The visits table exists only once the rule that reads it does.
  if (visits && TABLES.visits) tables.visits = visits.filter((v) => v.date <= asOf).map((v, i) => ({ code: "V" + i, ...v }));
  const { report, dataset, vm } = assemble({ tenantKeys: ["t"], flowHosts: [], tables });
  if (report.errors.length) throw Error(JSON.stringify(report.errors[0]));
  const list = computeSignals({ dataset, viewmodel: vm, asOf, policy: dataset.policy });
  const code = vm.customerCodes;
  return { list: list.map((s) => ({ ...s, customer: code[s.salesId] })), dataset, vm };
}

/** A very large steady account, so a scenario customer is monitored only by the key-account line. */
export const anchor = (from, to) => ({
  customer: { code: "Z-ANCHOR", name: "示例大盘", channel: 2 },
  docs: every(from, 7, to, 3000, { product: "P9" }).map((d) => ({ ...d, customer: "Z-ANCHOR" })),
});

const PARTS = [["迟到", /未出库/], ["环比", /环比/], ["季度", /两个季度/], ["品种", /停止出库/]];
const A = anchor("2024-01-02", "2027-01-31");

/**
 * Replays one scenario window day by day and scores it against the expected verdict.
 * want "quiet": no card on any day -> 对, else 误报.
 * want "card": first card no later than `by` days into the window -> 对; later -> 晚报; never -> 漏报.
 */
export function replayWindow(s, w) {
  const c = { code: "C1", name: "示例" + s.id, channel: s.ch };
  const docs = [...s.docs.map((d) => ({ ...d, customer: "C1" })), ...A.docs];
  let cards = 0, days = 0, first = null, sample = null;
  const kinds = {}, parts = {};
  for (let d = num(w.from); d <= num(w.to); d++) {
    const asOf = iso(d);
    const hit = run({
      customers: [c, A.customer], docs, asOf, dataThrough: s.lag ? add(asOf, -s.lag) : asOf, path: s.path,
      visits: s.visits?.map((v) => ({ ...v, customerCode: "C1" })), signals: s.signals,
    }).list.filter((x) => x.customer === "C1");
    days++;
    if (!hit.length) continue;
    cards++;
    first ??= asOf;
    if (!sample || hit[0].severity > sample.severity) sample = { ...hit[0], asOf };
    for (const h of hit) {
      kinds[h.kind + "/" + h.severity] = (kinds[h.kind + "/" + h.severity] ?? 0) + 1;
      for (const [k, re] of PARTS) if (h.kind === "cliff" && re.test(h.reason)) parts[k] = (parts[k] ?? 0) + 1;
    }
  }
  const ok = w.want === "quiet" ? cards === 0 : first !== null && num(first) <= num(w.from) + (w.by ?? 0);
  const verdict = ok ? "对" : w.want === "quiet" ? "误报" : first ? "晚报" : "漏报";
  return { key: s.id + "@" + w.from, verdict, cards, days, first, kinds, parts, sample };
}
