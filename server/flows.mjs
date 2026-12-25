// Form / approval write-back loop.
//
//   workbench → GET /crm/flow (authorise customer, issue one-time crm_ref)
//   → prefilled Feishu form → rep submits → bitable record-changed event
//   → server reads the record, matches crm_ref and the submitter → ledger.
//   Approvals started with uuid = crm_ref report outcomes via approval_instance.
//
// Opening a form is NOT completion: only a matched submission or an approval
// outcome changes the status. Prefilled values can be edited by the user, so
// the ref is the only thing trusted, and only together with the submitter.
import { dateIn } from "./data/sources/bitable.mjs";
import { randomBytes } from "node:crypto";
import { CHANNELS } from "./data/schema.mjs";

/** Values a flow URL may carry. Never anything taken from the browser as-is. */
export const PREFILL_SOURCES = Object.freeze([
  "crmRef", // one-time reference issued by this server
  "customerCode", // customer id after re-authorisation
  "customerName",
  "channel",
  "staffCode",
  "staffName",
  "taskId", // validated id format only; not authorised (see report)
  "asOf", // today's date in Asia/Shanghai, YYYY-MM-DD
]);

export const STATUS = Object.freeze({
  opened: "opened", // 已打开未提交
  submitted: "submitted", // 已提交
  pending: "pending", // 审批中
  approved: "approved", // 已通过
  rejected: "rejected", // 已退回
  canceled: "canceled", // 已撤回
  reverted: "reverted", // 已撤销
  rejectedSubmitter: "rejected_submitter", // 非本人提交，不计入
  expired: "expired", // 24 小时内未提交
});

const APPROVAL_STATUS = {
  PENDING: STATUS.pending,
  APPROVED: STATUS.approved,
  REJECTED: STATUS.rejected,
  CANCELED: STATUS.canceled,
  REVERTED: STATUS.reverted,
  DELETED: STATUS.canceled,
  OVERTIME_CLOSE: STATUS.canceled,
};
// Higher rank never regresses to a lower one (events arrive out of order).
const RANK = { opened: 0, expired: 0, submitted: 1, pending: 2, approved: 3, rejected: 3, canceled: 3, reverted: 3 };

// Flow names are what the UI shows and calls (e.g. 拜访记录, 寄样申请): Unicode
// letters and digits, "_" and "-", at most 32 characters, starting with a
// letter or digit. No whitespace, slashes or control characters, so a name is
// safe in logs and is always URL-encoded where it appears in a URL.
export const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,31}$/u;
const TASK_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PLACEHOLDER = /\{([A-Za-z]+)\}/g;

const CUSTOMER_SOURCES = ["customerCode", "customerName", "channel"];
// Roles that hold customers: front-line sales, region manager, full scope.
const CUSTOMER_ROLES = [0, 1, 2];
/** True when the flow's URL or prefill carries anything about a customer. */
const needsCustomer = (flow) =>
  [...flow.urlTemplate.matchAll(PLACEHOLDER)].map((m) => m[1]).concat(Object.values(flow.prefill)).some((s) => CUSTOMER_SOURCES.includes(s));

export class FlowError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "FlowError";
    this.status = status;
  }
}

export function hostAllowed(hostname, hosts) {
  const h = hostname.toLowerCase();
  return hosts.some((allowed) => h === allowed || h.endsWith("." + allowed));
}

/**
 * Validate the flows JSON (see config/flows.example.json).
 * @returns {Map<string, {name:string, kind:string, urlTemplate:string, prefill:Record<string,string>,
 *   watch:{appToken:string, tableId:string, refField:string}|null}>}
 */
