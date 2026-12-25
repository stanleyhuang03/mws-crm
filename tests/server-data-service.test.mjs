import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fixtureTables } from "../server/data/sources/fixture.mjs";
import { createDataService } from "../server/data/service.mjs";
import { BitableConfigError } from "../server/data/sources/bitable.mjs";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const input = {
  fixtures: await json("../demo/fixtures.json"),
  masterdata: await json("../demo/masterdata.json"),
  directory: await json("../demo/staff-directory.json"),
};
const base = fixtureTables(structuredClone(input));
const LEAD = { openId: "ou_demo_m201", tenantKey: "demo-tenant" };

// Scriptable source: each load() takes the next behaviour from `plan`
// ("ok", an Error, or a deferred promise) and counts calls.
function harness(env = {}, computeSignals = null) {
  let now = 1_000_000;
  const plan = [];
  const source = {
    name: "test",
    loads: 0,
    async load() {
      source.loads++;
      const step = plan.shift() ?? "ok";
      if (step instanceof Error) throw step;
      if (step?.promise) await step.promise;
      return structuredClone(base);
    },
  };
  const logs = [];
  const make = () =>
    createDataService({
      source,
      env: { CRM_DATA_TTL_SECONDS: "300", CRM_DATA_GRACE_SECONDS: "600", CRM_DATA_RETRY_SECONDS: "10", CRM_DATA_DEBOUNCE_SECONDS: "5", ...env },
      clock: () => now,
      log: (event, detail) => logs.push([event, detail]),
      computeSignals,
    });
  return { source, plan, logs, make, tick: (s) => (now += s * 1000), now: () => now };
}
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

test("cache: serves within TTL, reloads after it", async () => {
  const h = harness();
  const svc = await h.make();
  assert.equal(h.source.loads, 1);
  const p = await svc.principal(LEAD);
  h.tick(269);
  await svc.snapshot(p);
  assert.equal(h.source.loads, 1);
  h.tick(32);
  const snap = await svc.snapshot(p);
  assert.equal(h.source.loads, 2);
  assert.equal(snap.meta.stale, false);
  assert.equal(snap.meta.loadedAt, new Date(h.now()).toISOString());
});

// What the HTTP layer does for a signed-in request: check the session, then read.
const visit = async (svc, p) => {
  assert.ok(await svc.verifySession(LEAD, p));
  return svc.snapshot(p);
};
const settle = () => new Promise((r) => setImmediate(r));

test("cache: near the end of the TTL one read runs ahead and nobody waits for it", async () => {
  const h = harness();
  const svc = await h.make();
  const first = new Date(h.now()).toISOString();
  const p = await svc.principal(LEAD);
  h.tick(275);
  const gate = deferred();
  h.plan.push(gate);
  for (let i = 0; i < 3; i++) {
    const snap = await visit(svc, p); // would hang here if it waited for the source
    assert.deepEqual([snap.meta.loadedAt, snap.meta.stale], [first, false]);
  }
  assert.equal(h.source.loads, 2, "single flight");
  h.tick(26); // expired while the read still runs: wait for it, never serve past the TTL
  const late = visit(svc, p);
  gate.resolve();
  assert.equal((await late).meta.loadedAt, new Date(h.now()).toISOString());
  assert.equal(h.source.loads, 2);
});

test("cache: a failed read ahead leaves valid data valid and respects the retry pause", async () => {
  const h = harness();
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  h.tick(275);
  h.plan.push(Error("飞书超时"));
  assert.equal((await visit(svc, p)).meta.stale, false);
  await settle();
  assert.equal((await visit(svc, p)).meta.stale, false, "still inside the TTL");
  await settle();
  assert.equal(h.source.loads, 2);
  h.tick(11);
  await visit(svc, p);
  await settle();
  assert.equal(h.source.loads, 3, "one more chance before the TTL ends");
  assert.equal((await svc.health()).loadedAt, new Date(h.now()).toISOString());
});

