import { test } from "node:test";
import assert from "node:assert/strict";
import { createFeishuClient } from "../server/feishu/client.mjs";
import {
  decrypt,
  encrypt,
  sign,
  verifySignature,
  parseCallback,
  createDeduper,
  normalizeEvent,
} from "../server/feishu/events.mjs";

const reply = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    const call = { url: new URL(url), init, body: init.body };
    calls.push(call);
    return handler(call, calls.length);
  };
  return { fn, calls };
}

const TOKEN_OK = { code: 0, msg: "ok", tenant_access_token: "t-1", expire: 7200 };

test("tenant token: single-flight, cached until 5 min before expiry", async () => {
  let t = 0;
  const f = fakeFetch(async ({ url }) => {
    assert.equal(url.pathname, "/open-apis/auth/v3/tenant_access_token/internal");
    await new Promise((r) => setTimeout(r, 5));
    return reply(TOKEN_OK);
  });
  const c = createFeishuClient({ appId: "a", appSecret: "s", fetch: f.fn, now: () => t });
  const tokens = await Promise.all([c.tenantToken(), c.tenantToken(), c.tenantToken()]);
  assert.deepEqual(tokens, ["t-1", "t-1", "t-1"]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(JSON.parse(f.calls[0].body), { app_id: "a", app_secret: "s" });
  t = (7200 - 301) * 1000;
  await c.tenantToken();
  assert.equal(f.calls.length, 1);
  t = (7200 - 299) * 1000;
  await c.tenantToken();
  assert.equal(f.calls.length, 2);
});

test("request: retries 429/5xx only, then throws Error with status and code", async () => {
  const slept = [];
  const sleep = async (ms) => void slept.push(ms);
  const f = fakeFetch(({ url }, n) => {
    if (url.pathname.endsWith("/internal")) return reply(TOKEN_OK);
    return n === 2 ? reply({}, 503) : n === 3 ? reply({}, 429) : reply({ code: 0, data: { ok: 1 } });
  });
  const c = createFeishuClient({ appId: "a", appSecret: "s", fetch: f.fn, sleep });
  assert.deepEqual(await c.request("/open-apis/x/v1/y", { query: { a: "1" } }), { ok: 1 });
  assert.equal(slept.length, 2);
  const last = f.calls.at(-1);
  assert.equal(last.init.headers.Authorization, "Bearer t-1");
  assert.equal(last.url.searchParams.get("a"), "1");

  const g = fakeFetch(({ url }) =>
    url.pathname.endsWith("/internal") ? reply(TOKEN_OK) : reply({ code: 1254607, msg: "secret payload" }, 400),
  );
  const c2 = createFeishuClient({ appId: "a", appSecret: "s", fetch: g.fn, sleep });
  await assert.rejects(c2.request("/open-apis/x"), (err) => {
    assert.equal(err.status, 400);
    assert.equal(err.code, 1254607);
    assert.doesNotMatch(err.message, /secret payload|t-1/);
    return true;
  });
  assert.equal(g.calls.length, 2, "4xx is not retried");
  await assert.rejects(c2.request("https://evil.example/open-apis/x"));
});

test("request: timeouts surface as FeishuError", async () => {
  // AbortSignal.timeout timers are unref'd; keep the loop alive until abort.
  const fetch = (url, init) =>
    new Promise((_, reject) => {
      const keep = setTimeout(() => {}, 5000);
      init.signal.addEventListener("abort", () => {
        clearTimeout(keep);
        reject(init.signal.reason);
      });
    });
  const c = createFeishuClient({ appId: "a", appSecret: "s", fetch, timeoutMs: 10 });
  await assert.rejects(c.tenantToken(), (err) => err.name === "FeishuError" && /超时/.test(err.message));
});

const sleep = async () => {};
// Upstream whose connection drops on the call numbers in `drops`.
function droppy(drops, { midBody = false } = {}) {
  let n = 0;
  const f = fakeFetch(({ url }) => {
    if (url.pathname.endsWith("/internal")) return reply(TOKEN_OK);
    if (drops.has(++n)) {
      if (!midBody) throw new TypeError("fetch failed");
      const body = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"code":0,'));
          c.error(new TypeError("terminated"));
        },
      });
      return new Response(body, { status: 200 });
    }
    const page = Number(url.searchParams.get("page_token") ?? 1);
    return reply({ code: 0, data: { items: [{ record_id: "r" + page }], has_more: page < 3, page_token: String(page + 1) } });
  });
  return { ...f, data: () => n };
}
const readAll = async (c) => {
  const ids = [];
  for await (const r of c.bitableRecords("app", "tbl")) ids.push(r.record_id);
  return ids;
};