export function loadFlowRegistry(raw, { hosts }) {
  const problems = [];
  const registry = new Map();
  const flows = raw?.flows;
  if (!flows || typeof flows !== "object" || Array.isArray(flows)) throw new FlowError(500, "流程配置缺少 flows 对象");
  for (const [name, f] of Object.entries(flows)) {
    const where = `流程 ${name}：`;
    if (!NAME_RE.test(name)) {
      problems.push(where + "名称只能是文字、数字、-、_，最长 32 个字符");
      continue;
    }
    if (!["form", "approval", "task"].includes(f?.kind)) problems.push(where + "kind 只能是 form、approval、task");
    let url;
    try {
      url = new URL(String(f?.urlTemplate ?? "").replace(PLACEHOLDER, "x"));
    } catch {
      problems.push(where + "urlTemplate 无效");
      continue;
    }
    if (url.protocol !== "https:") problems.push(where + "urlTemplate 必须是 https");
    if (!hostAllowed(url.hostname, hosts)) problems.push(where + `域名 ${url.hostname} 不在 CRM_FLOW_HOSTS 白名单`);
    const authority = String(f.urlTemplate).split("/").slice(0, 3).join("/");
    if (PLACEHOLDER.test(authority)) problems.push(where + "域名部分不能含占位符");
    PLACEHOLDER.lastIndex = 0;
    for (const [, source] of String(f.urlTemplate).matchAll(PLACEHOLDER))
      if (!PREFILL_SOURCES.includes(source)) problems.push(where + `未知占位符 {${source}}`);
    const prefill = f.prefill ?? {};
    if (typeof prefill !== "object" || Array.isArray(prefill)) problems.push(where + "prefill 必须是对象");
    for (const [param, source] of Object.entries(prefill)) {
      if (!param || typeof param !== "string") problems.push(where + "prefill 参数名无效");
      if (!PREFILL_SOURCES.includes(source)) problems.push(where + `prefill.${param} 的来源 ${source} 不在允许列表`);
    }
    let watch = null;
    if (f.watch) {
      const { appToken, tableId, refField } = f.watch;
      if (!SAFE_ID.test(appToken ?? "") || !SAFE_ID.test(tableId ?? "") || typeof refField !== "string" || !refField)
        problems.push(where + "watch 需要 appToken、tableId、refField");
      else watch = Object.freeze({ appToken, tableId, refField });
    }
    if (f.kind === "form" && !watch) problems.push(where + "form 流程必须配置 watch，否则无法确认提交");
    registry.set(name, Object.freeze({ name, kind: f.kind, urlTemplate: f.urlTemplate, prefill: Object.freeze({ ...prefill }), watch }));
  }
  if (problems.length) throw new FlowError(500, "流程配置无效：\n" + problems.map((p) => "  - " + p).join("\n"));
  return registry;
}

/** Expand a flow URL from server-side values; every value is URL-encoded. */
export function expandUrl(flow, values, hosts) {
  const href = flow.urlTemplate.replace(PLACEHOLDER, (_, source) => encodeURIComponent(values[source] ?? ""));
  const url = new URL(href);
  for (const [param, source] of Object.entries(flow.prefill)) url.searchParams.set(param, values[source] ?? "");
  const template = new URL(flow.urlTemplate.replace(PLACEHOLDER, "x"));
  if (url.protocol !== "https:" || url.host !== template.host || !hostAllowed(url.hostname, hosts))
    throw new FlowError(500, "流程网址无效");
  return url.href;
}

/**
 * In-memory ledger. Interface: {open, get, markSubmitted, markOutcome, listFor,
 * openEntries, sweep} so a shared store can replace it.
 */
