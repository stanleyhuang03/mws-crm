import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { loadConfig } from "../server/config.mjs";
import { createApp } from "../server/http.mjs";
import { createSessionStore, createCookies } from "../server/sessions.mjs";

const ENV = {
  CRM_BASE_URL: "https://crm.example.com",
  FEISHU_APP_ID: "cli_test",
  FEISHU_APP_SECRET: "secret-test",
  FEISHU_TENANT_KEYS: "tenant-ok",
  SESSION_SECRET: "x".repeat(40),
  SESSION_TTL_MINUTES: "60",
};
const ASSETS = new Map([
  ["index.html", '<div id="mws" data-view="static"></div>'],
  ["app.js", "app()"],
]);
const STAFF = { staffCode: "S001", role: 0, person: 0, region: 0, name: "测试" };

async function setup({ users = { ou_ok: STAFF }, identity, exchangeFails = false, denial } = {}) {
  const clock = { t: 1_700_000_000_000 };
  const now = () => clock.t;
  const config = loadConfig(ENV);
  const calls = { exchange: [], principal: 0 };
  const directory = { ...users };
  const feishu = {
    async exchangeCode(args) {
      calls.exchange.push(args);
      if (exchangeFails) throw Object.assign(new Error("x"), { name: "FeishuError", code: 20003 });
      return { accessToken: "u-token", expiresIn: 7200 };
    },
    async userInfo(token) {
      assert.equal(token, "u-token");
      return identity ?? { openId: "ou_ok", tenantKey: "tenant-ok", name: "测试" };
    },
  };
  const data = {
    async principal(id) {
      calls.principal++;
      return directory[id.openId] ?? null;
    },
    async snapshot(p) {
      return { role: p.role, person: 0, region: 0, preview: false, sales: [], portfolio: [], samples: [], meta: {} };
    },
    async matches() {
      return { rows: [] };
    },
    invalidate() {},
    async health() {
      return { ok: true, source: "fake" };
    },
    ...(denial && { denial: async () => denial }),
  };
  const sessions = createSessionStore({ ttlMs: config.sessionTtlMs, now });
  const app = createApp({ config, feishu, sessions, data, assets: ASSETS, now });
  const server = createServer(app).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const get = (path, cookie) => fetch(base + path, { redirect: "manual", headers: cookie ? { cookie } : {} });
  return { clock, calls, directory, sessions, get, close: () => server.close() };
}

const cookieOf = (res, name) => {
  const c = res.headers.getSetCookie().find((s) => s.startsWith(name + "="));
  return c ? c.split(";")[0] : null;
};

async function startLogin(ctx) {
  const res = await ctx.get("/crm/auth/login");
  assert.equal(res.status, 302);
  const url = new URL(res.headers.get("location"));
  return { url, state: url.searchParams.get("state"), loginCookie: cookieOf(res, "__Host-crm_login") };
}

async function signIn(ctx) {
  const a = await startLogin(ctx);
  const res = await ctx.get(`/crm/auth/callback?code=c&state=${a.state}`, a.loginCookie);
  return cookieOf(res, "__Host-crm_session");
}

test("full login: PKCE S256 + state, session cookie, then state is single-use", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);

  const nav = await ctx.get("/crm/");
  assert.equal(nav.status, 302);
  assert.equal(nav.headers.get("location"), "/crm/auth/login");

  const { url, state, loginCookie } = await startLogin(ctx);
  assert.equal(url.origin + url.pathname, "https://accounts.feishu.cn/open-apis/authen/v1/authorize");
  assert.equal(url.searchParams.get("client_id"), "cli_test");
  assert.equal(url.searchParams.get("redirect_uri"), "https://crm.example.com/crm/auth/callback");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.has("scope"), false, "identity only: no scopes");
  assert.match(state, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(loginCookie);

  const cb = await ctx.get(`/crm/auth/callback?code=abc_123&state=${state}`, loginCookie);
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get("location"), "/crm/");
  const setCookies = cb.headers.getSetCookie();
  const session = cookieOf(cb, "__Host-crm_session");
  assert.ok(session);
  const attrs = setCookies.find((s) => s.startsWith("__Host-crm_session="));
  for (const a of [/Path=\//, /HttpOnly/, /Secure/, /SameSite=Lax/]) assert.match(attrs, a);
  assert.ok(setCookies.some((s) => s.startsWith("__Host-crm_login=;") && /Max-Age=0/.test(s)));

  const [exchange] = ctx.calls.exchange;
  assert.equal(exchange.code, "abc_123");
  assert.equal(exchange.redirectUri, "https://crm.example.com/crm/auth/callback");
  assert.equal(
    createHash("sha256").update(exchange.codeVerifier).digest("base64url"),
    url.searchParams.get("code_challenge"),
  );

  const stateRes = await ctx.get("/crm/state", session);
  assert.equal(stateRes.status, 200);
  assert.equal((await stateRes.json()).preview, false);
  assert.equal((await ctx.get("/crm/", session)).status, 200);
  assert.equal((await ctx.get("/crm/auth/login", session)).headers.get("location"), "/crm/");

  const replay = await ctx.get(`/crm/auth/callback?code=abc_123&state=${state}`, loginCookie);
  assert.equal(replay.status, 400);
  assert.equal(ctx.calls.exchange.length, 1);
  assert.equal(cookieOf(replay, "__Host-crm_session"), null);
});

