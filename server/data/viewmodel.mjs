// Validated dataset -> the dense-index view-model the browser expects.
// Pure and deterministic: every list is ordered by stable code, so the same
// source state always yields the same indexes and ids.
//
// Output passes through explicit allow-list SHAPES at every nesting level.
// Anything not listed never leaves the server, so a cost or profit column
// added upstream cannot leak. Policy gates (dataset.features) are applied by
// removing field names from the shapes, so a gated field cannot be emitted.
import { resolvePolicy } from "./signals.mjs";
import { ROLES, CHANNELS, FEATURES } from "./schema.mjs";
import { presenceOf } from "./presence.mjs";
import { familyBasis } from "./shipments.mjs";

const shape = (fields, nested = {}) => Object.freeze({ fields: Object.freeze([...fields]), nested: Object.freeze(nested) });

const OPPORTUNITY = shape(["state", "kind", "evidence", "action", "app", "owner"]);
const FAMILY_PERIOD = shape(["now", "old", "opportunities"], { opportunities: OPPORTUNITY });
const DOWNSTREAM = shape(["factory", "app", "product", "usage", "status", "action"]);
const DEALER_GROWTH = shape(["source", "planned", "credited", "action", "due"]);
const DEALER_PLAN = shape(
  [
    "area", "market", "focus", "policy", "reviewPartner", "priorQuarterTotal", "quarterlyOrders",
    "activeOutlets", "launchOutlets", "shopGoal", "launchGoal", "activeItems", "restoredItems",
    "itemGoal", "restoreGoal", "launchProduct", "firstBuyers", "repeatBuyers", "thirdBuyers",
    "promotionBudget", "promotionSpend", "visitFactory", "visitAction", "visitDue", "coverageDue",
    "reviewDue", "growth",
  ],
  { growth: DEALER_GROWTH },
);
const CONTACT = shape(["role", "topic", "liaison", "status"]);
const MILESTONE = shape(["action", "owner", "status", "due"]);
const TERMINAL_PLAN = shape(
  ["direction", "focus", "proposal", "hypothesis", "risk", "categoryPurchasesWan", "contacts", "milestones"],
  { contacts: CONTACT, milestones: MILESTONE },
);
import { buildOrderBooks } from "./orderbook.mjs";

// Derived from shipment aggregates only (orderbook.mjs): amounts in 千元, months "YYYY-MM".
const ORDER_BOOK = shape(
  ["lastDate", "rhythmDays", "rhythmOrders", "months", "rows", "rest", "totals", "usual", "stopped"],
  {
    rows: shape(["name", "amounts"]),
    rest: shape(["count", "amounts"]),
    usual: shape(["amount", "months"]),
    stopped: shape(["name", "lastMonth", "months", "amount"]),
  },
);
const SALES = shape(
  [
    "id", "client", "ch", "p", "area", "product", "guide", "price", "now", "old", "age", "interval",
    "late", "impact", "isNew", "priority", "exec", "reason", "next", "due", "owner", "history", "done",
    "priorYearWan", "engineer", "sponsor", "targets", "annualTarget", "mainFamily", "newFamily",
    "firstPurchase", "referringTeam", "familyPeriods", "downstream", "dealerPlan", "terminalPlan",
    "orderBook",
  ],
  {
    familyPeriods: FAMILY_PERIOD, downstream: DOWNSTREAM, dealerPlan: DEALER_PLAN, terminalPlan: TERMINAL_PLAN,
    orderBook: ORDER_BOOK,
  },
);
const DEALER_BET = shape(["name", "gain", "days", "proof", "next", "due"]);
const TASK = shape(["id", "due", "bucket", "title", "assignee", "flow", "next"]);
const CASE = [
  "id", "type", "client", "ch", "p", "area", "product", "baseId", "stage", "age", "impact", "base",
  "usage", "cause", "launch", "stores", "app", "due", "owner", "history", "done", "shortName", "tasks",
];
const caseShape = (extra) => shape([...CASE, ...extra], { dealerBet: DEALER_BET, tasks: TASK });
const PORTFOLIO = Object.freeze([
  caseShape(["norm", "sold", "stock", "transit", "gap", "interval", "elapsed", "dealerBet"]),
  caseShape(["days", "coverageArea"]),
  caseShape([]),
  caseShape([
    "days", "incrementWan", "supportDays", "production", "amount", "growth", "source", "proposer",
    "proactive", "adopted", "failure", "followUpFlow",
  ]),
]);
const SAMPLE = shape([
  "id", "rd", "client", "p", "area", "product", "ch", "date", "group", "won", "days", "hours",
  "impact", "reason", "next", "due", "owner", "history", "done", "sampleNumber", "focusCategory",
  "firstOrderDate", "repeatOrderDate", "firstShipment", "repeatShipment",
]);
const LINK = shape(["product", "status", "basis", "question", "next", "branch"]);
const CATALOG_ROW = shape(["id", "name", "source", "subject", "links"], { links: LINK });
const TREND_POINT = shape(["offset", "now", "old"]);
const TREND = shape(["salesIds", "periods"], { periods: TREND_POINT });