export function createLedger({ ttlMs = 24 * 3600_000, lateMs = 3600_000, retainMs = 7 * 24 * 3600_000, max = 100_000, now = Date.now } = {}) {
  /** @type {Map<string, object>} */
  const byRef = new Map();

  const current = (e) => {
    if (e.status === STATUS.opened && now() - e.openedAt >= ttlMs) e.status = STATUS.expired;
    return e;
  };

  function sweep() {
    const t = now();
    for (const [ref, e] of byRef) {
      current(e);
      if (t - e.openedAt >= retainMs) byRef.delete(ref);
    }
  }

  return {
    open({ flow, staffCode, openId, customer, task }) {
      if (byRef.size >= max) sweep();
      while (byRef.size >= max) byRef.delete(byRef.keys().next().value);
      const entry = {
        ref: randomBytes(16).toString("base64url"),
        flow,
        staffCode,
        openId,
        customer,
        task: task ?? null,
        openedAt: now(),
        status: STATUS.opened,
        recordId: null,
        outcomeAt: 0,
      };
      byRef.set(entry.ref, entry);
      return entry;
    },
    get(ref) {
      const e = typeof ref === "string" ? byRef.get(ref) : undefined;
      return e ? current(e) : null;
    },
    /** @returns {{ok:boolean, reason?:string, entry?:object}} */
    markSubmitted(ref, { openId, recordId, createdAt }) {
      const e = this.get(ref);
      if (!e) return { ok: false, reason: "unknown" };
      if (e.status === STATUS.rejectedSubmitter) return { ok: false, reason: "rejected_submitter", entry: e };
      if (e.status === STATUS.expired) {
        // The limit is on when the form was submitted (the record's creation
        // time, set by Feishu), not on when we came to hear of it.
        const inTime = Number.isFinite(createdAt) && createdAt >= e.openedAt && createdAt - e.openedAt < ttlMs;
        if (!inTime) return { ok: false, reason: "expired", entry: e };
        e.status = STATUS.opened;
      }
      if (e.recordId && e.recordId !== recordId) return { ok: false, reason: "ref_reused", entry: e };
      if (!openId || openId !== e.openId) {
        if (e.status !== STATUS.opened) return { ok: false, reason: "submitter", entry: e };
        e.status = STATUS.rejectedSubmitter;
        return { ok: false, reason: "submitter", entry: e };
      }
      if (RANK[e.status] >= RANK.submitted) {
        e.recordId ??= recordId;
        return { ok: true, duplicate: true, entry: e };
      }
      e.status = STATUS.submitted;
      e.recordId = recordId;
      return { ok: true, entry: e };
    },
    /** Approval outcome; `at` (ms) orders events of equal rank. */
    markOutcome(ref, feishuStatus, at = 0) {
      const e = this.get(ref);
      const next = APPROVAL_STATUS[feishuStatus];
      if (!e || !next) return { ok: false, reason: e ? "status" : "unknown" };
      if (e.status === STATUS.rejectedSubmitter) return { ok: false, reason: "rejected_submitter", entry: e };
      const rank = RANK[e.status] ?? 0;
      if (RANK[next] < rank || (RANK[next] === rank && rank === 3 && at < e.outcomeAt))
        return { ok: true, duplicate: true, entry: e };
      e.status = next;
      if (RANK[next] === 3) e.outcomeAt = at;
      return { ok: true, entry: e };
    },
    listFor(staffCode, sinceMs) {
      const out = [];
      for (const e of byRef.values()) if (e.staffCode === staffCode && e.openedAt >= sinceMs) out.push(current(e));
      return out;
    },
    /** Refs a submission may still arrive for: open ones, and those expired within `lateMs`. */
    openEntries() {
      const t = now();
      return [...byRef.values()]
        .map(current)
        .filter((e) => e.status === STATUS.opened || (e.status === STATUS.expired && t - e.openedAt < ttlMs + lateMs));
    },
    sweep,
    get size() {
      return byRef.size;
    },
  };
}

/** Text of a bitable cell: plain string or [{text}] segments. */
export function cellText(v) {
  if (typeof v === "string") return v.trim();
  if (Array.isArray(v)) return v.map((s) => (typeof s === "string" ? s : (s?.text ?? ""))).join("").trim();
  if (v && typeof v === "object" && typeof v.text === "string") return v.text.trim();
  return "";
}

