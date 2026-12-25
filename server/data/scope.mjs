// Identity -> principal, and principal -> visible slice of the view-model.
// Pure. Scope always comes from the principal; nothing the browser sends can
// widen it.
import { salesStaff, sortedRegions, project, SHAPES } from "./viewmodel.mjs";
import { LINK_STATUS } from "./schema.mjs";

export class DataError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "DataError";
    this.status = status;
  }
}
// 404 rather than 403 so an id outside scope is indistinguishable from a missing one.
const notFound = () => new DataError(404, "客户不存在或不在你的负责范围内");

/** Principal for a staff record, or null when it may not use the CRM. */
export function principalFor(staffCode, dataset) {
  const s = dataset.staff.find((x) => x.code === staffCode);
  if (!s || !s.active || ![0, 1, 2, 3].includes(s.role)) return null;
  if (s.role <= 1 && !s.regionCode) return null;
  const region = s.regionCode === null ? 0 : sortedRegions(dataset).findIndex((r) => r.code === s.regionCode);
  if (region < 0) return null;
  let person = 0;
  if (s.role === 0) {
    person = salesStaff(dataset).findIndex((x) => x.code === s.code);
    if (person < 0) return null;
  }
  return {
    staffCode: s.code,
    role: s.role,
    person,
    region: s.role <= 1 ? region : 0,
    name: s.name,
  };
}

/** @param {import("../types.mjs").Identity} identity */
export function resolvePrincipal(identity, dataset) {
  if (!identity || typeof identity.openId !== "string" || !identity.openId) return null;
  // Fail closed: an empty allow-list admits nobody.
  if (!dataset.tenantKeys.includes(identity.tenantKey)) return null;
  const s = dataset.staff.find((x) => x.openId === identity.openId);
  return s ? principalFor(s.code, dataset) : null;
}

function visible(principal) {
  switch (principal.role) {
    case 0:
      return (r) => r.p === principal.person;
    case 1:
      return (r) => r.area === principal.region;
    case 2:
      return () => true;
    default:
      return () => false;
  }
}

/** Order lines a manager or lead receives per region × channel group (经销 / 终端): overdue first, then largest. */
export const LANDING_LINES = 40;

/**
 * 本月落点 for one role. Every figure is a sum over the customers in scope, so
 * trimming cells and order lines is the whole of it; the result then passes the
 * allow-list like every other row.
 *  - 一线业务: own orders due by month end, with the usual date and size. No odds,
 *    no totals, no track record: nothing to compare with anyone.
 *  - 大区经理 / 项目负责人: cells and order lines of the visible customers.
 *  - 研发: nothing.
 * @param {object|null|undefined} landing computeLanding() output for the whole dataset
 * @param {number} role
 * @param {object[]} sales the visible sales rows
 * @returns {object|undefined}
 */
export function scopeLanding(landing, role, sales) {
  if (!landing || role === 3 || ![0, 1, 2].includes(role)) return undefined;
  const rows = new Map(sales.map((r) => [r.id, r]));
  const mine = landing.orders.filter((o) => rows.has(o.salesId));
  if (role === 0) return project({ ...landing, orders: mine }, SHAPES.landingRep);
  const cellKeys = new Set(sales.map((r) => r.area + "/" + r.p + "/" + r.ch));
  const kept = new Map();
  // The same order the screen uses: what is already late comes before what is merely large.
  const worth = (o) => o.amount ?? o.size;
  const overdue = (o) => o.late > 0;
  for (const o of [...mine].sort((a, b) => overdue(b) - overdue(a) || worth(b) - worth(a) || a.salesId - b.salesId)) {
    const r = rows.get(o.salesId);
    const key = r.area + "/" + (r.ch === 1 ? 1 : 2);
    const list = kept.get(key) ?? kept.set(key, []).get(key);
    if (list.length < LANDING_LINES) list.push(o);
  }
  return project(
    {
      ...landing,
      orders: [...kept.values()].flat().sort((a, b) => a.salesId - b.salesId),
      cells: landing.cells.filter((c) => cellKeys.has(c.area + "/" + c.p + "/" + c.ch)),
    },
    SHAPES.landing,
  );
}