for (const midBody of [false, true])
  test(`bitableRecords: a dropped connection repeats one page, not the whole read (mid-body: ${midBody})`, async () => {
    const f = droppy(new Set([2, 4]), { midBody });
    const c = createFeishuClient({ appId: "a", appSecret: "s", fetch: f.fn, sleep });
    assert.deepEqual(await readAll(c), ["r1", "r2", "r3"], "no page lost or doubled");
    assert.equal(f.data(), 5, "three pages and two repeats");

    const dead = droppy(new Set([2, 3, 4, 5]), { midBody });
    const c2 = createFeishuClient({ appId: "a", appSecret: "s", fetch: dead.fn, sleep });
    await assert.rejects(readAll(c2), (e) => e.name === "FeishuError" && e.message === "无法连接飞书接口");
    assert.equal(dead.data(), 4, "gives up after two repeats");
  });

test("a dropped connection never repeats a write, a code exchange or a timeout", async () => {
  let calls = 0;
  const fetch = async (url) => {
    if (String(url).endsWith("/internal")) return reply(TOKEN_OK);
    calls++;
    throw new TypeError("fetch failed");
  };
  const c = createFeishuClient({ appId: "a", appSecret: "s", fetch, sleep });
  await assert.rejects(c.request("/open-apis/x", { method: "POST", body: {} }), /无法连接/);
  assert.equal(calls, 1);
  await assert.rejects(c.exchangeCode({ code: "c", redirectUri: "r", codeVerifier: "v" }), /无法连接/);
  assert.equal(calls, 2);
  const slow = async (url) => {
    if (String(url).endsWith("/internal")) return reply(TOKEN_OK);
    calls++;
    throw new DOMException("t", "TimeoutError");
  };
  await assert.rejects(readAll(createFeishuClient({ appId: "a", appSecret: "s", fetch: slow, sleep })), /超时/);
  assert.equal(calls, 3);
});

test("bitableRecords pages through records/search with page_size 500", async () => {
  const pages = {
    "": { items: [{ record_id: "r1", fields: { a: 1 } }], has_more: true, page_token: "p2" },
    p2: { items: [{ record_id: "r2", fields: {} }, { record_id: "r3" }], has_more: true, page_token: "p3" },
    p3: { items: [{ record_id: "r4", fields: {} }], has_more: false },
  };
  const f = fakeFetch(({ url, init }) => {
    if (url.pathname.endsWith("/internal")) return reply(TOKEN_OK);
    assert.equal(init.method, "POST");
    assert.equal(url.pathname, "/open-apis/bitable/v1/apps/bascnApp/tables/tblX/records/search");
    assert.equal(url.searchParams.get("page_size"), "500");
    return reply({ code: 0, data: pages[url.searchParams.get("page_token") ?? ""] });
  });
  const c = createFeishuClient({ appId: "a", appSecret: "s", fetch: f.fn });
  const ids = [];
  for await (const r of c.bitableRecords("bascnApp", "tblX", { fieldNames: ["客户"], viewId: "vew1" }))
    ids.push(r.record_id);
  assert.deepEqual(ids, ["r1", "r2", "r3", "r4"]);
  const body = JSON.parse(f.calls[1].body);
  assert.deepEqual(body.field_names, ["客户"]);
  assert.equal(body.view_id, "vew1");
  await assert.rejects(async () => {
    for await (const _ of c.bitableRecords("../x", "tblX"));
  });
});

test("bitableRecords stops on a repeated page token", async () => {
  const f = fakeFetch(({ url }) =>
    url.pathname.endsWith("/internal")
      ? reply(TOKEN_OK)
      : reply({ code: 0, data: { items: [], has_more: true, page_token: "same" } }),
  );
  const c = createFeishuClient({ appId: "a", appSecret: "s", fetch: f.fn });
  await assert.rejects(async () => {
    for await (const _ of c.bitableRecords("app", "tbl"));
  }, /分页标记重复/);
});

