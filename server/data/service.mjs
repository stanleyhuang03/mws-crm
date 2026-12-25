// DataService facade (see server/types.mjs). Loads the configured source,
// validates, builds the view-model and caches it. A failed refresh may serve
// the previous data, flagged stale, only within a bounded grace window; after
// that it is 503. Demo data is never substituted for a failing source.
import { withKingdee, readKingdeeMapping } from "../kingdee/source.mjs";
import { validateDataset } from "./schema.mjs";
import { buildViewModel } from "./viewmodel.mjs";
import { deriveFromShipments } from "./shipments.mjs";
import {
  DataError, principalFor, resolvePrincipal, scopeSnapshot, authorizeCustomer, filterMatches, customerRef, taskRef,
} from "./scope.mjs";
import { createFixtureSource } from "./sources/fixture.mjs";
import { createSyntheticSource } from "./sources/synthetic.mjs";
import { createBitableSource, readMapping } from "./sources/bitable.mjs";

const seconds = (raw, fallback, name) => {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw Error(name + " 必须是非负秒数");
  return n * 1000;
};
const list = (raw) => String(raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const pendingOf = (counts) => Object.fromEntries(Object.entries(counts).map(([t, c]) => [t, c.pending]).filter(([, n]) => n));
const unavailable = () => new DataError(503, "业务数据暂时不可用，请稍后重试");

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
  const dataset = report.dataset.shipments ? deriveFromShipments(report.dataset) : report.dataset;
  return { report, dataset, vm: buildViewModel(dataset) };
}

// signals.mjs is owned by another module and may not exist yet.
async function loadComputeSignals() {
  try {
    return (await import("./signals.mjs")).computeSignals ?? null;
  } catch (e) {
    if (e?.code === "ERR_MODULE_NOT_FOUND" && String(e.message).includes("signals.mjs")) return null;
    throw e;
  }
}

/**
 * @param {{config?: object, feishu?: import("../types.mjs").FeishuClient, env?: Record<string,string|undefined>,
 *   source?: {name:string, load:() => Promise<object>}, clock?: () => number,
 *   log?: (event: string, detail: object) => void}} opts
 * @returns {Promise<import("../types.mjs").DataService & {refresh: () => Promise<void>}>}
 */