/**
 * @param {object} [signals] computed Signal[] for the whole dataset, if any
 * @param {object} [landing] computeLanding() output for the whole dataset, if any
 * @returns {import("../types.mjs").Snapshot}
 */
export function scopeSnapshot(principal, vm, signals, landing) {
  const see = visible(principal);
  const { role, person, region } = principal;
  const sales = vm.sales.filter(see);
  const ids = new Set(sales.map((r) => r.id));
  // Targets are only needed for people whose rows are visible.
  const targetVisible = (i) =>
    role === 2 || (role === 0 && i === person) || (role === 1 && vm.staffRegion[i] === region);
  const snapshot = {
    role,
    person,
    region,
    preview: false,
    sales,
    // A series is shown only when every customer in it is visible.
    trends: (vm.trends ?? []).filter((t) => t.salesIds.every((id) => ids.has(id))),
    portfolio: vm.portfolio.filter(see),
    samples: role >= 2 ? vm.samples : [],
    meta: {
      ...vm.meta,
      monthlyTargets: vm.meta.monthlyTargets.map((t, i) => (targetVisible(i) ? t : null)),
    },
  };
  if (signals)
    snapshot.signals = signals.filter((x) => (role === 3 ? x.kind === "rdReply" : ids.has(x.salesId)));
  const scoped = scopeLanding(landing, role, sales);
  if (scoped) snapshot.landing = scoped;
  return snapshot;
}

/** Sales row of a customer the principal may see; 404 otherwise. */
function visibleCustomer(principal, customerId, vm) {
  const raw = String(customerId ?? "");
  if (!/^\d{1,9}$/.test(raw)) throw notFound();
  const row = vm.sales[Number(raw)];
  if (!row || row.id !== Number(raw) || !visible(principal)(row)) throw notFound();
  return row;
}

/** Catalog record of a customer the principal may see; 404 otherwise. */
export function authorizeCustomer(principal, customerId, vm) {
  return vm.catalogByCustomer.get(visibleCustomer(principal, customerId, vm).id);
}

/** Stable source key of a visible customer, for prefilling forms; null otherwise. */
export function customerRef(principal, customerId, vm) {
  try {
    const row = visibleCustomer(principal, customerId, vm);
    return { code: vm.customerCodes[row.id], name: row.client, channel: row.ch };
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

/** A task the principal may see (through its case), or null. */
export function taskRef(principal, taskId, vm) {
  const i = vm.taskIndex.get(String(taskId ?? ""));
  const row = i === undefined ? undefined : vm.portfolio[i];
  if (!row || !visible(principal)(row)) return null;
  const task = row.tasks.find((t) => String(t.id) === String(taskId));
  return { id: task.id, caseId: row.id, customer: vm.customerCodes[row.baseId], salesId: row.baseId };
}

export const PAGE_SIZE = 5;

/** Filter, then page; same shape as src/catalog/matches.js filterDemo() without `demo`. */
export function filterMatches(record, { status = "", product = "", page = 0 } = {}) {
  if (status && !Object.hasOwn(LINK_STATUS, status)) throw new DataError(400, "状态筛选无效");
  if (product && !record.solutions.some((s) => s.id === product)) throw new DataError(400, "产品筛选无效");
  const n = typeof page === "number" ? page : /^\d{1,6}$/.test(String(page)) ? Number(page) : NaN;
  if (!Number.isSafeInteger(n) || n < 0 || n > 100_000) throw new DataError(400, "页码无效");
  const rows = record.rows
    .map((r) => ({
      ...r,
      links: r.links.filter((l) => (!status || l.status === status) && (!product || l.product === product)),
    }))
    .filter((r) => r.links.length);
  const offset = n * PAGE_SIZE;
  return {
    customer: record.customer,
    channel: record.channel,
    solutions: record.solutions,
    rows: rows.slice(offset, offset + PAGE_SIZE),
    total: rows.length,
    offset,
  };
}
