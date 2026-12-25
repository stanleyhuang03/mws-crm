import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { loadConfig } from "../server/config.mjs";
import { createApp } from "../server/http.mjs";
import { createSessionStore, createCookies } from "../server/sessions.mjs";
import { createFlows, createLedger, loadFlowRegistry, expandUrl, cellText } from "../server/flows.mjs";
import { encrypt, sign } from "../server/feishu/events.mjs";

const ENV = {
  CRM_BASE_URL: "https://crm.example.com",
  FEISHU_APP_ID: "cli_test",
  FEISHU_APP_SECRET: "secret",
  FEISHU_TENANT_KEYS: "tenant-ok",
  SESSION_SECRET: "s".repeat(40),
  SESSION_TTL_MINUTES: "10080",
  FEISHU_EVENT_VERIFICATION_TOKEN: "vt",
  FEISHU_EVENT_ENCRYPT_KEY: "ek",
};
const HOSTS = ["feishu.cn"];
const FLOWS = {
  flows: {
    visit: {
      kind: "form",
      urlTemplate: "https://acme.feishu.cn/share/base/form/shrcnVISIT",
      prefill: { "prefill_CRM编号": "crmRef", "prefill_客户": "customerName", code: "customerCode", task: "taskId" },
      watch: { appToken: "bascnAPP", tableId: "tblVISIT", refField: "CRM编号" },
    },
    quote: {
      kind: "approval",
      urlTemplate: "https://applink.feishu.cn/client/approval/{customerCode}",
      prefill: {},
    },
  },
};
const STAFF = { staffCode: "S001", role: 0, person: 0, region: 0, name: "王五" };
const OTHER = { staffCode: "S002", role: 0, person: 1, region: 0, name: "赵六" };
const CUSTOMERS = { C1: { customer: '恶意&name=x#"<客户>', channel: "经销商", ch: 1 }, C2: { customer: "乙", channel: "终端", ch: 2 } };
// S002 may only see C2.
const mayOpen = (p, customer) => (p.staffCode === "S001" ? ["C1", "C2"] : ["C2"]).includes(customer);

async function setup(flowsConfig = FLOWS) {
  const config = loadConfig(ENV);
  const clock = { t: Date.UTC(2026, 11, 18, 2) };
  const now = () => clock.t;
  const logs = [];
  const invalidated = [];
  const records = new Map(); // record_id -> record (table tblVISIT)
  const calls = { batchGet: 0, search: 0 };
  const data = {
    principal: async () => STAFF,
    snapshot: async () => ({}),
    matches: async (p, q) => {
      if (!mayOpen(p, q.customer)) throw Object.assign(new Error("无权访问"), { status: 404 });
      const { ch, ...shown } = CUSTOMERS[q.customer];
      return { ...shown, rows: [], total: 0, offset: 0 };
    },
    // As the real service answers (scope.mjs customerRef): the channel is its number.
    customer: async (p, id) => (mayOpen(p, id) ? { code: id, name: CUSTOMERS[id].customer, channel: CUSTOMERS[id].ch } : null),
    invalidate: (e) => void invalidated.push(e),
    health: async () => ({ ok: true, source: "fake" }),
  };
  const feishu = {
    async batchGetRecords(app, table, ids) {
      calls.batchGet++;
      assert.equal(app + "/" + table, "bascnAPP/tblVISIT");
      return ids.map((id) => records.get(id)).filter(Boolean);
    },
    async *bitableRecords(app, table, opts) {
      calls.search++;
      assert.equal(opts.automaticFields, true);
      yield* records.values();
    },
  };
  const registry = loadFlowRegistry(flowsConfig, { hosts: HOSTS });
  const ledger = createLedger({ now });
  const flows = createFlows({ registry, ledger, data, feishu, hosts: HOSTS, log: (e) => logs.push(e), now });
  const sessions = createSessionStore({ ttlMs: config.sessionTtlMs, now });
  const app = createApp({ config, feishu, sessions, data, assets: new Map([["index.html", '<div data-view="static">']]), flows, log: (e) => logs.push(e), now });
  const server = createServer(app).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const cookies = createCookies({ secret: config.sessionSecret, secure: true });
  const login = (principal = STAFF, openId = "ou_s001") => {
    const s = sessions.create({ identity: { openId, tenantKey: "tenant-ok" }, principal });
    return cookies.session.set(s.id, 60).split(";")[0];
  };
  const req = (path, { cookie, headers = {}, ...init } = {}) =>
    fetch(base + path, { redirect: "manual", ...init, headers: { ...(cookie ? { cookie } : {}), ...headers } });
  const open = async (cookie, query) => {
    const res = await req("/crm/flow?" + query, { cookie });
    assert.equal(res.status, 302, query);
    const url = new URL(res.headers.get("location"));
    return { url, ref: url.searchParams.get("prefill_CRM编号") };
  };
  const event = async (payload) => {
    const body = JSON.stringify({ encrypt: encrypt(JSON.stringify(payload), "ek") });
    const timestamp = String(Math.floor(clock.t / 1000));
    const res = await req("/crm/feishu/events", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-lark-request-timestamp": timestamp,
        "x-lark-request-nonce": "n",
        "x-lark-signature": sign({ timestamp, nonce: "n", encryptKey: "ek", rawBody: Buffer.from(body) }),
      },
    });
    assert.equal(res.status, 200);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  let seq = 0;
  const recordChanged = (recordIds) =>
    event({
      schema: "2.0",
      header: { event_id: "e" + ++seq, token: "vt", event_type: "drive.file.bitable_record_changed_v1", tenant_key: "tenant-ok" },
      event: { file_token: "bascnAPP", table_id: "tblVISIT", action_list: recordIds.map((record_id) => ({ record_id, action: "record_added" })) },
    });
  const approval = (uuid, status, at) =>
    event({
      uuid: "a" + ++seq,
      token: "vt",
      type: "event_callback",
      event: { type: "approval_instance", tenant_key: "tenant-ok", uuid, status, instance_code: "I", operate_time: String(at) },
    });
  const statusOf = async (cookie) => (await (await req("/crm/flows", { cookie })).json()).flows;
  return { clock, logs, invalidated, records, calls, ledger, flows, login, req, open, recordChanged, approval, statusOf, close: () => server.close() };
}