test("wrong state, missing or mismatched binding cookie create no session", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const a = await startLogin(ctx);
  const b = await startLogin(ctx);

  assert.equal((await ctx.get("/crm/auth/callback?code=c&state=" + "A".repeat(43), a.loginCookie)).status, 400);
  assert.equal((await ctx.get(`/crm/auth/callback?code=c&state=${a.state}`)).status, 400);
  // The failed attempt consumed the state.
  assert.equal((await ctx.get(`/crm/auth/callback?code=c&state=${a.state}`, a.loginCookie)).status, 400);
  assert.equal((await ctx.get(`/crm/auth/callback?code=c&state=${b.state}`, a.loginCookie)).status, 400);

  const c = await startLogin(ctx);
  const forged = c.loginCookie.replace(/\.[^.]+$/, ".forged");
  assert.equal((await ctx.get(`/crm/auth/callback?code=c&state=${c.state}`, forged)).status, 400);

  assert.equal(ctx.calls.exchange.length, 0);
  assert.equal(ctx.sessions.size, 0);
});

test("expired login transaction is refused", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const a = await startLogin(ctx);
  ctx.clock.t += 11 * 60_000;
  assert.equal((await ctx.get(`/crm/auth/callback?code=c&state=${a.state}`, a.loginCookie)).status, 400);
  assert.equal(ctx.calls.exchange.length, 0);
});

test("user cancels authorisation", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const a = await startLogin(ctx);
  const res = await ctx.get(`/crm/auth/callback?error=access_denied&state=${a.state}`, a.loginCookie);
  assert.equal(res.status, 403);
  assert.match(await res.text(), /重新登录/);
  assert.equal(ctx.sessions.size, 0);
});

test("tenant outside the allow-list is refused without a session", async (t) => {
  const ctx = await setup({ identity: { openId: "ou_ok", tenantKey: "tenant-other" } });
  t.after(ctx.close);
  const a = await startLogin(ctx);
  const res = await ctx.get(`/crm/auth/callback?code=c&state=${a.state}`, a.loginCookie);
  assert.equal(res.status, 403);
  assert.equal(cookieOf(res, "__Host-crm_session"), null);
  assert.equal(ctx.calls.principal, 0);
  assert.equal(ctx.sessions.size, 0);
});

test("identity without CRM principal gets 403 未授权 and no session", async (t) => {
  const ctx = await setup({ users: {} });
  t.after(ctx.close);
  const a = await startLogin(ctx);
  const res = await ctx.get(`/crm/auth/callback?code=c&state=${a.state}`, a.loginCookie);
  assert.equal(res.status, 403);
  assert.match(await res.text(), /未授权/);
  assert.equal(cookieOf(res, "__Host-crm_session"), null);
  assert.equal(ctx.sessions.size, 0);
});

test("a refused identity is told what is missing", async (t) => {
  const ctx = await setup({ users: {}, denial: { code: "inactive", message: "销售人员表中没有你的在职记录。" } });
  t.after(ctx.close);
  const a = await startLogin(ctx);
  const res = await ctx.get(`/crm/auth/callback?code=c&state=${a.state}`, a.loginCookie);
  assert.equal(res.status, 403);
  assert.match(await res.text(), /销售人员表中没有你的在职记录。请联系信息化负责人。/);
  assert.equal(ctx.sessions.size, 0);
});

test("Feishu exchange failure shows a safe page", async (t) => {
  const ctx = await setup({ exchangeFails: true });
  t.after(ctx.close);
  const a = await startLogin(ctx);
  const res = await ctx.get(`/crm/auth/callback?code=c&state=${a.state}`, a.loginCookie);
  assert.equal(res.status, 502);
  assert.doesNotMatch(await res.text(), /20003|stack|Error/);
});

test("session expires at its absolute TTL", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const session = await signIn(ctx);
  ctx.clock.t += 59 * 60_000;
  assert.equal((await ctx.get("/crm/state", session)).status, 200);
  ctx.clock.t += 2 * 60_000;
  const res = await ctx.get("/crm/state", session);
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "登录过期" });
});

test("de-authorised staff lose access at the next principal re-check", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const session = await signIn(ctx);
  const before = ctx.calls.principal;
  ctx.clock.t += 60_000;
  assert.equal((await ctx.get("/crm/state", session)).status, 200);
  assert.equal(ctx.calls.principal, before, "no re-check within 5 minutes");
  delete ctx.directory.ou_ok;
  ctx.clock.t += 5 * 60_000;
  assert.equal((await ctx.get("/crm/state", session)).status, 401);
  assert.equal(ctx.sessions.size, 0);
});

test("tampered or forged session cookies are rejected", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const session = await signIn(ctx);
  const [name, value] = session.split("=");
  const [id, mac] = value.split(".");
  const flipped = id.slice(0, -1) + (id.endsWith("A") ? "B" : "A");
  for (const bad of [`${name}=${flipped}.${mac}`, `${name}=${id}`, `${name}=${id}.${mac}x`, `crm_session=${value}`])
    assert.equal((await ctx.get("/crm/state", bad)).status, 401, bad);
  const otherKey = createCookies({ secret: "y".repeat(40), secure: true }).session.set(id, 60).split(";")[0];
  assert.equal((await ctx.get("/crm/state", otherKey)).status, 401);
});

test("re-login replaces the previous session", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const first = await signIn(ctx);
  const a = await startLogin(ctx);
  const res = await ctx.get(`/crm/auth/callback?code=c&state=${a.state}`, `${a.loginCookie}; ${first}`);
  assert.equal(res.status, 302);
  assert.equal((await ctx.get("/crm/state", first)).status, 401);
  assert.equal(ctx.sessions.size, 1);
});
