import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { loadConfig, ConfigError } from "../server/config.mjs";
import { createApp, parseMatchesQuery } from "../server/http.mjs";
import { createSessionStore, createCookies } from "../server/sessions.mjs";
import { encrypt, sign } from "../server/feishu/events.mjs";

const ENV = {
  CRM_BASE_URL: "https://crm.example.com",
  FEISHU_APP_ID: "cli_test",
  FEISHU_APP_SECRET: "secret-test",
  FEISHU_TENANT_KEYS: "tenant-ok, tenant-2",
  SESSION_SECRET: "s".repeat(40),
  FEISHU_EVENT_VERIFICATION_TOKEN: "vt",
  FEISHU_EVENT_ENCRYPT_KEY: "ek",
};
const ASSETS = new Map([
  ["index.html", '<html><body><div id="mws" data-view="static"></div></body></html>'],
  ["app.js", "app()"],
  ["styles.css", "body{}"],
  ["demo/role-0.json", '{"demo":true}'],
  ["demo/account-1.json", '{"demo":true}'],
]);
const STAFF = { staffCode: "S001", role: 0, person: 0, region: 0, name: "测试" };
const ORIGIN = "https://crm.example.com";

async function setup({ env = {}, rate, data: overrides = {}, assets = ASSETS } = {}) {
  const config = loadConfig({ ...ENV, ...env });
  const clock = { t: Date.now() };
  const now = () => clock.t;
  const logs = [];
  const seen = { invalidate: [], matches: [] };
  const data = {
    principal: async () => STAFF,
    snapshot: async () => ({ role: 0, person: 0, region: 0, preview: false, sales: [], portfolio: [], samples: [], meta: {} }),
    matches: async (p, q) => (seen.matches.push(q), { customer: q.customer, rows: [], total: 0, offset: 0 }),
    invalidate: (e) => void seen.invalidate.push(e),
    health: async () => ({ ok: true, source: "fake", asOf: "2026-12-01", secret: "x" }),
    ...overrides,
  };
  const sessions = createSessionStore({ ttlMs: config.sessionTtlMs, now });
  const app = createApp({ config, feishu: {}, sessions, data, assets, log: (e) => logs.push(e), now, rate });
  const server = createServer(app).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const cookies = createCookies({ secret: config.sessionSecret, secure: config.secure });
  const login = (openId = "ou_1") => {
    const s = sessions.create({ identity: { openId, tenantKey: "tenant-ok" }, principal: STAFF });
    return cookies.session.set(s.id, 60).split(";")[0];
  };
  const req = (path, { cookie, ...init } = {}) =>
    fetch(base + path, { redirect: "manual", ...init, headers: { ...(cookie ? { cookie } : {}), ...init.headers } });
  return { config, clock, logs, seen, sessions, login, req, close: () => server.close() };
}

// Config -------------------------------------------------------------------

test("config: lists every problem, never echoes secrets", () => {
  assert.throws(
    () => loadConfig({ SESSION_SECRET: "short-secret-value", CRM_BASE_URL: "http://crm.example.com" }),
    (err) => {
      assert.ok(err instanceof ConfigError);
      for (const name of ["CRM_BASE_URL", "FEISHU_APP_ID", "FEISHU_APP_SECRET", "FEISHU_TENANT_KEYS", "SESSION_SECRET"])
        assert.match(err.message, new RegExp(name));
      assert.doesNotMatch(err.message, /short-secret-value/);
      return true;
    },
  );
});

test("config: defaults, frozen, localhost http, event pair", () => {
  const c = loadConfig({ ...ENV, FEISHU_EVENT_VERIFICATION_TOKEN: "", FEISHU_EVENT_ENCRYPT_KEY: "" });
  assert.equal(c.port, 8787);
  assert.equal(c.host, "127.0.0.1");
  assert.equal(c.sessionTtlMs, 480 * 60_000);
  assert.equal(c.dataSource, "bitable");
  assert.equal(c.events, null);
  assert.equal(c.secure, true);
  assert.deepEqual([...c.tenantKeys], ["tenant-ok", "tenant-2"]);
  assert.ok(Object.isFrozen(c) && Object.isFrozen(c.tenantKeys));
  assert.equal(loadConfig({ ...ENV, CRM_BASE_URL: "http://localhost:8787" }).secure, false);
  assert.throws(() => loadConfig({ ...ENV, CRM_BASE_URL: "https://crm.example.com/crm/" }), ConfigError);
  assert.throws(() => loadConfig({ ...ENV, FEISHU_EVENT_ENCRYPT_KEY: "" }), /同时配置/);
  assert.throws(() => loadConfig({ ...ENV, PORT: "abc" }), /PORT/);
});

