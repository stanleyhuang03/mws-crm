// DataService facade (see server/types.mjs). Loads the configured source,
// validates, builds the view-model and caches it. A failed refresh may serve
// the previous data, flagged stale, only within a bounded grace window; after
// that it is 503. Demo data is never substituted for a failing source.
import { withKingdee, readKingdeeMapping } from "../kingdee/source.mjs";
import { computeSignals as defaultSignals } from "./signals.mjs";
import { validateDataset } from "./schema.mjs";
import { buildViewModel } from "./viewmodel.mjs";
import { deriveFromShipments } from "./shipments.mjs";
import {
  DataError, principalFor, resolvePrincipal, scopeSnapshot, authorizeCustomer, filterMatches, customerRef, taskRef,
} from "./scope.mjs";
import { createFixtureSource } from "./sources/fixture.mjs";
import { createSyntheticSource } from "./sources/synthetic.mjs";
import { createBitableSource, readMapping } from "./sources/bitable.mjs";

// A setting the operator must correct: startup stops with the message alone.
const misconfigured = (message) => Object.assign(Error(message), { config: true });
const seconds = (raw, fallback, name) => {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw misconfigured(name + " 必须是非负秒数");
  return n * 1000;
};
// A refresh ahead of the TTL starts early enough that something asks in time
// (the image probes /healthz every 30 s) and that the read can finish.
const AHEAD_MS = 30_000;
const list = (raw) => String(raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const pendingOf = (counts) => Object.fromEntries(Object.entries(counts).map(([t, c]) => [t, c.pending]).filter(([, n]) => n));
const unavailable = () => new DataError(503, "业务数据暂时不可用，请稍后重试");

// What the log may say about a failure. Our own errors carry text without cell
// values, tokens or response bodies. Any other error (a parser quotes the file
// it read, the file system names a path) is logged by name and code only.
const SAFE_ERRORS = new Set(["DataError", "BitableConfigError", "FeishuError", "KingdeeError"]);
const describe = (e) => ({
  error: String(e?.name ?? "Error"),
  ...((SAFE_ERRORS.has(e?.name) || (e?.name === "Error" && e.code === undefined)) && { reason: e.message }),
  ...(e?.code !== undefined && { code: e.code }),
});

// Only the tables the whole book hangs on. A broken sync of these would show
// everyone a half-empty company. Hand-kept secondary tables (opportunities,
// samples, visits) are not guarded: a bad row there costs that row, which is
// counted and shown to management, never the login of the whole company.
export const GUARDED = Object.freeze(["customers", "customerMetrics"]);
/**
 * Why a load must be refused, or null. Two separate limits, because they mean
 * different things: `excluded` rows are corrupt (wrong type, broken reference);
 * `pending` rows are intact but wait for someone (a customer whose owner left,
 * a prospect without an account code). A leaver in a four-person team is 25%
 * of the customers and must not take the service down, while a staff table or
 * a code column that came back half-empty still must.
 * @returns {{table: string, kind: "excluded"|"pending", ratio: number}|null}
 */
export function refusal(counts, { maxReject = 0.2, maxPending = 0.5 } = {}) {
  for (const table of GUARDED) {
    const c = counts[table];
    if (!c?.loaded) continue;
    if (c.excluded / c.loaded > maxReject) return { table, kind: "excluded", ratio: c.excluded / c.loaded };
    if ((c.pending ?? 0) / c.loaded > maxPending) return { table, kind: "pending", ratio: c.pending / c.loaded };
  }
  return null;
}

/**
 * Pure pipeline: raw source tables -> validated dataset -> (shipment-derived
 * figures) -> view-model. Exported for tests and offline checks.
 */
export function assemble(raw, { tenantKeys } = {}) {
  const report = validateDataset({ ...raw, tenantKeys: tenantKeys?.length ? tenantKeys : (raw.tenantKeys ?? []) });
  // Without one valid settings record there is no data date to derive from.
  if (report.fatal) return { report, dataset: report.dataset, vm: null };
  const dataset = report.dataset.shipments ? deriveFromShipments(report.dataset) : report.dataset;
  // What the amounts are: Kingdee outbound net of returns, sales orders, or
  // undeclared (a shipment aggregate as the model defines it). Labels and
  // signal wording follow this; nothing is computed differently.
  const amountSource = raw.stats?.kingdee?.shipments ? { basis: "net-shipments" } : raw.stats?.amountSource;
  if (amountSource) dataset.amountSource = amountSource;
  return { report, dataset, vm: buildViewModel(dataset) };
}

/**
 * @param {{config?: object, feishu?: import("../types.mjs").FeishuClient, env?: Record<string,string|undefined>,
 *   source?: {name:string, load:() => Promise<object>}, clock?: () => number,
 *   log?: (event: string, detail: object) => void}} opts
 * @returns {Promise<import("../types.mjs").DataService & {refresh: () => Promise<void>}>}
 */
export async function createDataService({
  config = {}, feishu, env = process.env, source, clock = Date.now, log = () => {}, computeSignals = defaultSignals,
} = {}) {
  let kind = source?.name ?? config.dataSource ?? env.CRM_DATA_SOURCE ?? "bitable";
  if (!source) {
    if (kind === "fixture") source = createFixtureSource({ env });
    else if (kind === "synthetic") source = createSyntheticSource({ env });
    else if (kind === "bitable") {
      if (!feishu) throw misconfigured("bitable 数据源需要飞书客户端");
      const externalShipments = env.CRM_KINGDEE_MAPPING
        ? (await readKingdeeMapping(env.CRM_KINGDEE_MAPPING)).shipments?.enabled === true : false;
      source = createBitableSource({
        feishu, clock, asOf: env.CRM_AS_OF || undefined,
        mapping: await readMapping(env.CRM_BITABLE_MAPPING, { externalShipments }),
      });
    } else throw misconfigured("未知数据源 " + kind);
  }
  if (env.CRM_KINGDEE_MAPPING) {
    if (kind !== "bitable") throw misconfigured("金蝶映射仅适用于员工多维表格源");
    source = await withKingdee(source, env);
    kind = source.name;
  }
  const live = kind === "bitable" || kind === "bitable+kingdee";
  const fullScope = new Set(list(env.CRM_FULL_SCOPE_STAFF_CODES));
  const allowed = p => p && (!live || p.role !== 2 || fullScope.has(p.staffCode));
  const ttl = seconds(env.CRM_DATA_TTL_SECONDS, 300_000, "CRM_DATA_TTL_SECONDS");
  const grace = seconds(env.CRM_DATA_GRACE_SECONDS, 900_000, "CRM_DATA_GRACE_SECONDS");
  const retry = seconds(env.CRM_DATA_RETRY_SECONDS, 15_000, "CRM_DATA_RETRY_SECONDS");
  const debounce = seconds(env.CRM_DATA_DEBOUNCE_SECONDS, 5_000, "CRM_DATA_DEBOUNCE_SECONDS");
  // A sync job that half-failed must not silently shrink everyone's book.
  // A typo (e.g. "0,2") must not turn the guard off: NaN never compares greater.
  const rawReject = env.CRM_DATA_MAX_REJECT_RATIO;
  const maxReject = rawReject === undefined || rawReject === "" ? 0.2 : Number(rawReject);
  if (!(maxReject >= 0 && maxReject <= 1)) throw misconfigured("CRM_DATA_MAX_REJECT_RATIO 必须是 0–1 之间的小数");
  const rawPending = env.CRM_DATA_MAX_PENDING_RATIO;
  const maxPending = rawPending === undefined || rawPending === "" ? 0.5 : Number(rawPending);
  if (!(maxPending >= 0 && maxPending <= 1)) throw misconfigured("CRM_DATA_MAX_PENDING_RATIO 必须是 0–1 之间的小数");
  const configuredTenants = config.tenantKeys?.length ? [...config.tenantKeys] : list(env.FEISHU_TENANT_KEYS);

  let entry = null; // {dataset, vm, counts, errors, loadedAt, readAt}
  let expiresAt = 0;
  let inflight = null;
  let failedAt = -Infinity;
  let loadMs = 0; // duration of the last successful refresh
  let aheadFailedAt = -Infinity;
  let unawaited = false; // the running read was started ahead and no request waits for it
  let generation = 0; // bumped by invalidate(); detects events during a load
  let changes = new Map(); // events not yet covered by a read, one per type and table

  // Before the TTL ends only events ask for a reload: the source is told which,
  // and may then reuse what they cannot have changed (raw.reused).
  async function refresh() {
    const eventsOnly = entry && changes.size && clock() < entry.loadedAt + ttl;
    const batch = changes;
    changes = new Map();
    try {
      await read(eventsOnly ? { changes: [...batch.values()] } : undefined);
    } catch (e) {
      changes = new Map([...batch, ...changes]);
      throw e;
    }
  }

  async function read(options) {
    const started = generation;
    const begun = clock();
    const raw = await source.load(options);
    // The fixture directory carries its own (fictional) tenant for rehearsal.
    const { report, dataset, vm } = assemble(raw, { tenantKeys: configuredTenants });
    const summary = Object.fromEntries(Object.entries(report.counts).map(([t, c]) => [t, c.excluded]).filter(([, n]) => n));
    const waiting = pendingOf(report.counts);
    if (report.errors.length || Object.keys(waiting).length)
      log("data.validation", { source: kind, errors: report.errors.length, excluded: summary, pending: waiting });
    if (report.fatal) throw Error("数据校验失败：缺少有效设置记录");
    const refused = refusal(report.counts, { maxReject, maxPending });
    if (refused) throw Error(`数据表 ${refused.table} ${refused.kind === "pending" ? "待处理" : "被排除"}的行过多`);
    let signals = null;
    // Rows of unguarded tables that were dropped are not hidden: scope.mjs sends
    // the counts to the full-scope role and a count-free notice to everyone
    // else affected; health() reports `partial` for operators.
    const dropped = Object.fromEntries(["engagements", "samples"].map((t) => [t, report.counts[t].excluded]).filter(([, n]) => n));
    if (Object.keys(dropped).length) vm.meta.dataQuality = { ...vm.meta.dataQuality, dropped };
    if (computeSignals) {
      try {
        signals = computeSignals({ dataset, viewmodel: vm, asOf: dataset.asOf, policy: dataset.policy }) ?? [];
      } catch (e) {
        // Prompts are an aid; their failure must not take the workbench down.
        log("data.signals_failed", describe(e));
        signals = [];
      }
    }
    const readAt = clock();
    // The age of the oldest part, so reuse never outlives the TTL or the grace.
    const loadedAt = raw.reused ? entry.loadedAt : readAt;
    if (!raw.reused) loadMs = readAt - begun; // what the next complete read will take
    entry = { dataset, vm, signals, counts: report.counts, errors: report.errors, loadedAt, readAt, partial: Object.keys(dropped).length > 0 };
    // An event that arrived mid-load may not be reflected: reload soon.
    expiresAt = generation === started ? loadedAt + ttl : Math.min(loadedAt + ttl, readAt + debounce);
    failedAt = -Infinity;
    failingSince = null;
  }

  function startRefresh() {
    inflight ??= refresh()
      .catch((e) => {
        failedAt = clock();
        log("data.refresh_failed", { source: kind, ...describe(e) });
        throw e;
      })
      .finally(() => {
        inflight = null;
        if (failedAt !== -Infinity) failingSince ??= failedAt; // still failing: remember since when
      });
    return inflight;
  }

  // Reading the source takes seconds. While the data is still valid, a request
  // near the end of the TTL starts the next read without waiting for it, so
  // nobody has to wait at expiry. No answer is ever older than the TTL allows,
  // and a reload asked for by an event keeps its own, earlier schedule.
  // Only a signed-in person's request starts one: /healthz is probed day and
  // night and would otherwise shorten every cycle.
  function refreshAhead() {
    const due = entry.loadedAt + ttl;
    if (inflight || expiresAt !== due || clock() >= due) return;
    if (clock() - Math.max(failedAt, aheadFailedAt) < retry) return;
    if (clock() < due - Math.min(ttl / 4, AHEAD_MS + loadMs * 1.25)) return;
    unawaited = true;
    startRefresh().catch(() => {
      // Logged there. If no request waited for it, its failure must not hold
      // back the read a request needs: only the next read ahead pauses.
      aheadFailedAt = clock();
      if (unawaited) failedAt = -Infinity;
    });
  }

  async function current() {
    if (entry && clock() < expiresAt) return { entry, stale: false };
    // Single flight; after a failure, wait `retry` before asking the source again.
    if (inflight || clock() - failedAt >= retry) {
      unawaited = false;
      try {
        await startRefresh();
        return { entry, stale: false };
      } catch {
        // fall through to the grace window
      }
    }
    if (entry && clock() - entry.loadedAt <= ttl + grace) return { entry, stale: true };
    throw unavailable();
  }

  // What /healthz reports. It is probed day and night, and every read costs API
  // calls. While people work it behaves like their requests. After 15 minutes
  // without one it reads hourly, and once per TTL after a failed read, so an
  // outage is still found; the grace then runs from the first failed read.
  // Only the probe settles for older data: a person's request goes through
  // current() and waits for a new read.
  const IDLE_AFTER_MS = 15 * 60_000;
  const IDLE_READ_MS = 60 * 60_000;
  let usedAt = clock(); // last use by a person; a start counts, someone is watching
  let failingSince = null; // first failure since the last successful read
  async function probe() {
    if (clock() - usedAt < IDLE_AFTER_MS) return current();
    if (clock() >= (failingSince === null ? entry.loadedAt + Math.max(ttl, IDLE_READ_MS) : failedAt + ttl))
      await startRefresh().catch(() => {}); // logged there
    if (failingSince === null) return { entry, stale: false };
    if (entry && clock() - failingSince <= grace) return { entry, stale: true };
    throw unavailable();
  }

  // Sessions carry a principal from login; dense indexes and permissions may
  // have changed since, so every call re-derives it from the current data.
  function refreshPrincipal(principal, dataset) {
    const fresh = principal && principalFor(principal.staffCode, dataset);
    if (!allowed(fresh)) throw new DataError(403, "账号已停用或无权访问");
    return fresh;
  }

  async function verify(identity) {
    usedAt = clock(); // every signed-in request passes here, also in an outage
    const { entry: e, stale } = await current();
    if (live && stale) throw new DataError(503, "人员权限暂时无法刷新");
    const p = resolvePrincipal(identity, e.dataset);
    return allowed(p) ? p : null;
  }

  // Why a signed-in identity gets no principal. The message is for that person
  // (no config names, no one else's data); the code goes to the access log and
  // docs/deploy.md says what to fix for each. Same checks as principalFor() and
  // allowed(); it grants nothing.
  const DENIALS = {
    not_listed: "员工表中没有你的有效记录（账号未登记；或者是一线业务、大区经理但销售人员表中未填所属区域）。",
    no_role: "你的职务不在销售工作台的开通范围内。",
    inactive: "销售人员表中没有你的在职记录。",
    full_scope: "你的岗位可以查看全公司数据，需要单独批准后才能登录。",
  };
  async function denial(identity) {
    const { entry: e } = await current();
    if (resolvePrincipal(identity, e.dataset) && allowed(resolvePrincipal(identity, e.dataset))) return null;
    const s = e.dataset.staff.find((x) => x.openId && x.openId === identity?.openId);
    const code = !s || !e.dataset.tenantKeys.includes(identity.tenantKey) ? "not_listed"
      : ![0, 1, 2, 3].includes(s.role) ? "no_role"
        : !s.active ? "inactive"
          : s.role === 2 && live && !fullScope.has(s.code) ? "full_scope" : "not_listed";
    return { code, message: DENIALS[code] };
  }

  const iso = (ms) => new Date(ms).toISOString();

  // Initial load: configuration errors stop startup; an unreachable source
  // does not (requests get 503 until it recovers).
  try {
    await startRefresh();
  } catch (e) {
    if (e?.config) throw e;
  }

  return {
    source: kind,
    refresh() {
      changes.clear(); // asked for explicitly: read everything
      return startRefresh();
    },
    async principal(identity) {
      return verify(identity);
    },
    /** Reason an identity is refused ({code, message, hint}); null when it is allowed. */
    denial,
    async verifySession(identity, previous) {
      const p = await verify(identity);
      if (!p || previous?.staffCode !== p.staffCode) return null;
      refreshAhead(); // every signed-in request passes here
      return p;
    },
    async snapshot(principal) {
      const { entry: e, stale } = await current();
      const snap = scopeSnapshot(refreshPrincipal(principal, e.dataset), e.vm, e.signals);
      snap.meta = { ...snap.meta, loadedAt: iso(e.loadedAt), stale };
      return snap;
    },
    async matches(principal, query = {}) {
      const { entry: e } = await current();
      const record = authorizeCustomer(refreshPrincipal(principal, e.dataset), query.customer, e.vm);
      return filterMatches(record, {
        status: query.status ?? "",
        product: query.product ?? "",
        page: query.page ?? 0,
      });
    },
    /** Stable customer key for a browser id, re-authorised; null when out of scope. */
    async customer(principal, id) {
      const { entry: e } = await current();
      return customerRef(refreshPrincipal(principal, e.dataset), id, e.vm);
    },
    /** A visible task by its view-model id: {id, caseId, customer (stable code), salesId}; else null. */
    async task(principal, taskId) {
      const { entry: e } = await current();
      return taskRef(refreshPrincipal(principal, e.dataset), taskId, e.vm);
    },
    invalidate(event) {
      generation++;
      if (!entry) return;
      const { type = "unknown", tableId } = event ?? {};
      changes.set(type + "/" + (tableId ?? ""), { type, tableId });
      // Bursts of events collapse into one reload at most every `debounce` ms.
      expiresAt = ["user.deleted", "user.updated"].includes(event?.type) ? 0 : Math.min(expiresAt, Math.max(clock(), entry.readAt + debounce));
      log("data.invalidated", { type: String(event?.type ?? "unknown").slice(0, 64) });
    },
    async health() {
      try {
        const { entry: e, stale } = await probe();
        return {
          ok: true,
          source: kind,
          asOf: e.dataset.asOf,
          loadedAt: iso(e.loadedAt),
          stale,
          // Opportunity or sample rows were dropped: serving, but not everything.
          ...(e.partial && { partial: true }),
          rows: {
            sales: e.vm.sales.length,
            portfolio: e.vm.portfolio.length,
            samples: e.vm.samples.length,
            staff: e.counts.staff.valid,
            catalogLinks: e.counts.catalogLinks.valid,
          },
          validation: {
            errors: e.errors.length,
            excluded: Object.fromEntries(Object.entries(e.counts).map(([t, c]) => [t, c.excluded])),
            // Unassigned customers and prospects without an account code: someone has to act.
            pending: pendingOf(e.counts),
          },
        };
      } catch {
        return { ok: false, source: kind, ...(entry && { loadedAt: iso(entry.loadedAt) }) };
      }
    },
  };
}