const record = (id, ref, openId) => ({
  record_id: id,
  fields: { CRM编号: [{ type: "text", text: ref }] },
  created_by: { id: openId },
});

test("registry: host allow-list and allowed sources only", () => {
  const bad = (flow) => () => loadFlowRegistry({ flows: { x: flow } }, { hosts: HOSTS });
  const watch = { appToken: "a", tableId: "t", refField: "f" };
  assert.throws(bad({ kind: "form", urlTemplate: "https://evil.example/f", watch }), /白名单/);
  assert.throws(bad({ kind: "form", urlTemplate: "https://feishu.cn.evil.example/f", watch }), /白名单/);
  assert.throws(bad({ kind: "form", urlTemplate: "http://acme.feishu.cn/f", watch }), /https/);
  assert.throws(bad({ kind: "form", urlTemplate: "https://{customerName}.feishu.cn/f", watch }), /占位符|白名单/);
  assert.throws(bad({ kind: "form", urlTemplate: "https://acme.feishu.cn/f", prefill: { a: "query.customer" }, watch }), /来源/);
  assert.throws(bad({ kind: "form", urlTemplate: "https://acme.feishu.cn/f" }), /watch/);
  assert.throws(bad({ kind: "mail", urlTemplate: "https://acme.feishu.cn/f", watch }), /kind/);
  assert.equal(loadFlowRegistry(FLOWS, { hosts: HOSTS }).size, 2);
});

test("expandUrl encodes hostile values and cannot change the host", () => {
  const registry = loadFlowRegistry(FLOWS, { hosts: HOSTS });
  const url = new URL(expandUrl(registry.get("quote"), { customerCode: "../../x?y=1#z" }, HOSTS));
  assert.equal(url.host, "applink.feishu.cn");
  assert.equal(url.pathname, "/client/approval/..%2F..%2Fx%3Fy%3D1%23z");
  assert.equal(url.search + url.hash, "");
  assert.equal(cellText([{ text: "a" }, { text: "b" }]), "ab");
});