/** Allow-list shapes with every gate on (the demo). */
export const SHAPES = Object.freeze({
  sales: SALES, portfolio: PORTFOLIO, samples: SAMPLE, catalogRow: CATALOG_ROW, trend: TREND,
});

/** Fields each policy gate removes, as [shape, field] pairs (types.mjs Features). */
const GATED = {
  // visitFactory is a downstream end-customer name too.
  downstreamNames: [[DOWNSTREAM, "factory"], [DEALER_PLAN, "visitFactory"], [CATALOG_ROW, "subject"]],
  keyContacts: [[TERMINAL_PLAN, "contacts"]],
  walletShare: [[TERMINAL_PLAN, "categoryPurchasesWan"]],
  customerStrategy: [[TERMINAL_PLAN, "direction"], [TERMINAL_PLAN, "focus"], [TERMINAL_PLAN, "proposal"],
    [TERMINAL_PLAN, "milestones"], [TERMINAL_PLAN, "hypothesis"], [TERMINAL_PLAN, "risk"]],
  betRanking: [[DEALER_BET, "gain"], [DEALER_BET, "days"], [PORTFOLIO[3], "incrementWan"], [PORTFOLIO[3], "supportDays"]],
};

/** Shapes with the fields of every disabled gate removed. */
export function shapesFor(features) {
  const drop = new Map();
  for (const gate of FEATURES)
    if (features?.[gate] !== true) for (const [s, field] of GATED[gate]) drop.set(s, [...(drop.get(s) ?? []), field]);
  const memo = new Map();
  const rebuild = (s) => {
    if (!memo.has(s)) {
      const gone = drop.get(s) ?? [];
      memo.set(s, shape(
        s.fields.filter((f) => !gone.includes(f)),
        Object.fromEntries(Object.entries(s.nested).map(([k, sub]) => [k, rebuild(sub)])),
      ));
    }
    return memo.get(s);
  };
  return {
    sales: rebuild(SALES), portfolio: PORTFOLIO.map(rebuild), samples: rebuild(SAMPLE),
    catalogRow: rebuild(CATALOG_ROW), trend: rebuild(TREND),
  };
}

const FORBIDDEN = /cost|profit|margin|成本|利润|毛利/i;
for (const root of [SALES, ...PORTFOLIO, SAMPLE, CATALOG_ROW, TREND])
  (function audit(s) {
    for (const name of s.fields) if (FORBIDDEN.test(name)) throw Error("禁止向销售界面输出字段 " + name);
    Object.values(s.nested).forEach(audit);
  })(root);

const isPrimitive = (v) => v === null || ["string", "number", "boolean"].includes(typeof v);
// Arrays of primitives are copied; objects outside a nested shape are dropped.
const plain = (v) => (isPrimitive(v) ? v : Array.isArray(v) && v.every(isPrimitive) ? [...v] : undefined);
const projectValue = (v, s) =>
  v === null ? null : Array.isArray(v) ? v.map((x) => projectValue(x, s)) : typeof v === "object" ? project(v, s) : undefined;

/** Copies only allow-listed fields, recursively through nested shapes. */
export function project(row, s) {
  const out = {};
  for (const name of s.fields) {
    if (!Object.hasOwn(row, name)) continue;
    const v = s.nested[name] ? projectValue(row[name], s.nested[name]) : plain(row[name]);
    if (v !== undefined) out[name] = v;
  }
  return out;
}