test("exchangeCode uses the v3 token endpoint once; userInfo maps to Identity", async () => {
  const f = fakeFetch(({ url, init }) => {
    if (url.pathname === "/oauth/v3/token") return reply({ code: 0, access_token: "u-1", expires_in: 7200 });
    assert.equal(url.pathname, "/open-apis/authen/v1/user_info");
    assert.equal(init.headers.Authorization, "Bearer u-1");
    return reply({
      code: 0,
      data: { open_id: "ou_1", union_id: "on_1", user_id: "u1", tenant_key: "tk", name: "张三", mobile: "x" },
    });
  });
  const c = createFeishuClient({ appId: "cli", appSecret: "sec", fetch: f.fn });
  const token = await c.exchangeCode({ code: "C", redirectUri: "https://crm.example.com/cb", codeVerifier: "V" });
  assert.deepEqual(token, { accessToken: "u-1", expiresIn: 7200 });
  const ex = f.calls[0];
  assert.equal(ex.url.origin, "https://accounts.feishu.cn");
  assert.equal(ex.init.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(ex.body)), {
    grant_type: "authorization_code",
    client_id: "cli",
    client_secret: "sec",
    code: "C",
    redirect_uri: "https://crm.example.com/cb",
    code_verifier: "V",
  });
  assert.deepEqual(await c.userInfo("u-1"), {
    openId: "ou_1",
    unionId: "on_1",
    userId: "u1",
    tenantKey: "tk",
    name: "张三",
  });

  const bad = fakeFetch(() => reply({ code: 20050, error: "server_error" }, 500));
  const c2 = createFeishuClient({ appId: "cli", appSecret: "sec", fetch: bad.fn });
  await assert.rejects(c2.exchangeCode({ code: "C", redirectUri: "r", codeVerifier: "V" }), { code: 20050 });
  assert.equal(bad.calls.length, 1, "authorization codes are never retried");
});

// Events -------------------------------------------------------------------

const KEY = "enc-key";
const VTOKEN = "verify-token";

test("decrypt matches the official example; encrypt round-trips", () => {
  assert.equal(decrypt("P37w+VZImNgPEO1RBhJ6RtKl7n6zymIbEG1pReEzghk=", "test key"), "hello world");
  const text = JSON.stringify({ 中文: "数据", n: 1 });
  assert.equal(decrypt(encrypt(text, KEY), KEY), text);
  // A fixed IV: with a random one the wrong key leaves valid padding about once in 260 runs.
  assert.throws(() => decrypt(encrypt(text, KEY, Buffer.alloc(16)), "other"));
  assert.throws(() => decrypt("short", KEY));
});

test("signature: valid, wrong and stale", () => {
  const rawBody = Buffer.from('{"encrypt":"abc"}');
  const now = 1_700_000_000_000;
  const timestamp = String(now / 1000);
  const signature = sign({ timestamp, nonce: "n1", encryptKey: KEY, rawBody });
  assert.ok(verifySignature({ timestamp, nonce: "n1", signature, encryptKey: KEY, rawBody, now }));
  assert.ok(!verifySignature({ timestamp, nonce: "n2", signature, encryptKey: KEY, rawBody, now }));
  assert.ok(!verifySignature({ timestamp, nonce: "n1", signature: "0".repeat(64), encryptKey: KEY, rawBody, now }));
  assert.ok(!verifySignature({ timestamp, nonce: "n1", signature, encryptKey: KEY, rawBody, now: now + 12 * 3600_000 + 1000 }))
  assert.ok(verifySignature({ timestamp, nonce: "n1", signature, encryptKey: KEY, rawBody, now: now + 7.2 * 3600_000 }), "Feishu retries up to ~7.1 h");;
  assert.ok(!verifySignature({ nonce: "n1", signature, encryptKey: KEY, rawBody, now }));
});

function wrap(payload, { now = 1_700_000_000_000, sig } = {}) {
  const rawBody = Buffer.from(JSON.stringify({ encrypt: encrypt(JSON.stringify(payload), KEY) }));
  const timestamp = String(Math.floor(now / 1000));
  const headers = {
    "x-lark-request-timestamp": timestamp,
    "x-lark-request-nonce": "nonce",
    "x-lark-signature": sig ?? sign({ timestamp, nonce: "nonce", encryptKey: KEY, rawBody }),
  };
  return { rawBody, headers, verificationToken: VTOKEN, encryptKey: KEY, now };
}