test("GET /crm/flow: auth, validation, prefill encoding, ledger entry", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const anon = await ctx.req("/crm/flow?name=visit&customer=C1");
  assert.equal(anon.status, 302);
  assert.equal(anon.headers.get("location"), "/crm/auth/login");
  assert.equal(ctx.ledger.size, 0);

  const cookie = ctx.login();
  const { url, ref } = await ctx.open(cookie, "name=visit&customer=C1&task=T-9");
  assert.equal(url.origin + url.pathname, "https://acme.feishu.cn/share/base/form/shrcnVISIT");
  assert.match(ref, /^[A-Za-z0-9_-]{22}$/, "128-bit url-safe ref");
  assert.equal(url.searchParams.get("prefill_客户"), CUSTOMERS.C1.customer, "hostile name round-trips as one value");
  assert.equal(url.searchParams.get("name"), null, "no parameter injection");
  assert.equal(url.hash, "");
  assert.equal(url.searchParams.get("code"), "C1");
  assert.equal(url.searchParams.get("task"), "T-9");
  assert.deepEqual([...url.searchParams.keys()].sort(), ["code", "prefill_CRM编号", "prefill_客户", "task"].sort());

  const second = await ctx.open(cookie, "name=visit&customer=C1");
  assert.notEqual(second.ref, ref, "one ref per opening");

  for (const [q, status] of [
    ["name=nope&customer=C1", 404],
    ["name=visit", 400],
    ["name=visit&customer=C1&task=bad%20id", 400],
    ["name=visit&customer=C1&extra=1", 400],
    ["name=visit&customer=C1&customer=C2", 400],
  ]) {
    const res = await ctx.req("/crm/flow?" + q, { cookie });
    assert.equal(res.status, status, q);
  }
  await ctx.req("/crm/flow?name=" + encodeURIComponent("张三 13800000000") + "&customer=C1", { cookie });
  const notes = ctx.logs.filter((l) => l.route === "/crm/flow" && l.note).map((l) => l.note);
  assert.deepEqual([...new Set(notes)], ["visit"], "only registered names are logged");
  const html = await ctx.req("/crm/flow?name=nope&customer=C1", { cookie, headers: { accept: "text/html" } });
  assert.match(await html.text(), /流程尚未接入/);
  assert.equal(ctx.ledger.size, 2);
  assert.doesNotMatch(JSON.stringify(ctx.logs), new RegExp(ref));
});

test("customer outside the caller's scope → 404 and no ledger entry", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login(OTHER, "ou_s002");
  const res = await ctx.req("/crm/flow?name=visit&customer=C1", { cookie });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "客户不存在或无权访问" });
  assert.equal(ctx.ledger.size, 0);
});

test("submission event: match, duplicate delivery, wrong submitter, unknown ref", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login();
  const a = await ctx.open(cookie, "name=visit&customer=C1");
  const b = await ctx.open(cookie, "name=visit&customer=C2");
  assert.deepEqual((await ctx.statusOf(cookie)).map((e) => e.status), ["opened", "opened"]);

  ctx.records.set("rec1", record("rec1", a.ref, "ou_s001"));
  await ctx.recordChanged(["rec1"]);
  await ctx.recordChanged(["rec1"]); // redelivery with a new event id
  assert.equal(ctx.ledger.get(a.ref).status, "submitted");
  assert.equal(ctx.invalidated.filter((e) => e.type === "flow").length, 1, "duplicate does not re-invalidate");

  ctx.records.set("rec2", record("rec2", b.ref, "ou_intruder"));
  await ctx.recordChanged(["rec2"]);
  assert.equal(ctx.ledger.get(b.ref).status, "rejected_submitter");
  assert.ok(ctx.logs.some((l) => l.msg === "flow.submitter" && l.level === "warn"));
  // The rightful owner cannot revive a ref someone else used.
  ctx.records.set("rec3", record("rec3", b.ref, "ou_s001"));
  await ctx.recordChanged(["rec3"]);
  assert.equal(ctx.ledger.get(b.ref).status, "rejected_submitter");

  ctx.records.set("rec4", record("rec4", "forged-ref-value-000000", "ou_s001"));
  await ctx.recordChanged(["rec4"]);
  assert.ok(ctx.logs.some((l) => l.msg === "flow.unknown_ref"));
  assert.doesNotMatch(JSON.stringify(ctx.logs), new RegExp(a.ref));
});