test("cache: a failed read ahead does not hold back the read a request needs", async () => {
  // Retry pause 10 s. The read ahead fails 5 s before the TTL ends; the request
  // just after it must read the source at once, as it would without reading ahead.
  const h = harness();
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  h.tick(295);
  h.plan.push(Error("飞书超时"));
  await visit(svc, p);
  await settle();
  assert.equal(h.source.loads, 2);
  h.tick(6);
  const snap = await visit(svc, p);
  assert.equal(h.source.loads, 3);
  assert.deepEqual([snap.meta.loadedAt, snap.meta.stale], [new Date(h.now()).toISOString(), false]);

  // The same when an event ends the data early.
  h.tick(275);
  h.plan.push(Error("飞书超时"));
  await visit(svc, p);
  await settle();
  assert.equal(h.source.loads, 4);
  h.tick(2);
  svc.invalidate({ type: "user.updated" });
  assert.equal((await visit(svc, p)).meta.loadedAt, new Date(h.now()).toISOString());
  assert.equal(h.source.loads, 5);
});

test("cache: a read ahead that a request ended up waiting for keeps the retry pause", async () => {
  const h = harness();
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  h.tick(295);
  let fail;
  h.plan.push({ promise: new Promise((_, reject) => (fail = reject)) });
  await visit(svc, p);
  h.tick(6); // expired while it runs: this request waits for it
  const late = svc.snapshot(p);
  await settle();
  fail(Error("飞书超时"));
  assert.equal((await late).meta.stale, true);
  h.tick(9);
  assert.equal((await svc.snapshot(p)).meta.stale, true);
  assert.equal(h.source.loads, 2, "inside the pause the source is left alone");
  h.tick(2);
  assert.equal((await svc.snapshot(p)).meta.stale, false);
  assert.equal(h.source.loads, 3);
});

test("cache: the health probe never starts a read ahead", async () => {
  const h = harness();
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  for (let t = 0; t < 270; t += 30) {
    h.tick(30);
    assert.equal((await svc.health()).ok, true);
    await svc.snapshot(p); // nor does a read without a session check
    await svc.principal(LEAD); // nor a sign-in
    assert.equal(await svc.verifySession(LEAD, { staffCode: "someone-else" }), null); // nor a session that no longer matches
    await settle();
  }
  assert.equal(h.source.loads, 1, "270 s into a 300 s TTL");
  h.tick(31);
  assert.equal((await svc.health()).loadedAt, new Date(h.now()).toISOString(), "at expiry it reads, as before");
  assert.equal(h.source.loads, 2);
});

test("cache: an event's reload keeps its debounce and is waited for", async () => {
  const h = harness();
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  h.tick(1);
  svc.invalidate({ type: "bitable" });
  h.tick(3);
  await svc.snapshot(p);
  assert.equal(h.source.loads, 1, "inside the debounce nothing starts early");
  h.tick(1);
  const snap = await svc.snapshot(p);
  assert.equal(h.source.loads, 2);
  assert.equal(snap.meta.loadedAt, new Date(h.now()).toISOString(), "read after the event, not before");
});

test("cache: concurrent expired reads share one load", async () => {
  const h = harness();
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  h.tick(301);
  const gate = deferred();
  h.plan.push(gate);
  const reads = Array.from({ length: 5 }, () => svc.snapshot(p));
  await new Promise((r) => setImmediate(r));
  gate.resolve();
  await Promise.all(reads);
  assert.equal(h.source.loads, 2);
});

test("invalidate: debounced, bursts collapse into one reload", async () => {
  const h = harness();
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  svc.invalidate({ type: "approval_instance" });
  svc.invalidate({ type: "approval_instance" });
  await svc.snapshot(p);
  assert.equal(h.source.loads, 1, "within debounce of the last load");
  h.tick(5);
  for (let i = 0; i < 3; i++) svc.invalidate({ type: "task.updated" });
  await svc.snapshot(p);
  await svc.snapshot(p);
  assert.equal(h.source.loads, 2);
  h.tick(60);
  svc.invalidate({ type: "bitable.record_changed" });
  await svc.snapshot(p);
  assert.equal(h.source.loads, 3, "an old load reloads at once");
  assert.ok(h.logs.some(([e, d]) => e === "data.invalidated" && d.type === "bitable.record_changed"));
});

test("invalidate: an event during a load schedules a prompt reload", async () => {
  const h = harness();
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  h.tick(301);
  const gate = deferred();
  h.plan.push(gate);
  const read = svc.snapshot(p);
  await new Promise((r) => setImmediate(r));
  svc.invalidate({ type: "task.updated" });
  gate.resolve();
  await read;
  h.tick(6);
  await svc.snapshot(p);
  assert.equal(h.source.loads, 3);
});

