// Validated dataset -> the dense-index view-model the browser expects.
// Pure and deterministic: every list is ordered by stable code, so the same
// source state always yields the same indexes and ids.
import { ROLES, CHANNELS } from "./schema.mjs";

// Explicit allow-lists. Anything not listed never leaves the server, so a
// cost or profit column added upstream cannot leak into sales-facing JSON.
export const SALES_FIELDS = Object.freeze([
  "id", "client", "ch", "p", "area", "product", "guide", "price", "now", "old",
  "age", "interval", "late", "impact", "isNew", "priority", "exec", "reason",
  "next", "due", "owner", "history", "done", "priorYearWan",
]);
const PORTFOLIO_COMMON = [
  "id", "type", "client", "ch", "p", "area", "product", "baseId", "stage", "age",
  "impact", "base", "usage", "cause", "launch", "stores", "app", "due", "owner",
  "history", "done",
];
export const PORTFOLIO_FIELDS = Object.freeze([
  Object.freeze([...PORTFOLIO_COMMON, "norm", "sold", "stock", "transit", "gap", "interval", "elapsed"]),
  Object.freeze([...PORTFOLIO_COMMON, "days"]),
  Object.freeze([...PORTFOLIO_COMMON]),
  Object.freeze([...PORTFOLIO_COMMON, "days", "incrementWan", "supportDays", "production", "amount"]),
]);
export const SAMPLE_FIELDS = Object.freeze([
  "id", "rd", "client", "p", "area", "product", "ch", "date", "group", "won",
  "days", "hours", "impact", "reason", "next", "due", "owner", "history", "done",
]);
export const LINK_FIELDS = Object.freeze(["product", "status", "basis", "question", "next", "branch"]);
export const CATALOG_ROW_FIELDS = Object.freeze(["id", "name", "source", "subject", "links"]);

const FORBIDDEN = /cost|profit|margin|成本|利润|毛利/i;
for (const list of [SALES_FIELDS, ...PORTFOLIO_FIELDS, SAMPLE_FIELDS, LINK_FIELDS, CATALOG_ROW_FIELDS])
  for (const name of list) if (FORBIDDEN.test(name)) throw Error("禁止向销售界面输出字段 " + name);

/** Copies only allow-listed own properties; arrays are copied shallowly. */
export function project(row, fields) {
  const out = {};
  for (const name of fields)
    if (Object.hasOwn(row, name)) out[name] = Array.isArray(row[name]) ? [...row[name]] : row[name];
  return out;
}

const byCode = (key = "code") => (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);
const sorted = (rows, key) => [...rows].sort(byCode(key));

export const sortedRegions = (ds) => sorted(ds.regions);
/** Staff that own customers: indexed by r.p and meta.staff. */
export const salesStaff = (ds) => sorted(ds.staff.filter((s) => s.role === 0 && !s.engineer));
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

/**
 * @param {object} ds validated dataset (schema.validateDataset().dataset)
 * @returns {{meta: object, sales: object[], portfolio: object[], samples: object[],
 *   catalogByCustomer: Map<number, object>, staffRegion: number[]}}
 */