test("approval outcome before submission does not regress; later outcomes ordered", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login();
  const { ref } = await ctx.open(cookie, "name=visit&customer=C1");
  await ctx.approval(ref, "APPROVED", 2000);
  assert.equal(ctx.ledger.get(ref).status, "approved");
  ctx.records.set("rec1", record("rec1", ref, "ou_s001"));
  await ctx.recordChanged(["rec1"]);
  assert.equal(ctx.ledger.get(ref).status, "approved", "late submission event keeps the outcome");
  await ctx.approval(ref, "PENDING", 1000);
  assert.equal(ctx.ledger.get(ref).status, "approved");
  await ctx.approval(ref, "REJECTED", 1500); // older than APPROVED
  assert.equal(ctx.ledger.get(ref).status, "approved");
  await ctx.approval(ref, "REVERTED", 3000);
  assert.equal(ctx.ledger.get(ref).status, "reverted");
  await ctx.approval("not-a-ref", "APPROVED", 1);
});

test("opened refs expire after 24 h and are not accepted afterwards", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login();
  const { ref } = await ctx.open(cookie, "name=visit&customer=C1");
  ctx.clock.t += 24 * 3600_000;
  assert.equal((await ctx.statusOf(cookie))[0].status, "expired");
  ctx.records.set("rec1", record("rec1", ref, "ou_s001"));
  await ctx.recordChanged(["rec1"]);
  assert.equal(ctx.ledger.get(ref).status, "expired");
  ctx.clock.t += 7 * 24 * 3600_000;
  ctx.ledger.sweep();
  assert.equal(ctx.ledger.size, 0, "retention is bounded");
});

test("a form submitted within 24 h counts even when we hear of it later", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login();
  const openedAt = ctx.clock.t;
  const byReconcile = await ctx.open(cookie, "name=visit&customer=C1");
  const byEvent = await ctx.open(cookie, "name=visit&customer=C2");
  const late = await ctx.open(cookie, "name=visit&customer=C2");
  const at = (minutes) => openedAt + 24 * 3600_000 + minutes * 60_000;
  ctx.records.set("recA", { ...record("recA", byReconcile.ref, "ou_s001"), created_time: at(-10) });
  ctx.records.set("recB", { ...record("recB", byEvent.ref, "ou_s001"), created_time: at(-10) });
  ctx.records.set("recC", { ...record("recC", late.ref, "ou_s001"), created_time: at(1) });
  ctx.clock.t = at(5);
  assert.deepEqual((await ctx.statusOf(cookie)).map((f) => f.status), ["expired", "expired", "expired"]);
  await ctx.recordChanged(["recB"]);
  assert.equal(ctx.ledger.get(byEvent.ref).status, "submitted", "event after the limit");
  assert.equal(await ctx.flows.reconcile(), 1);
  assert.equal(ctx.ledger.get(byReconcile.ref).status, "submitted", "reconcile after the limit");
  assert.equal(ctx.ledger.get(late.ref).status, "expired", "submitted after the limit");
  ctx.clock.t = at(61);
  const { search } = ctx.calls;
  assert.equal(await ctx.flows.reconcile(), 0);
  assert.equal(ctx.calls.search, search, "an hour past the limit the table is no longer read for it");
});

test("prefill: the channel goes to the form as its name, not its number", async (t) => {
  const withChannel = { flows: { visit: { ...FLOWS.flows.visit, prefill: { ...FLOWS.flows.visit.prefill, "prefill_渠道": "channel" } } } };
  const ctx = await setup(withChannel);
  t.after(ctx.close);
  const cookie = ctx.login();
  assert.equal((await ctx.open(cookie, "name=visit&customer=C1")).url.searchParams.get("prefill_渠道"), "经销商");
  assert.equal((await ctx.open(cookie, "name=visit&customer=C2")).url.searchParams.get("prefill_渠道"), "工业终端");
});

test("reconcile picks up a missed submission, single-flight", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login();
  const { ref } = await ctx.open(cookie, "name=visit&customer=C2");
  ctx.records.set("recX", record("recX", ref, "ou_s001"));
  ctx.records.set("recOld", record("recOld", "someone-elses-old-ref00", "ou_x"));
  const [n1, n2] = await Promise.all([ctx.flows.reconcile(), ctx.flows.reconcile()]);
  assert.equal(n1, 1);
  assert.equal(n2, 1);
  assert.equal(ctx.calls.search, 1);
  assert.equal(ctx.ledger.get(ref).status, "submitted");
  assert.equal(await ctx.flows.reconcile(), 0, "nothing open: no table read");
  assert.equal(ctx.calls.search, 1);
  assert.ok(!ctx.logs.some((l) => l.msg === "flow.unknown_ref"), "reconcile ignores refs it is not waiting for");
});