export async function createDataService({
  config = {}, feishu, env = process.env, source, clock = Date.now, log = () => {}, computeSignals,
} = {}) {
  if (computeSignals === undefined) computeSignals = await loadComputeSignals();
  let kind = source?.name ?? config.dataSource ?? env.CRM_DATA_SOURCE ?? "bitable";
  if (!source) {
    if (kind === "fixture") source = createFixtureSource({ env });
    else if (kind === "synthetic") source = createSyntheticSource({ env });
    else if (kind === "bitable") {
      if (!feishu) throw Error("bitable 数据源需要飞书客户端");
      const externalShipments = env.CRM_KINGDEE_MAPPING
        ? (await readKingdeeMapping(env.CRM_KINGDEE_MAPPING)).shipments?.enabled === true : false;
      source = createBitableSource({
        feishu, clock, asOf: env.CRM_AS_OF || undefined,
        mapping: await readMapping(config.bitableMapping ?? env.CRM_BITABLE_MAPPING, { externalShipments }),
      });
    } else throw Error("未知数据源 " + kind);
  }
  if (env.CRM_KINGDEE_MAPPING) {
    if (kind !== "bitable") throw Error("金蝶映射仅适用于员工多维表格源");
    source = await withKingdee(source, env);
    kind = source.name;
  }
  const live = kind === "bitable" || kind === "bitable+kingdee";
  const fullScope = new Set(list(env.CRM_FULL_SCOPE_STAFF_CODES));
  const allowed = p => p && (!live || p.role !== 2 || fullScope.has(p.staffCode));
  const ttl = seconds(config.dataTtlSeconds ?? env.CRM_DATA_TTL_SECONDS, 300_000, "CRM_DATA_TTL_SECONDS");
  const grace = seconds(config.dataGraceSeconds ?? env.CRM_DATA_GRACE_SECONDS, 900_000, "CRM_DATA_GRACE_SECONDS");
  const retry = seconds(config.dataRetrySeconds ?? env.CRM_DATA_RETRY_SECONDS, 15_000, "CRM_DATA_RETRY_SECONDS");
  const debounce = seconds(config.dataDebounceSeconds ?? env.CRM_DATA_DEBOUNCE_SECONDS, 5_000, "CRM_DATA_DEBOUNCE_SECONDS");
  // A sync job that half-failed must not silently shrink everyone's book.
  // A typo (e.g. "0,2") must not turn the guard off: NaN never compares greater.
  const rawReject = config.dataMaxRejectRatio ?? env.CRM_DATA_MAX_REJECT_RATIO;
  const maxReject = rawReject === undefined || rawReject === "" ? 0.2 : Number(rawReject);
  if (!(maxReject >= 0 && maxReject <= 1)) throw Error("CRM_DATA_MAX_REJECT_RATIO 必须是 0–1 之间的小数");
  const rawPending = config.dataMaxPendingRatio ?? env.CRM_DATA_MAX_PENDING_RATIO;
  const maxPending = rawPending === undefined || rawPending === "" ? 0.5 : Number(rawPending);
  if (!(maxPending >= 0 && maxPending <= 1)) throw Error("CRM_DATA_MAX_PENDING_RATIO 必须是 0–1 之间的小数");
  const configuredTenants = config.tenantKeys?.length ? [...config.tenantKeys] : list(env.FEISHU_TENANT_KEYS);

  let entry = null; // {dataset, vm, counts, errors, loadedAt}
  let expiresAt = 0;
  let inflight = null;
  let failedAt = -Infinity;
  let generation = 0; // bumped by invalidate(); detects events during a load

  async function refresh() {
    const started = generation;
    const raw = await source.load();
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
        log("data.signals_failed", { reason: e?.message ?? String(e) });
        signals = [];
      }
    }
    const loadedAt = clock();
    if (raw.stats?.kingdee?.shipments) vm.meta.amountBasis = "net-shipments";
    entry = { dataset, vm, signals, counts: report.counts, errors: report.errors, loadedAt, partial: Object.keys(dropped).length > 0 };
    // An event that arrived mid-load may not be reflected: reload soon.
    expiresAt = loadedAt + (generation === started ? ttl : debounce);
    failedAt = -Infinity;
  }

  function startRefresh() {
    inflight ??= refresh()
      .catch((e) => {
        failedAt = clock();
        log("data.refresh_failed", { source: kind, reason: e?.message ?? String(e), code: e?.code });
        throw e;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  async function current() {
    if (entry && clock() < expiresAt) return { entry, stale: false };
    // Single flight; after a failure, wait `retry` before asking the source again.
    if (inflight || clock() - failedAt >= retry) {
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

  // Sessions carry a principal from login; dense indexes and permissions may
  // have changed since, so every call re-derives it from the current data.
  function refreshPrincipal(principal, dataset) {
    const fresh = principal && principalFor(principal.staffCode, dataset);
    if (!allowed(fresh)) throw new DataError(403, "账号已停用或无权访问");
    return fresh;
  }

  async function verify(identity) {
    const { entry: e, stale } = await current();
    if (live && stale) throw new DataError(503, "人员权限暂时无法刷新");
    const p = resolvePrincipal(identity, e.dataset);
    return allowed(p) ? p : null;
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
    refresh: startRefresh,
    async principal(identity) {
      return verify(identity);
    },
    async verifySession(identity, previous) {
      const p = await verify(identity);
      return p && previous?.staffCode === p.staffCode ? p : null;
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
      // Bursts of events collapse into one reload at most every `debounce` ms.
      expiresAt = ["user.deleted", "user.updated"].includes(event?.type) ? 0 : Math.min(expiresAt, Math.max(clock(), entry.loadedAt + debounce));
      log("data.invalidated", { type: String(event?.type ?? "unknown").slice(0, 64) });
    },
    async health() {
      try {
        const { entry: e, stale } = await current();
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