export function buildViewModel(ds) {
  const regions = sortedRegions(ds);
  const sellers = salesStaff(ds);
  const rd = engineers(ds);
  const products = orderedProducts(ds);
  const regionIx = indexMap(regions);
  const personIx = indexMap(sellers);
  const productIx = indexMap(products);
  const staffByCode = new Map(ds.staff.map((s) => [s.code, s]));
  const label = (assignee) => staffByCode.get(assignee)?.name ?? assignee;

  const customers = sorted(ds.customers);
  const customerIx = indexMap(customers);
  const customerByCode = new Map(customers.map((c) => [c.code, c]));
  const metrics = new Map(ds.customerMetrics.map((m) => [m.customerCode, m]));
  const tasks = new Map(ds.customerTasks.map((t) => [t.customerCode, t]));
  const owned = (c) => ({
    ch: c.channel,
    p: personIx.get(c.ownerCode),
    area: regionIx.get(c.regionCode),
  });

  const sales = customers.map((c, id) => {
    const m = metrics.get(c.code);
    // No open follow-up task: an explicit "nothing pending" state, not a guess.
    const t = tasks.get(c.code) ?? {
      reason: "", next: "", due: ds.asOf, done: true, assignee: c.ownerCode,
      priority: false, exec: false, impact: 0,
    };
    return project(
      {
        id, client: c.name, ...owned(c), product: productIx.get(c.productCode),
        guide: m.guidePrice, price: m.price, now: [m.monthNow, m.quarterNow],
        old: [m.monthPrior, m.quarterPrior], age: m.ageDays, interval: m.intervalDays,
        late: m.lateDays, impact: t.impact, isNew: c.isNew, priority: t.priority,
        exec: t.exec, reason: t.reason, next: t.next, due: t.due,
        owner: label(t.assignee), history: [], done: t.done, priorYearWan: c.priorYearNetWan,
      },
      SALES_FIELDS,
    );
  });

  // Id ranges stay disjoint however many customers exist; with the demo
  // volumes they reproduce the fixture ids (sales 0.., samples 100.., portfolio 500..).
  const sampleBase = Math.max(100, sales.length);
  const sampleRows = sorted(ds.samples);
  const portfolioBase = Math.max(500, sampleBase + sampleRows.length);

  const portfolio = sorted(ds.engagements).map((e, i) => {
    const c = customerByCode.get(e.customerCode);
    return project(
      {
        ...e, id: portfolioBase + i, client: e.type === 1 ? e.prospectName : c.name, ...owned(c),
        product: productIx.get(e.productCode), baseId: customerIx.get(c.code),
        owner: label(e.assignee), history: [],
      },
      PORTFOLIO_FIELDS[e.type],
    );
  });

  const samples = sampleRows.map((s, i) => {
    const c = customerByCode.get(s.customerCode);
    return project(
      {
        ...s, id: sampleBase + i, rd: true, client: c.name, ...owned(c),
        product: productIx.get(s.productCode), owner: label(s.engineerCode), history: [],
      },
      SAMPLE_FIELDS,
    );
  });

  const solutions = products.map((p, i) => ({ id: String(i), name: p.name, need: p.need }));
  const rowsByCustomer = new Map();
  for (const l of sorted(ds.catalogLinks)) {
    if (!rowsByCustomer.has(l.customerCode)) rowsByCustomer.set(l.customerCode, new Map());
    const rows = rowsByCustomer.get(l.customerCode);
    const id = l.subject + "|" + l.finishedProduct;
    if (!rows.has(id)) rows.set(id, { id, name: l.finishedProduct, source: l.source, subject: l.subject, links: [] });
    rows.get(id).links.push(project({ ...l, product: String(productIx.get(l.productCode)) }, LINK_FIELDS));
  }
  const catalogByCustomer = new Map(
    customers.map((c, id) => [
      id,
      {
        customer: c.name,
        channel: c.channel,
        solutions,
        rows: [...(rowsByCustomer.get(c.code)?.values() ?? [])].map((r) => project(r, CATALOG_ROW_FIELDS)),
      },
    ]),
  );

  const meta = {
    asOf: ds.asOf,
    roles: [...ROLES],
    staff: sellers.map((s) => s.name),
    regions: regions.map((r) => r.name),
    products: products.filter((p) => p.reported).map((p) => p.name),
    channels: [...CHANNELS],
    engineers: rd.map((s) => s.name),
    monthlyTargets: sellers.map((s) => s.monthlyTarget),
    periods: periodsFor(ds.asOf),
    policy: { ...ds.policy },
    flows: Object.fromEntries(sorted(ds.flows, "name").map((f) => [f.name, { url: f.url, kind: f.kind }])),
    flowHosts: [...ds.flowHosts],
  };
  return {
    meta,
    sales,
    portfolio,
    samples,
    catalogByCustomer,
    staffRegion: sellers.map((s) => regionIx.get(s.regionCode)),
  };
}