test("two flows on the same table and ref column: the ref picks the flow", async (t) => {
  const shared = {
    flows: {
      visit: FLOWS.flows.visit,
      firstVisit: { ...FLOWS.flows.visit, urlTemplate: "https://acme.feishu.cn/share/base/form/shrcnFIRST" },
    },
  };
  const ctx = await setup(shared);
  t.after(ctx.close);
  const cookie = ctx.login();
  const a = await ctx.open(cookie, "name=firstVisit&customer=C1");
  ctx.records.set("recF", record("recF", a.ref, "ou_s001"));
  await ctx.recordChanged(["recF"]);
  assert.equal(ctx.ledger.get(a.ref).status, "submitted");
  assert.ok(!ctx.logs.some((l) => l.msg === "flow.unknown_ref"));

  const b = await ctx.open(cookie, "name=firstVisit&customer=C2");
  ctx.records.set("recG", record("recG", b.ref, "ou_s001"));
  assert.equal(await ctx.flows.reconcile(), 1);
  assert.equal(ctx.ledger.get(b.ref).status, "submitted");
});

test("GET /crm/flows: own entries only, never the ref", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const mine = ctx.login();
  const theirs = ctx.login(OTHER, "ou_s002");
  const { ref } = await ctx.open(mine, "name=visit&customer=C1&task=T1");
  await ctx.open(theirs, "name=visit&customer=C2");
  const res = await ctx.req("/crm/flows", { cookie: mine });
  const text = await res.text();
  assert.doesNotMatch(text, new RegExp(ref));
  const { flows } = JSON.parse(text);
  assert.equal(flows.length, 1);
  assert.deepEqual(Object.keys(flows[0]).sort(), ["customer", "flow", "openedAt", "status", "task"]);
  assert.deepEqual([flows[0].flow, flows[0].customer, flows[0].task, flows[0].status], ["visit", "C1", "T1", "opened"]);
  assert.equal((await ctx.req("/crm/flows")).status, 401);
  ctx.clock.t += 8 * 24 * 3600_000;
  assert.equal((await ctx.statusOf(ctx.login())).length, 0, "last 7 days only");
});

// The UI calls flows by their Chinese display names (openFlow("拜访记录")).
const CN_FLOWS = {
  flows: {
    拜访记录: { ...FLOWS.flows.visit },
    寄样申请: { ...FLOWS.flows.quote },
    初次拜访登记: { ...FLOWS.flows.quote },
    "flow_2-b": { ...FLOWS.flows.quote },
  },
};

test("registry: Chinese flow names are accepted; unsafe names are rejected", () => {
  const registry = loadFlowRegistry(CN_FLOWS, { hosts: HOSTS });
  assert.deepEqual([...registry.keys()], ["拜访记录", "寄样申请", "初次拜访登记", "flow_2-b"]);
  for (const name of ["拜访 记录", " 拜访记录", "拜访记录 ", "拜访/记录", "拜访\u0000记录", "拜访\n", "-拜访", "x".repeat(33), "促销费用申请?", "%E6%8B%9C"]) {
    assert.throws(() => loadFlowRegistry({ flows: { [name]: FLOWS.flows.quote } }, { hosts: HOSTS }), /名称只能/, JSON.stringify(name));
  }
  assert.equal(loadFlowRegistry({ flows: { ["流".repeat(32)]: FLOWS.flows.quote } }, { hosts: HOSTS }).size, 1);
});

test("GET /crm/flow: a Chinese flow name round-trips URL-encoded with exact lookup", async (t) => {
  const ctx = await setup(CN_FLOWS);
  t.after(ctx.close);
  const cookie = ctx.login();
  const { url, ref } = await ctx.open(cookie, "name=" + encodeURIComponent("拜访记录") + "&customer=C1");
  assert.equal(url.host, "acme.feishu.cn");
  assert.ok(ref);
  const listed = await ctx.statusOf(cookie);
  assert.deepEqual(listed.map((f) => f.flow), ["拜访记录"]);
  for (const [name, status] of [["寄样记录", 404], ["拜访 记录", 400], ["拜访记录/x", 400], ["ＶＩＳＩＴ", 404]]) {
    const res = await ctx.req("/crm/flow?name=" + encodeURIComponent(name) + "&customer=C1", { cookie });
    assert.equal(res.status, status, name);
  }
  assert.ok(ctx.logs.every((l) => !/\u0000|\n/.test(JSON.stringify(l))));
});