const UNASSIGNED = "未分配";
const byCode = (key = "code") => (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);
const sorted = (rows, key) => [...rows].sort(byCode(key));

export const sortedRegions = (ds) => sorted(ds.regions);
/** Staff that own customers: indexed by r.p and meta.staff. */
// Front-line reps, plus anyone else who owns a customer (in the pilot base a
// manager may hold accounts directly): every customer row needs an owner index.
export const salesStaff = (ds) => {
  const owners = new Set(ds.customers.map((c) => c.ownerCode));
  return sorted(ds.staff.filter((s) => !s.engineer && (s.role === 0 || owners.has(s.code))));
};
export const engineers = (ds) => sorted(ds.staff.filter((s) => s.engineer));
/** Reported product families first (meta.products), then catalog-only products. */
export const orderedProducts = (ds) => [
  ...sorted(ds.products.filter((p) => p.reported)),
  ...sorted(ds.products.filter((p) => !p.reported)),
];

const QUARTERS = "一二三四";
/** [month, quarter] periods for the data date, as meta.periods. */
export function periodsFor(asOf) {
  const [y, m, d] = asOf.split("-").map(Number);
  const day = 86_400_000;
  const q = Math.floor((m - 1) / 3);
  const qStart = Date.UTC(y, q * 3, 1);
  return [
    { label: `${y} 年 ${m} 月`, elapsed: d, days: new Date(Date.UTC(y, m, 0)).getUTCDate() },
    {
      label: `${y} 年第${QUARTERS[q]}季度`,
      elapsed: (Date.UTC(y, m - 1, d) - qStart) / day + 1,
      days: (Date.UTC(y, q * 3 + 3, 1) - qStart) / day,
    },
  ];
}

const indexMap = (rows) => new Map(rows.map((r, i) => [r.code, i]));
const group = (rows, key) => Map.groupBy(sorted(rows), (r) => r[key]);
const cap = (s) => s[0].toUpperCase() + s.slice(1);

/**
 * @param {object} ds validated dataset (schema.validateDataset().dataset,
 *   after deriveFromShipments when shipments are supplied)
 */
/** policy.signals with every default filled in (keyAccountWan stays at the policy top level). */
function signalThresholds(policy) {
  const { keyAccountWan, calendar, ...signals } = resolvePolicy(policy);
  return signals;
}