test("invalidate: the source hears which events caused a reload; reused parts still expire with the TTL", async () => {
  const h = harness();
  const asked = [];
  const load = h.source.load;
  h.source.load = async (options) => {
    asked.push(options?.changes ?? null);
    return { ...(await load()), reused: Boolean(options?.changes) };
  };
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  const full = h.now();
  h.tick(200);
  svc.invalidate({ type: "bitable", tableId: "tblA", recordIds: ["r1"] });
  svc.invalidate({ type: "bitable", tableId: "tblA", recordIds: ["r2"] });
  svc.invalidate({ type: "approval" });
  h.plan.push(Error("飞书超时"));
  assert.equal((await svc.snapshot(p)).meta.stale, true);
  h.tick(11);
  svc.invalidate({ type: "task" });
  const snap = await svc.snapshot(p);
  const events = [{ type: "bitable", tableId: "tblA" }, { type: "approval", tableId: undefined }];
  assert.deepEqual(asked, [null, events, [...events, { type: "task", tableId: undefined }]], "a failed reload forgets nothing");
  assert.equal(snap.meta.stale, false);
  assert.equal(snap.meta.loadedAt, new Date(full).toISOString(), "as old as its oldest part");

  h.tick(3);
  svc.invalidate({ type: "task" });
  await svc.snapshot(p);
  assert.equal(asked.length, 3, "debounced from the last read, not from the last complete one");
  h.tick(80);
  await svc.snapshot(p);
  assert.equal(asked.length, 4);
  h.tick(7);
  svc.invalidate({ type: "task" });
  await svc.snapshot(p);
  assert.equal(asked.at(-1), null, "300 s after the complete read everything is read again");
  assert.equal((await svc.snapshot(p)).meta.loadedAt, new Date(h.now()).toISOString());

  h.tick(20);
  svc.invalidate({ type: "task" });
  await svc.refresh();
  assert.equal(asked.at(-1), null, "an explicit refresh is complete");
});

test("failure: stale within grace, retry backoff, 503 after grace, recovery", async () => {
  const h = harness();
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  h.tick(301);
  h.plan.push(Error("飞书超时"));
  const stale = await svc.snapshot(p);
  assert.equal(stale.meta.stale, true);
  assert.equal(stale.meta.loadedAt, new Date(1_000_000).toISOString());
  assert.ok(stale.sales.length > 0);
  assert.equal(h.source.loads, 2);
  await svc.snapshot(p);
  assert.equal(h.source.loads, 2, "no retry inside backoff");
  assert.deepEqual((await svc.health()).stale, true);
  assert.equal((await svc.health()).ok, true);

  h.tick(600);
  h.plan.push(Error("飞书超时"));
  await assert.rejects(svc.snapshot(p), { status: 503, message: "业务数据暂时不可用，请稍后重试" });
  await assert.rejects(svc.matches(p, { customer: "0" }), { status: 503 });
  await assert.rejects(svc.principal(LEAD), { status: 503 });
  const health = await svc.health();
  assert.deepEqual(health, { ok: false, source: "test", loadedAt: new Date(1_000_000).toISOString() });

  h.tick(11);
  const back = await svc.snapshot(p);
  assert.equal(back.meta.stale, false);
  assert.ok(h.logs.some(([e, d]) => e === "data.refresh_failed" && d.reason === "飞书超时"));
});

test("startup: unreachable source still starts and returns 503, never demo data", async () => {
  const h = harness();
  h.plan.push(Error("连接被拒绝"));
  const svc = await h.make();
  await assert.rejects(svc.principal(LEAD), { status: 503 });
  assert.equal((await svc.health()).ok, false);
  h.tick(10);
  assert.ok(await svc.principal(LEAD));
});

test("startup: configuration errors stop the service", async () => {
  const h = harness();
  h.plan.push(new BitableConfigError(["数据表 customers：飞书错误码 1254045"]));
  await assert.rejects(h.make(), BitableConfigError);
  await assert.rejects(
    createDataService({ env: { CRM_DATA_SOURCE: "bitable" }, feishu: {} }),
    (e) => e instanceof BitableConfigError && /CRM_BITABLE_MAPPING/.test(e.message),
  );
  await assert.rejects(createDataService({ env: { CRM_DATA_SOURCE: "bitable" } }), /飞书客户端/);
  await assert.rejects(createDataService({ env: { CRM_DATA_SOURCE: "csv" } }), /未知数据源/);
  await assert.rejects(createDataService({ env: { CRM_DATA_SOURCE: "fixture", CRM_DATA_TTL_SECONDS: "-1" } }), /非负/);
  for (const bad of ["0,2", "abc", "-0.1", "2"])
    await assert.rejects(createDataService({ env: { CRM_DATA_SOURCE: "fixture", CRM_DATA_MAX_REJECT_RATIO: bad } }), /MAX_REJECT_RATIO/, bad);
});