test("config: fixture data source is refused unless CRM_ALLOW_FIXTURE=1", () => {
  assert.throws(() => loadConfig({ ...ENV, CRM_DATA_SOURCE: "fixture" }), /CRM_ALLOW_FIXTURE/);
  assert.throws(() => loadConfig({ ...ENV, CRM_DATA_SOURCE: "fixture", CRM_ALLOW_FIXTURE: "true" }), ConfigError);
  assert.equal(loadConfig({ ...ENV, CRM_DATA_SOURCE: "fixture", CRM_ALLOW_FIXTURE: "1" }).dataSource, "fixture");
  assert.throws(() => loadConfig({ ...ENV, CRM_DATA_SOURCE: "demo" }), ConfigError);
});

// HTTP ---------------------------------------------------------------------

test("security headers on every response; HSTS on https", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  for (const path of ["/healthz", "/nope", "/crm/state"]) {
    const res = await ctx.req(path);
    assert.equal(res.headers.get("cache-control"), "no-store", path);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.match(res.headers.get("content-security-policy"), /default-src 'self'.*frame-ancestors 'none'/);
    assert.match(res.headers.get("strict-transport-security"), /max-age=/);
  }
});

test("assets: revalidated on every use, unchanged ones answered with 304; pages and data are never stored", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login();
  const first = await ctx.req("/crm/app.js", { cookie });
  const etag = first.headers.get("etag");
  assert.equal(first.headers.get("cache-control"), "private, no-cache");
  assert.match(etag, /^W\/"[\w-]{22}"$/);
  const again = (value, init = {}) => ctx.req("/crm/app.js", { cookie, ...init, headers: { "if-none-match": value } });
  for (const value of [etag, '"other", ' + etag]) {
    const res = await again(value);
    assert.equal(res.status, 304);
    assert.equal(await res.text(), "");
    assert.equal(res.headers.get("etag"), etag);
    assert.equal(res.headers.get("vary"), "Accept-Encoding");
    assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  }
  assert.equal(await (await again('"other"')).text(), "app()");
  assert.notEqual((await ctx.req("/crm/styles.css", { cookie })).headers.get("etag"), etag);

  // A known tag is no way past the session check.
  const out = await again(etag, { cookie: undefined });
  assert.equal(out.status, 401);
  assert.equal(out.headers.get("cache-control"), "no-store");
  for (const path of ["/crm/", "/crm/state", "/crm/state/matches?customer=1", "/crm/flows"]) {
    const res = await ctx.req(path, { cookie, headers: { "if-none-match": etag } });
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("cache-control"), "no-store", path);
    assert.equal(res.headers.get("etag"), null, path);
  }
});

test("assets: addresses carry a tag of the build, so a new build is never taken from the browser's store", async (t) => {
  const build = (intelligence) =>
    new Map([
      ["index.html", '<html data-view="demo"><link rel="stylesheet" href="/crm/styles.css"><script src="/crm/app.js" defer></script></html>'],
      ["app.js", 'style.href = "/crm/matches.css"; await import("/crm/matches.js"); fetch("/crm/state"); const other = "./other.js";'],
      ["matches.js", 'import { runNode } from "./intelligence.js";'],
      ["intelligence.js", intelligence],
      ["styles.css", "body{}"],
      ["matches.css", "a{}"],
    ]);
  const read = async (assets) => {
    const ctx = await setup({ assets });
    t.after(ctx.close);
    const cookie = ctx.login();
    const text = async (path, init = { cookie }) => {
      const res = await ctx.req(path, init);
      return [res.status, res.headers.get("cache-control"), await res.text()];
    };
    return { text, page: (await text("/crm/"))[2], app: (await text("/crm/app.js"))[2], matches: (await text("/crm/matches.js"))[2] };
  };
  const one = await read(build("export const runNode = 1;"));
  const tag = one.page.match(/\/crm\/app\.js\?v=([\w-]{12})"/)?.[1];
  assert.ok(tag, one.page);
  assert.ok(one.page.includes(`href="/crm/styles.css?v=${tag}"`));
  assert.equal(one.app, `style.href = "/crm/matches.css?v=${tag}"; await import("/crm/matches.js?v=${tag}"); fetch("/crm/state"); const other = "./other.js";`);
  assert.equal(one.matches, `import { runNode } from "./intelligence.js?v=${tag}";`);

  // The tagged address is the same file behind the same session check.
  assert.deepEqual(await one.text(`/crm/intelligence.js?v=${tag}`), [200, "private, no-cache", "export const runNode = 1;"]);
  assert.deepEqual((await one.text(`/crm/intelligence.js?v=${tag}`, {})).slice(0, 2), [401, "no-store"]);

  // The same bytes give the same addresses; a change in any file, even one the page
  // only reaches through two imports, gives every file a new address.
  assert.equal((await read(build("export const runNode = 1;"))).page, one.page);
  const two = await read(build("export const runNode = 2;"));
  const next = two.page.match(/\/crm\/app\.js\?v=([\w-]{12})"/)?.[1];
  assert.ok(next && next !== tag);
  assert.ok(two.app.includes(`"/crm/matches.js?v=${next}"`) && two.matches.includes(`"./intelligence.js?v=${next}"`));
});

test("healthz exposes status only", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const res = await ctx.req("/healthz");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, source: "fake", asOf: "2026-12-01" });
  const down = await setup({ data: { health: async () => Promise.reject(new Error("db password=x")) } });
  t.after(down.close);
  const r2 = await down.req("/healthz");
  assert.equal(r2.status, 503);
  assert.doesNotMatch(await r2.text(), /password/);
});