export function buildViewModel(ds) {
  const shapes = shapesFor(ds.features);
  const regions = sortedRegions(ds);
  const sellers = salesStaff(ds);
  const rd = engineers(ds);
  const products = orderedProducts(ds);
  const families = sorted(ds.families);
  const regionIx = indexMap(regions);
  const personIx = indexMap(sellers);
  const productIx = indexMap(products);
  const familyIx = indexMap(families);
  const staffByCode = new Map(ds.staff.map((s) => [s.code, s]));
  const label = (assignee) => (assignee === null ? UNASSIGNED : staffByCode.get(assignee)?.name ?? assignee);

  const customers = sorted(ds.customers);
  const customerIx = indexMap(customers);
  const customerByCode = new Map(customers.map((c) => [c.code, c]));
  const metrics = new Map(ds.customerMetrics.map((m) => [m.customerCode, m]));
  const tasks = new Map(ds.customerTasks.map((t) => [t.customerCode, t]));
  const familyRows = Map.groupBy(
    [...ds.customerFamilies].sort((a, b) => familyIx.get(a.familyCode) - familyIx.get(b.familyCode)),
    (r) => r.customerCode,
  );
  const downstream = group(ds.downstream, "customerCode");
  const dealerPlans = new Map(ds.dealerPlans.map((p) => [p.customerCode, p]));
  const dealerGrowth = group(ds.dealerGrowth, "customerCode");
  const terminalPlans = new Map(ds.terminalPlans.map((p) => [p.customerCode, p]));
  const contacts = group(ds.terminalContacts, "customerCode");
  const milestones = group(ds.terminalMilestones, "customerCode");
  // Unassigned customers (schema.mjs) point at one extra "未分配" entry after
  // the real people and regions. No principal ever has the extra person
  // index, so no rep sees them. The extra region index is used only when the
  // customer row has no region of its own; with one, the customer stays in
  // that region and its manager sees it. The entries exist only when needed.
  const noOwner = customers.some((c) => c.ownerCode === null);
  const noRegion = customers.some((c) => c.regionCode === null);
  const owned = (c) => ({
    ch: c.channel,
    p: c.ownerCode === null ? sellers.length : personIx.get(c.ownerCode),
    area: c.regionCode === null ? regions.length : regionIx.get(c.regionCode),
  });
  const orderBooks = buildOrderBooks(ds);

  function familyFields(code) {
    const rows = familyRows.get(code);
    if (!rows) return {};
    return {
      newFamily: rows.map((r) => r.isNewFamily),
      firstPurchase: rows.map((r) => r.firstPurchase),
      referringTeam: rows.map((r) => r.referringTeam),
      familyPeriods: ["month", "quarter"].map((p) => ({
        now: rows.map((r) => r[p + "Now"]),
        old: rows.map((r) => r[p + "Prior"]),
        opportunities: rows.map((r) => Object.fromEntries(OPPORTUNITY.fields.map((k) => [k, r[p[0] + cap(k)]]))),
      })),
    };
  }

  const sales = customers.map((c, id) => {
    const m = metrics.get(c.code);
    // No open follow-up task: an explicit "nothing pending" state, not a guess.
    const t = tasks.get(c.code) ?? {
      reason: "", next: "", due: ds.asOf, done: true, assignee: c.ownerCode,
      priority: false, exec: false, impact: 0,
    };
    const dealerPlan = dealerPlans.get(c.code);
    const terminalPlan = terminalPlans.get(c.code);
    return project(
      {
        id, client: c.name, ...owned(c), product: productIx.get(c.productCode),
        guide: m.guidePrice, price: m.price, now: [m.monthNow, m.quarterNow],
        old: [m.monthPrior, m.quarterPrior], age: m.ageDays, interval: m.intervalDays,
        late: m.lateDays, impact: t.impact, isNew: c.isNew, priority: t.priority,
        exec: t.exec, reason: t.reason, next: t.next, due: t.due,
        owner: label(t.assignee), history: [], done: t.done, priorYearWan: c.priorYearNetWan,
        engineer: c.engineerCode && label(c.engineerCode),
        sponsor: c.sponsor,
        targets: c.monthTarget !== undefined && c.quarterTarget !== undefined ? [c.monthTarget, c.quarterTarget] : undefined,
        annualTarget: c.annualTarget,
        mainFamily: familyIx.get(c.mainFamilyCode),
        ...familyFields(c.code),
        downstream: downstream.get(c.code),
        orderBook: orderBooks.get(c.code),
        dealerPlan: dealerPlan && { ...dealerPlan, growth: dealerGrowth.get(c.code) ?? [] },
        terminalPlan: terminalPlan && {
          ...terminalPlan,
          contacts: contacts.get(c.code) ?? [],
          milestones: milestones.get(c.code) ?? [],
        },
      },
      shapes.sales,
    );
  });

  // Id ranges stay disjoint however many customers exist; with the demo
  // volumes they reproduce the fixture ids (sales 0.., samples 100.., portfolio 500..).
  const sampleBase = Math.max(100, sales.length);
  const sampleRows = sorted(ds.samples);
  const portfolioBase = Math.max(500, sampleBase + sampleRows.length);

  const bets = new Map(ds.dealerBets.map((b) => [b.engagementCode, b]));
  const caseTasks = Map.groupBy(
    ds.caseTasks.filter(t => ds.features?.customerStrategy === true || t.title !== "经营计划节点").sort((a, b) => b.primary - a.primary || byCode()(a, b)),
    (t) => t.engagementCode,
  );
  const portfolio = sorted(ds.engagements).map((e, i) => {
    const c = customerByCode.get(e.customerCode);
    const id = portfolioBase + i;
    return project(
      {
        ...e, id, client: e.type === 1 ? (e.prospectName ?? c.name) : c.name, ...owned(c),
        product: productIx.get(e.productCode), baseId: customerIx.get(c.code),
        owner: label(e.assignee), history: [],
        dealerBet: e.type === 0 ? (bets.get(e.code) ?? null) : undefined,
        // The case's own task carries the case id; others keep their source id.
        tasks: (caseTasks.get(e.code) ?? []).map((t) => ({ ...t, id: t.primary ? id : t.code })),
      },
      shapes.portfolio[e.type],
    );
  });

  const samples = sampleRows.map((s, i) => {
    const c = customerByCode.get(s.customerCode);
    return project(
      {
        ...s, id: sampleBase + i, rd: true, client: c.name, ...owned(c),
        product: productIx.get(s.productCode), owner: label(s.engineerCode), history: [],
      },
      shapes.samples,
    );
  });

  const solutions = products.map((p, i) => ({ id: String(i), name: p.name, need: p.need }));
  const rowsByCustomer = new Map();
  for (const l of sorted(ds.catalogLinks)) {
    if (!rowsByCustomer.has(l.customerCode)) rowsByCustomer.set(l.customerCode, new Map());
    const rows = rowsByCustomer.get(l.customerCode);
    const key = l.subject + "|" + l.finishedProduct;
    if (!rows.has(key)) rows.set(key, { id: key, name: l.finishedProduct, source: l.source, subject: l.subject, links: [] });
    rows.get(key).links.push({ ...l, product: String(productIx.get(l.productCode)) });
  }
  // The row id embeds the subject; when subject names are gated it becomes positional.
  const hideSubject = !shapes.catalogRow.fields.includes("subject");
  const catalogByCustomer = new Map(
    customers.map((c, id) => [
      id,
      {
        customer: c.name,
        channel: c.channel,
        solutions,
        rows: [...(rowsByCustomer.get(c.code)?.values() ?? [])].map((r, i) =>
          project(hideSubject ? { ...r, id: String(i) } : r, shapes.catalogRow),
        ),
      },
    ]),
  );

  const points = Map.groupBy(ds.trendPoints, (p) => p.seriesCode);
  const trends = sorted(ds.trendSeries).map((s) =>
    project(
      {
        salesIds: s.customerCodes.map((code) => customerIx.get(code)).sort((a, b) => a - b),
        periods: [0, 1].map((q) =>
          (points.get(s.code) ?? []).filter((p) => p.period === q).sort((a, b) => a.offset - b.offset),
        ),
      },
      shapes.trend,
    ),
  );

  const flows = sorted(ds.flows, "name");
  const meta = {
    asOf: ds.asOf,
    roles: [...ROLES],
    staff: [...sellers.map((s) => s.name), ...(noOwner ? [UNASSIGNED] : [])],
    regions: [...regions.map((r) => r.name), ...(noRegion ? [UNASSIGNED] : [])],
    products: products.filter((p) => p.reported).map((p) => p.name),
    // Column names of every per-family array, in the same order (by code).
    families: families.map((f) => f.name),
    channels: [...CHANNELS],
    engineers: rd.map((s) => s.name),
    monthlyTargets: [...sellers.map((s) => s.monthlyTarget), ...(noOwner ? [0] : [])],
    periods: periodsFor(ds.asOf),
    ...(ds.amountSource?.basis && { amountBasis: ds.amountSource.basis }),
    // Resolved thresholds, so every page applies the same due line as the signal rules.
    policy: { ...structuredClone(ds.policy), signals: signalThresholds(ds.policy) },
    // URLs stay server-side: the browser asks the server to open a flow.
    flows: Object.fromEntries(flows.map((f) => [f.name, { kind: f.kind, via: "server" }])),
    flowHosts: [],
    features: { ...ds.features },
    // unassigned: customers kept without an owner, company-wide; scope.mjs recounts it per principal.
    dataQuality: { ...ds.dataQuality, ...familyBasis(ds), ...(noOwner && { unassigned: customers.filter((c) => c.ownerCode === null).length }) },
    // Booleans only: which optional sources this dataset really has (presence.mjs).
    has: presenceOf(ds),
  };
  return {
    meta,
    sales,
    portfolio,
    samples,
    trends,
    catalogByCustomer,
    staffRegion: sellers.map((s) => regionIx.get(s.regionCode)),
    // Server-side only: never serialized to the browser.
    customerCodes: customers.map((c) => c.code),
    // Task id (as text) -> index into portfolio, for re-authorising a task.
    taskIndex: new Map(portfolio.flatMap((row, i) => (row.tasks ?? []).map((t) => [String(t.id), i]))),
  };
}
