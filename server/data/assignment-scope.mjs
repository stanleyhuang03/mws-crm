// Offline contract experiment. Not a production route or a replacement for scope.mjs.
// All inputs are trusted server snapshots, never browser-selected grants or clocks.
// Resolve the current active employee first. Intervals are UTC milliseconds [from, until).
// One grant = one channel + one duty + one customer and/or project scope.
// 1 = dealer, 2 = industrial, 3 = restaurant. No wildcard for the UI's "all" filter.
const duties = ["sales", "application", "rd"];
const code = x => typeof x === "string" && x.length > 0 && x === x.trim();
const channel = n => n === 1 || n === 2 || n === 3;
const fields = {
  common: ["id", "kind", "status", "due", "version"],
  sales: ["customerCode", "customerName", "milestone", "promisedDate", "customerAction"],
  application: ["projectCode", "applicationScenario", "acceptanceCriteria", "trialDate"],
  rd: ["projectCode", "acceptanceCriteria", "sampleTask", "testConditions"],
};

// No nested source objects, free-form attachments or automatically forwarded columns.
function pick(row, names) {
  const out = {};
  for (const name of names) if (code(row[name])) out[name] = row[name];
  return out;
}

function covers(g, row, staffCode) {
  if (g.channel !== row.channel) return false;
  if (g.customerCode !== undefined && g.customerCode !== row.customerCode) return false;
  if (g.projectCode !== undefined && g.projectCode !== row.projectCode) return false;
  if (g.duty === "sales") return true;
  return row.kind === "sample" && row.assignees?.[g.duty] === staffCode;
}

/**
 * identity: { tenantKey, staffCode, active }
 * grants: [{ tenantKey, staffCode, active, from, until, channel, duty,
 *            customerCode?, projectCode? }]
 * items: one canonical row per tenant-scoped id, kind "sale" or "sample".
 * assignees: { application?: staffCode, rd?: staffCode } from the current task.
 * A single item can have multiple independent projections. No client-side lookup
 * of the original row is needed. Order is inherited from the source queue.
 */
export function scopeAssignments({ identity, grants, items, now } = {}) {
  if (identity?.active !== true || !code(identity.tenantKey) || !code(identity.staffCode) ||
      !Number.isSafeInteger(now) || !Array.isArray(grants) || !Array.isArray(items)) return [];
  const { tenantKey, staffCode } = identity;
  const active = grants.filter(g =>
    g?.active === true && g.tenantKey === tenantKey && g.staffCode === staffCode &&
    Number.isSafeInteger(g.from) && Number.isSafeInteger(g.until) && g.from <= now && now < g.until &&
    channel(g.channel) && duties.includes(g.duty) &&
    (g.customerCode === undefined || code(g.customerCode)) &&
    (g.projectCode === undefined || code(g.projectCode)) &&
    (g.duty === "sales" ? code(g.customerCode) || code(g.projectCode) : code(g.projectCode))
  );
  if (!active.length) return [];

  // Ambiguous source identifiers must be resolved upstream, never merged across customers.
  const unique = new Map();
  for (const row of items) {
    if (row?.tenantKey !== tenantKey || !code(row.id)) continue;
    unique.set(row.id, unique.has(row.id) ? null : row);
  }
  const results = [];
  for (const row of unique.values()) {
    if (!row || !channel(row.channel) || !["sale", "sample"].includes(row.kind)) continue;
    // Test an entire grant before collecting the matching duties. Flattening
    // channels and projects into separate sets would create a Cartesian product.
    const allowed = new Set();
    for (const g of active) if (covers(g, row, staffCode)) allowed.add(g.duty);
    if (!allowed.size) continue;
    const entry = pick(row, fields.common);
    for (const duty of allowed) entry[duty] = pick(row, fields[duty]);
    results.push(entry);
  }
  return results;
}