test("refresh guard: a source that loses most rows keeps the previous data", async () => {
  const h = harness();
  const svc = await h.make();
  const p = await svc.principal(LEAD);
  h.tick(301);
  const broken = structuredClone(base);
  // More than half the customers lose their owner: a broken staff sync, not a leaver.
  broken.tables.customers.forEach((c, i) => i % 4 && (c.ownerCode = "S999"));
  h.source.load = async () => broken;
  const snap = await svc.snapshot(p);
  assert.equal(snap.meta.stale, true);
  assert.equal(snap.sales.length, 80);
  assert.ok(h.logs.some(([e]) => e === "data.validation"));
  assert.ok(h.logs.some(([e, d]) => e === "data.refresh_failed" && /customers/.test(d.reason)));
});

// /healthz every 30 s for `seconds`; returns the distinct answers in order.
async function probeFor(h, svc, seconds) {
  const answers = [];
  for (let s = 0; s < seconds; s += 30) {
    h.tick(30);
    const { ok } = await svc.health();
    if (answers.at(-1)?.ok !== ok) answers.push({ ok, at: h.now() });
  }
  return answers;
}

test("idle: probes read once an hour, the first person waits for a new read", async () => {
  const h = harness();
  const svc = await h.make();
  await svc.principal(LEAD);
  await probeFor(h, svc, 3600);
  // One more when reads run ahead of the TTL (4 instead of 3).
  assert.ok(h.source.loads >= 3 && h.source.loads <= 4, "reads every TTL until 15 minutes after the last use, then stops: " + h.source.loads);
  h.source.loads = 0;
  assert.deepEqual((await probeFor(h, svc, 12 * 3600)).map((a) => a.ok), [true]);
  assert.ok(h.source.loads >= 11 && h.source.loads <= 12, "12 idle hours: " + h.source.loads);

  // Morning: neither old data nor a 503 because the cache is old.
  h.tick(1200);
  h.source.loads = 0;
  const gate = deferred();
  h.plan.push(gate);
  const login = svc.principal(LEAD);
  assert.equal(await Promise.race([login, new Promise((r) => setImmediate(r, "waiting"))]), "waiting");
  gate.resolve();
  const snap = await svc.snapshot(await login);
  assert.equal(h.source.loads, 1);
  assert.equal(snap.meta.stale, false);
  assert.equal(snap.meta.loadedAt, new Date(h.now()).toISOString());

  // Events alone do not make the probe read either; the next person sees them.
  await probeFor(h, svc, 1800);
  h.source.loads = 0;
  svc.invalidate({ type: "bitable" });
  await probeFor(h, svc, 600);
  assert.equal(h.source.loads, 0);
  await svc.principal(LEAD);
  assert.equal(h.source.loads, 1);
});

test("idle: an outage still turns /healthz to 503 and back, without a read per probe", async () => {
  const h = harness();
  const svc = await h.make();
  await svc.principal(LEAD);
  await probeFor(h, svc, 3600);
  const { load } = h.source;
  let failed = 0;
  h.source.load = async () => {
    failed++;
    throw Error("飞书超时");
  };
  const from = h.now();
  const down = await probeFor(h, svc, 4 * 3600);
  assert.deepEqual(down.map((a) => a.ok), [true, false]);
  assert.ok(down[1].at - from <= (3600 + 600 + 30) * 1000, "at most the hour plus the grace");
  assert.ok(failed <= 4 * 12, "one attempt per TTL: " + failed);
  h.source.load = load;
  const up = await probeFor(h, svc, 600);
  assert.deepEqual(up.map((a) => a.ok), [false, true]);
  assert.ok(up[1].at - up[0].at <= 300_000, "back within one TTL");
});