test("parseCallback: challenge, v1/v2 events, bad token/signature, plaintext", () => {
  const ch = parseCallback({ ...wrap({ type: "url_verification", token: VTOKEN, challenge: "c1" }), headers: {} });
  assert.deepEqual(ch, { kind: "challenge", challenge: "c1" });
  assert.throws(
    () => parseCallback({ ...wrap({ type: "url_verification", token: "x", challenge: "c1" }), headers: {} }),
    { status: 401 },
  );

  const v2 = parseCallback(
    wrap({ schema: "2.0", header: { event_id: "e1", token: VTOKEN, event_type: "x.y", tenant_key: "tk" }, event: {} }),
  );
  assert.deepEqual([v2.kind, v2.id, v2.type, v2.tenantKey], ["event", "e1", "x.y", "tk"]);

  const v1 = parseCallback(
    wrap({ uuid: "u1", token: VTOKEN, type: "event_callback", event: { type: "approval_instance", tenant_key: "tk" } }),
  );
  assert.deepEqual([v1.id, v1.type], ["u1", "approval_instance"]);

  const evt = { schema: "2.0", header: { event_id: "e1", token: "wrong", event_type: "x" }, event: {} };
  assert.throws(() => parseCallback(wrap(evt)), { status: 401 });
  evt.header.token = VTOKEN;
  assert.throws(() => parseCallback(wrap(evt, { sig: "f".repeat(64) })), { status: 401 });
  const stale = wrap(evt);
  assert.throws(() => parseCallback({ ...stale, now: stale.now + 13 * 3600_000 }), { status: 401 });
  assert.throws(
    () => parseCallback({ ...wrap(evt), rawBody: Buffer.from(JSON.stringify(evt)) }),
    { status: 400 },
  );
});

test("deduper remembers ids within TTL and stays bounded", () => {
  let t = 0;
  const d = createDeduper({ max: 3, ttlMs: 1000, now: () => t });
  assert.equal(d.check("a"), false);
  assert.equal(d.check("a"), true);
  t = 1001;
  assert.equal(d.check("a"), false, "expired ids are forgotten");
  for (const id of ["b", "c", "d", "e"]) d.check(id);
  assert.ok(d.size <= 4);
});

test("normalizeEvent keeps identifiers only", () => {
  const appr = normalizeEvent({
    type: "approval_instance",
    body: { event: { approval_code: "A", instance_code: "I", status: "APPROVED", uuid: "x" } },
  });
  assert.deepEqual(appr.invalidate, { type: "approval", approvalCode: "A", instanceCode: "I", status: "APPROVED" });

  const bit = normalizeEvent({
    type: "drive.file.bitable_record_changed_v1",
    body: { event: { file_token: "F", table_id: "T", action_list: [{ record_id: "r1", after_value: [{ field_value: "秘密" }] }] } },
  });
  assert.deepEqual(bit.invalidate, { type: "bitable", appToken: "F", tableId: "T", recordIds: ["r1"] });
  assert.doesNotMatch(JSON.stringify(bit), /秘密/);

  assert.deepEqual(normalizeEvent({ type: "task.task.updated_v1", body: { event: { task_id: "t1" } } }).invalidate, {
    type: "task",
    taskId: "t1",
  });
  const del = normalizeEvent({
    type: "contact.user.deleted_v3",
    body: { event: { object: { open_id: "ou_x", name: "张三", mobile: "1" } } },
  });
  assert.equal(del.revokeOpenId, "ou_x");
  assert.deepEqual(del.invalidate, { type: "user.deleted", openId: "ou_x" });
  assert.equal(normalizeEvent({ type: "contact.user.updated_v3", body: { event: { object: { open_id: "ou_y" } } } }).revokeOpenId, "ou_y");
  assert.equal(normalizeEvent({ type: "im.message.receive_v1", body: { event: {} } }), null);
});

test("batchGetRecords asks for creator open_id via automatic fields", async () => {
  const f = fakeFetch(({ url, body }) => {
    if (url.pathname.endsWith("/internal")) return reply(TOKEN_OK);
    assert.equal(url.pathname, "/open-apis/bitable/v1/apps/app/tables/tbl/records/batch_get");
    assert.deepEqual(JSON.parse(body), { record_ids: ["r1"], user_id_type: "open_id", automatic_fields: true });
    return reply({ code: 0, data: { records: [{ record_id: "r1", fields: { a: 1 }, created_by: { id: "ou_1", name: "x" } }] } });
  });
  const c = createFeishuClient({ appId: "a", appSecret: "s", fetch: f.fn });
  assert.deepEqual(await c.batchGetRecords("app", "tbl", ["r1", "bad id"]), [
    { record_id: "r1", fields: { a: 1 }, created_by: { id: "ou_1" } },
  ]);
  await assert.rejects(c.batchGetRecords("app", "tbl", Array.from({ length: 101 }, (_, i) => "r" + i)));
});