test("unauthenticated: navigation redirects, API and assets get 401", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const nav = await ctx.req("/crm/");
  assert.equal(nav.status, 302);
  assert.equal(nav.headers.get("location"), "/crm/auth/login");
  assert.equal((await ctx.req("/crm")).headers.get("location"), "/crm/");
  for (const path of ["/crm/state", "/crm/state/matches?customer=1", "/crm/app.js"]) {
    const res = await ctx.req(path);
    assert.equal(res.status, 401, path);
    assert.deepEqual(await res.json(), { error: "登录过期" });
  }
});

test("staff mode: index served as data-view=staff, demo files never served", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login();
  const index = await ctx.req("/crm/", { cookie });
  assert.equal(index.status, 200);
  const html = await index.text();
  assert.match(html, /data-view="staff"/);
  assert.doesNotMatch(html, /data-view="static"/);
  const js = await ctx.req("/crm/app.js", { cookie });
  assert.equal(js.headers.get("content-type"), "text/javascript; charset=utf-8");
  for (const path of ["/crm/demo/role-0.json", "/crm/demo/account-1.json", "/crm/index.html", "/crm/example?role=0"])
    assert.equal((await ctx.req(path, { cookie })).status, 404, path);
  const state = await ctx.req("/crm/state", { cookie });
  assert.equal(state.status, 200);
  assert.equal((await state.json()).preview, false);
});

test("method allow-list", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const res = await ctx.req("/crm/state", { method: "POST" });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("allow"), "GET, HEAD");
  assert.equal((await ctx.req("/crm/logout")).status, 405);
  assert.equal((await ctx.req("/crm/feishu/events", { method: "PUT" })).status, 405);
});

test("matches: strict query validation", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login();
  const ok = await ctx.req("/crm/state/matches?customer=C001&status=testing&product=P1&page=2", { cookie });
  assert.equal(ok.status, 200);
  assert.deepEqual(ctx.seen.matches[0], { customer: "C001", status: "testing", product: "P1", page: 2 });

  const bad = [
    "",
    "?customer=",
    "?customer=" + "x".repeat(65),
    "?customer=1&status=won",
    "?customer=1&product=" + "p".repeat(33),
    "?customer=1&page=-1",
    "?customer=1&page=10001",
    "?customer=1&page=1.5",
    "?customer=1&page=abc",
    "?customer=1&customer=2",
    "?customer=1&role=3",
    "?customer=%00",
  ];
  for (const q of bad) {
    const res = await ctx.req("/crm/state/matches" + q, { cookie });
    assert.equal(res.status, 400, q);
    assert.deepEqual(await res.json(), { error: "参数无效" });
  }
  assert.equal(ctx.seen.matches.length, 1);
  assert.deepEqual(parseMatchesQuery(new URLSearchParams("customer=9")), { customer: "9", status: "", product: "", page: 0 });
});