/**
 * @param {{registry:ReturnType<typeof loadFlowRegistry>, ledger:ReturnType<typeof createLedger>,
 *   data:import("./types.mjs").DataService, feishu:any, hosts:string[], log?:Function, now?:()=>number}} deps
 */
export function createFlows({ registry, ledger, data, feishu, hosts, log = () => {}, now = Date.now }) {
  const event = (msg, fields = {}) => log({ time: new Date(now()).toISOString(), level: "info", msg, ...fields });

  async function authoriseCustomer(principal, customer) {
    // Prefer a dedicated method once the data layer offers one.
    if (typeof data.customer === "function") {
      const c = await data.customer(principal, customer);
      if (!c) throw new FlowError(404, "客户不存在或无权访问");
      // The data layer gives the channel as its number; a form option is matched by its text.
      return { code: String(c.code ?? customer), name: String(c.name ?? ""), channel: String(CHANNELS[c.channel] ?? "") };
    }
    try {
      const r = await data.matches(principal, { customer, status: "", product: "", page: 0 });
      return { code: customer, name: String(r?.customer ?? ""), channel: String(r?.channel ?? "") };
    } catch (err) {
      if (err?.status === 403 || err?.status === 404) throw new FlowError(404, "客户不存在或无权访问");
      throw err;
    }
  }

  /** @returns {Promise<{url:string, entry:object}>} */
  async function open(session, { name, customer, task }) {
    if (typeof name !== "string" || !NAME_RE.test(name)) throw new FlowError(400, "参数无效");
    // Exact lookup: no case folding or normalization, so a name maps to one flow.
    const flow = registry.get(name);
    if (!flow) throw new FlowError(404, "流程尚未接入");
    if (task !== undefined && !TASK_RE.test(task)) throw new FlowError(400, "参数无效");
    // A flow that carries nothing about a customer (registering a new one) may
    // be opened without one. A customer that is given is always authorised.
    const given = customer !== undefined && customer !== "";
    if (!given && needsCustomer(flow)) throw new FlowError(400, "该流程需要从客户页面打开");
    // Without a customer there is no customer check to stand on, so the role is
    // checked instead: only roles that hold customers may register one. R&D
    // (role 3) gets the same 404 as for any flow before this entry existed.
    if (!given && !CUSTOMER_ROLES.includes(session.principal?.role)) throw new FlowError(404, "流程尚未接入");
    const c = given ? await authoriseCustomer(session.principal, customer) : { code: "", name: "", channel: "" };
    const entry = ledger.open({
      flow: flow.name,
      staffCode: session.principal.staffCode,
      openId: session.identity.openId,
      customer: given ? customer : null,
      task,
    });
    const url = expandUrl(
      flow,
      {
        crmRef: entry.ref,
        customerCode: c.code,
        customerName: c.name,
        channel: c.channel,
        staffCode: session.principal.staffCode,
        staffName: session.principal.name ?? "",
        taskId: task ?? "",
        asOf: dateIn(now()),
      },
      hosts,
    );
    return { url, entry };
  }

  /** What the browser may know about the registered flows: names and kinds, never URLs. */
  const catalog = () => Object.fromEntries([...registry.values()].map((f) => [f.name, { kind: f.kind, via: "server" }]));

  function list(session, days = 7) {
    return ledger
      .listFor(session.principal.staffCode, now() - days * 24 * 3600_000)
      .sort((a, b) => b.openedAt - a.openedAt)
      .map((e) => ({
        flow: e.flow,
        customer: e.customer,
        task: e.task,
        openedAt: new Date(e.openedAt).toISOString(),
        status: e.status,
      }));
  }

  const watchedBy = (appToken, tableId) =>
    [...registry.values()].filter((f) => f.watch?.appToken === appToken && f.watch?.tableId === tableId);

  // Several flows may share one table (e.g. two forms of the same base), even
  // the same ref column: the ref decides which flow a record belongs to.
  function applySubmission(flows, record, onlyRefs) {
    let unknown = null;
    for (const flow of flows) {
      const ref = cellText(record.fields?.[flow.watch.refField]);
      if (!ref) continue;
      if (onlyRefs && !onlyRefs.has(ref)) continue;
      const entry = ledger.get(ref);
      if (!entry || entry.flow !== flow.name) {
        unknown ??= flow.name;
        continue;
      }
      const result = ledger.markSubmitted(ref, { openId: record.created_by?.id, recordId: record.record_id, createdAt: record.created_time });
      if (!result.ok) {
        event("flow." + result.reason, { flow: flow.name, staffCode: entry.staffCode, level: "warn" });
        return false;
      }
      if (!result.duplicate) event("flow.submitted", { flow: flow.name, staffCode: entry.staffCode });
      return !result.duplicate;
    }
    if (unknown) event("flow.unknown_ref", { flow: unknown });
    return false;
  }

  async function onRecordChanged(e) {
    const flows = watchedBy(e.file_token, e.table_id);
    if (!flows.length) return 0;
    const ids = [
      ...new Set(
        (Array.isArray(e.action_list) ? e.action_list : [])
          .filter((a) => a?.action !== "record_deleted" && typeof a?.record_id === "string")
          .map((a) => a.record_id),
      ),
    ];
    let changed = 0;
    for (let i = 0; i < ids.length; i += 100) {
      const records = await feishu.batchGetRecords(e.file_token, e.table_id, ids.slice(i, i + 100));
      for (const r of records) if (applySubmission(flows, r)) changed++;
    }
    return changed;
  }

  function onApproval(e) {
    const ref = typeof e.uuid === "string" ? e.uuid : "";
    if (!ref || !ledger.get(ref)) return 0;
    const at = Number(e.operate_time ?? e.instance_operate_time) || 0;
    const result = ledger.markOutcome(ref, e.status, at);
    if (result.ok && !result.duplicate) {
      event("flow.outcome", { flow: result.entry.flow, staffCode: result.entry.staffCode, status: result.entry.status });
      return 1;
    }
    return 0;
  }

  /** Handle a verified Feishu event ({type, body}); safe under redelivery. */
  async function onEvent({ type, body }) {
    const e = body?.event ?? {};
    let changed = 0;
    if (type === "drive.file.bitable_record_changed_v1") changed = await onRecordChanged(e);
    else if (type === "approval_instance") changed = onApproval(e);
    if (changed) await data.invalidate({ type: "flow", count: changed, tableId: e.table_id });
    return changed;
  }

  let running = null;
  /** Re-read watched tables for refs still "opened" or just expired (missed events). Single-flight. */
  function reconcile() {
    running ??= (async () => {
      ledger.sweep();
      const open = ledger.openEntries();
      if (!open.length) return 0;
      const names = new Set(open.map((e) => e.flow));
      const refs = new Set(open.map((e) => e.ref));
      const tables = new Map();
      for (const f of registry.values()) {
        if (!f.watch || !names.has(f.name)) continue;
        const key = f.watch.appToken + "/" + f.watch.tableId;
        if (!tables.has(key)) tables.set(key, { ...f.watch, flows: [] });
        tables.get(key).flows.push(f);
      }
      let changed = 0;
      for (const t of tables.values()) {
        const before = changed;
        const fields = [...new Set(t.flows.map((f) => f.watch.refField))];
        const filter =
          fields.length === 1
            ? { conjunction: "and", conditions: [{ field_name: fields[0], operator: "isNotEmpty", value: [] }] }
            : undefined;
        for await (const r of feishu.bitableRecords(t.appToken, t.tableId, { fieldNames: fields, filter, automaticFields: true }))
          if (applySubmission(t.flows, r, refs)) changed++;
        if (changed > before)
          await data.invalidate({ type: "flow", count: changed - before, tableId: t.tableId });
      }
      event("flow.reconciled", { changed });
      return changed;
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return { open, list, catalog, onEvent, reconcile, registry };
}