test("idle: an outage that began while people worked is not hidden when they leave", async () => {
  const h = harness();
  const svc = await h.make();
  h.source.load = async () => {
    throw Error("飞书超时");
  };
  h.tick(600);
  await svc.principal(LEAD);
  assert.deepEqual((await probeFor(h, svc, 7200)).map((a) => a.ok), [true, false]);
});

test("health: counts and validation summary without business data", async () => {
  const h = harness();
  const svc = await h.make();
  const health = await svc.health();
  assert.deepEqual(Object.keys(health).sort(), ["asOf", "loadedAt", "ok", "rows", "source", "stale", "validation"]);
  assert.equal(health.asOf, "2026-12-15");
  assert.deepEqual(health.rows, { sales: 80, portfolio: 164, samples: 120, staff: 19, catalogLinks: 484 });
  assert.equal(health.validation.errors, 0);
  assert.doesNotMatch(JSON.stringify(health), /[\u4e00-\u9fff]/, "no names or customer text");
});

test("tenant: configured tenant keys replace the fixture directory tenant", async () => {
  const h = harness({ FEISHU_TENANT_KEYS: "tenant-a, tenant-b" });
  const svc = await h.make();
  assert.equal(await svc.principal(LEAD), null);
  assert.ok(await svc.principal({ ...LEAD, tenantKey: "tenant-b" }));
});

test("signals: computed once per load and scoped to the principal", async () => {
  const calls = [];
  const fake = (args) => {
    calls.push(args);
    return [
      { id: "cliff:0", kind: "cliff", salesId: 0, severity: 3, reason: "r", source: "s", action: "a" },
      { id: "cliff:8", kind: "cliff", salesId: 8, severity: 2, reason: "r", source: "s", action: "a" },
      { id: "rdReply:120", kind: "rdReply", salesId: 8, caseId: 120, severity: 1, reason: "r", source: "s", action: "a" },
    ];
  };
  const h = harness({}, fake);
  const svc = await h.make();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].asOf, "2026-12-15");
  assert.deepEqual(calls[0].policy, input.masterdata.policy);
  assert.ok(calls[0].dataset.customers && calls[0].viewmodel.sales);
  const ids = async (openId) => (await svc.snapshot(await svc.principal({ openId, tenantKey: "demo-tenant" }))).signals.map((x) => x.id);
  assert.deepEqual(await ids("ou_demo_s001"), ["cliff:0"]); // person 0 owns customer 0, not 8
  assert.deepEqual(await ids("ou_demo_m201"), ["cliff:0", "cliff:8", "rdReply:120"]);
  assert.deepEqual(await ids("ou_demo_m301"), ["rdReply:120"]);
  assert.equal(calls.length, 1, "not recomputed per request");
});

test("signals: a failing rule engine yields no signals, not an outage", async () => {
  const h = harness({}, () => {
    throw Error("bad rule");
  });
  const svc = await h.make();
  const snap = await svc.snapshot(await svc.principal(LEAD));
  assert.deepEqual(snap.signals, []);
  assert.ok(h.logs.some(([e, d]) => e === "data.signals_failed" && d.reason === "bad rule"));
  const odd = harness({}, () => JSON.parse("虚构客户甲"));
  await odd.make();
  assert.deepEqual(odd.logs.find(([e]) => e === "data.signals_failed")[1], { error: "SyntaxError" }, "foreign messages may quote data");
  const none = await harness().make();
  assert.equal("signals" in (await none.snapshot(await none.principal(LEAD))), false);
});

test("live full scope requires an explicit code and sessions must stay bound to that code", async () => {
  const source = { name: "bitable", load: async () => structuredClone(base) };
  const env = { FEISHU_TENANT_KEYS: LEAD.tenantKey };
  const denied = await createDataService({ source, env });
  assert.equal(await denied.principal(LEAD), null);
  const svc = await createDataService({ source, env: { ...env, CRM_FULL_SCOPE_STAFF_CODES: "M201" } });
  const p = await svc.principal(LEAD);
  assert.equal(p.staffCode, "M201");
  assert.deepEqual(await svc.verifySession(LEAD, p), p);
  assert.equal(await svc.verifySession(LEAD, { ...p, staffCode: "old" }), null);
  source.load = async () => { throw Error("offline"); };
  svc.invalidate({type:"user.updated"});
  await assert.rejects(svc.verifySession(LEAD, p), { status:503 });
});