test("logout: CSRF and content-type checks, then revokes the session", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login();
  const post = (headers) => ctx.req("/crm/logout", { method: "POST", cookie, body: "{}", headers });
  assert.equal((await post({ "content-type": "application/json" })).status, 403, "no Origin/Sec-Fetch-Site");
  assert.equal((await post({ "content-type": "application/json", origin: "https://evil.example" })).status, 403);
  assert.equal(
    (await post({ "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "cross-site" })).status,
    403,
  );
  assert.equal((await post({ "content-type": "text/plain", origin: ORIGIN })).status, 415);
  assert.equal((await ctx.req("/crm/state", { cookie })).status, 200, "still signed in");

  const res = await post({ "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {});
  assert.match(res.headers.getSetCookie()[0], /^__Host-crm_session=;.*Max-Age=0/);
  assert.equal((await ctx.req("/crm/state", { cookie })).status, 401);
  // The browser calls logout after a 401 without a session; that must succeed too.
  assert.equal((await ctx.req("/crm/logout", { method: "POST", body: "{}", headers: { "content-type": "application/json", origin: ORIGIN } })).status, 200);
});

test("rate limit per session / IP", async (t) => {
  const ctx = await setup({ rate: { capacity: 3, perSecond: 0.001 } });
  t.after(ctx.close);
  const statuses = [];
  for (let i = 0; i < 4; i++) statuses.push((await ctx.req("/crm/state")).status);
  assert.deepEqual(statuses, [401, 401, 401, 429]);
  const cookie = ctx.login();
  assert.equal((await ctx.req("/crm/state", { cookie })).status, 200, "own bucket per session");
  assert.equal((await ctx.req("/healthz")).status, 200, "health is not limited");
});

test("errors: safe bodies, no stack or upstream payloads", async (t) => {
  const ctx = await setup({
    data: {
      snapshot: async () => {
        throw new Error("SELECT * FROM secret_table");
      },
      matches: async () => {
        throw Object.assign(new Error("数据源暂时不可用"), { status: 503 });
      },
    },
  });
  t.after(ctx.close);
  const cookie = ctx.login();
  const res = await ctx.req("/crm/state", { cookie });
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: "服务暂时不可用" });
  const m = await ctx.req("/crm/state/matches?customer=1", { cookie });
  assert.equal(m.status, 503);
  assert.deepEqual(await m.json(), { error: "数据源暂时不可用" });
  assert.doesNotMatch(JSON.stringify(ctx.logs), /secret_table/);
});

test("audit log: structured, staff code and customer id only", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const cookie = ctx.login();
  await ctx.req("/crm/state/matches?customer=C42&product=秘密产品&page=0", { cookie });
  const entry = ctx.logs.find((e) => e.route === "/crm/state/matches");
  assert.equal(entry.status, 200);
  assert.equal(entry.staffCode, "S001");
  assert.equal(entry.customer, "C42");
  assert.equal(typeof entry.latencyMs, "number");
  assert.ok(entry.id && entry.time);
  assert.doesNotMatch(JSON.stringify(ctx.logs), /秘密产品|crm_session/);
});

// Events ---------------------------------------------------------------------

function eventRequest(payload, { now = Date.now(), sig } = {}) {
  const body = JSON.stringify({ encrypt: encrypt(JSON.stringify(payload), "ek") });
  const timestamp = String(Math.floor(now / 1000));
  return {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "x-lark-request-timestamp": timestamp,
      "x-lark-request-nonce": "n",
      "x-lark-signature": sig ?? sign({ timestamp, nonce: "n", encryptKey: "ek", rawBody: Buffer.from(body) }),
    },
  };
}
const v2 = (id, type, event, tenant = "tenant-ok") => ({
  schema: "2.0",
  header: { event_id: id, token: "vt", event_type: type, tenant_key: tenant },
  event,
});
const tick = () => new Promise((r) => setImmediate(r));

test("events: challenge, signature, staleness, plaintext", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const challenge = await ctx.req("/crm/feishu/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ encrypt: encrypt(JSON.stringify({ type: "url_verification", token: "vt", challenge: "abc" }), "ek") }),
  });
  assert.equal(challenge.status, 200);
  assert.deepEqual(await challenge.json(), { challenge: "abc" });

  const evt = v2("e-1", "task.task.updated_v1", { task_id: "t1" });
  assert.equal((await ctx.req("/crm/feishu/events", eventRequest(evt, { sig: "0".repeat(64) }))).status, 401);
  assert.equal((await ctx.req("/crm/feishu/events", eventRequest(evt, { now: ctx.clock.t - 13 * 3600_000 }))).status, 401);
  const plain = await ctx.req("/crm/feishu/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(evt),
  });
  assert.equal(plain.status, 400);
  await tick();
  assert.equal(ctx.seen.invalidate.length, 0);
});

