// Identity -> principal, and principal -> visible slice of the view-model.
// Pure. Scope always comes from the principal; nothing the browser sends can
// widen it.
import { salesStaff, sortedRegions } from "./viewmodel.mjs";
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

/** @returns {import("../types.mjs").Snapshot} */
export function scopeSnapshot(principal, vm) {
  const see = visible(principal);
  const { role, person, region } = principal;
  // Targets are only needed for people whose rows are visible.
  const targetVisible = (i) =>
    role === 2 || (role === 0 && i === person) || (role === 1 && vm.staffRegion[i] === region);
  return {
    role,
    person,
    region,
    preview: false,
    sales: vm.sales.filter(see),
    portfolio: vm.portfolio.filter(see),
    samples: role >= 2 ? vm.samples : [],
    meta: {
      ...vm.meta,
      monthlyTargets: vm.meta.monthlyTargets.map((t, i) => (targetVisible(i) ? t : null)),
    },
  };
}

/** Catalog record of a customer the principal may see; 404 otherwise. */
export function authorizeCustomer(principal, customerId, vm) {
  const raw = String(customerId ?? "");
  if (!/^\d{1,9}$/.test(raw)) throw notFound();
  const row = vm.sales[Number(raw)];
  if (!row || row.id !== Number(raw) || !visible(principal)(row)) throw notFound();
  return vm.catalogByCustomer.get(row.id);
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