test("events: invalidate, dedupe, user deletion revokes sessions, foreign tenant ignored", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const send = (payload) => ctx.req("/crm/feishu/events", eventRequest(payload, { now: ctx.clock.t }));

  const bitable = v2("e-1", "drive.file.bitable_record_changed_v1", {
    file_token: "F",
    table_id: "T",
    action_list: [{ record_id: "r1" }],
  });
  assert.equal((await send(bitable)).status, 200);
  assert.equal((await send(bitable)).status, 200, "duplicate still acked");
  await tick();
  assert.deepEqual(ctx.seen.invalidate, [{ type: "bitable", appToken: "F", tableId: "T", recordIds: ["r1"] }]);

  const approval = { uuid: "u-1", token: "vt", type: "event_callback", event: { type: "approval_instance", tenant_key: "tenant-ok", instance_code: "I", approval_code: "A", status: "APPROVED" } };
  assert.equal((await send(approval)).status, 200);
  await tick();
  assert.equal(ctx.seen.invalidate.at(-1).type, "approval");

  const victim = ctx.login("ou_gone");
  const other = ctx.login("ou_stays");
  assert.equal((await send(v2("e-2", "contact.user.deleted_v3", { object: { open_id: "ou_gone" } }))).status, 200);
  await tick();
  assert.equal((await ctx.req("/crm/state", { cookie: victim })).status, 401);
  assert.equal((await ctx.req("/crm/state", { cookie: other })).status, 200);

  const before = ctx.seen.invalidate.length;
  assert.equal((await send(v2("e-3", "task.task.updated_v1", { task_id: "t" }, "tenant-evil"))).status, 200);
  await tick();
  assert.equal(ctx.seen.invalidate.length, before);
});

test("events: disabled without keys, body limit enforced", async (t) => {
  const off = await setup({ env: { FEISHU_EVENT_VERIFICATION_TOKEN: "", FEISHU_EVENT_ENCRYPT_KEY: "" } });
  t.after(off.close);
  assert.equal((await off.req("/crm/feishu/events", eventRequest({}))).status, 404);

  const ctx = await setup();
  t.after(ctx.close);
  const big = await ctx.req("/crm/feishu/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    // Stream without Content-Length so the client finishes sending before
    // the server rejects the last byte. Early close can race fetch (EPIPE).
    duplex: "half",
    body: (async function* () { yield Buffer.alloc(1024 * 1024 + 1, 120); })(),
  });
  assert.equal(big.status, 413);
});

// Compression ---------------------------------------------------------------

test("compression: gzip/br on request for large JSON and assets, Vary set, small bodies plain", async (t) => {
  const { pickEncoding } = await import("../server/http.mjs");
  assert.equal(pickEncoding("gzip, deflate, br"), "br");
  assert.equal(pickEncoding("gzip"), "gzip");
  assert.equal(pickEncoding("br;q=0, gzip;q=0.5"), "gzip");
  assert.equal(pickEncoding("*"), "br");
  assert.equal(pickEncoding("identity"), null);
  assert.equal(pickEncoding(undefined), null);

  const { request } = await import("node:http");
  const { gunzipSync, brotliDecompressSync } = await import("node:zlib");
  const big = Array.from({ length: 5000 }, (_, i) => ({ id: "C" + i, name: "客户" + i }));
  const ctx = await setup({ data: { snapshot: async () => ({ role: 0, sales: big }) } });
  t.after(ctx.close);
  const cookie = ctx.login();
  const port = new URL((await ctx.req("/healthz")).url).port;
  const raw = (path, encoding) =>
    new Promise((resolve, reject) => {
      const headers = { cookie };
      if (encoding) headers["accept-encoding"] = encoding;
      request({ host: "127.0.0.1", port, path, headers }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c)).on("end", () => resolve({ res, body: Buffer.concat(chunks) }));
      }).on("error", reject).end();
    });

  const plain = await raw("/crm/state");
  assert.equal(plain.res.headers["content-encoding"], undefined);
  assert.equal(plain.res.headers.vary, "Accept-Encoding");
  assert.equal(JSON.parse(plain.body).sales.length, 5000);

  const gz = await raw("/crm/state", "gzip");
  assert.equal(gz.res.headers["content-encoding"], "gzip");
  assert.equal(gz.res.headers.vary, "Accept-Encoding");
  assert.equal(gz.res.headers["cache-control"], "no-store");
  assert.equal(+gz.res.headers["content-length"], gz.body.length);
  assert.ok(gz.body.length < plain.body.length / 4);
  assert.deepEqual(JSON.parse(gunzipSync(gz.body)), JSON.parse(plain.body));

  const br = await raw("/crm/state", "gzip, br");
  assert.equal(br.res.headers["content-encoding"], "br");
  assert.deepEqual(JSON.parse(brotliDecompressSync(br.body)), JSON.parse(plain.body));

  // Small bodies (tiny assets, errors) are sent as-is.
  const small = await raw("/crm/app.js", "gzip");
  assert.equal(small.res.headers["content-encoding"], undefined);
  assert.equal(String(small.body), "app()");
});
