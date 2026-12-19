import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { loadConfig } from "../server/config.mjs";
import { createApp } from "../server/http.mjs";
import { createSessionStore, createCookies } from "../server/sessions.mjs";
import { FEATURES } from "../server/data/schema.mjs";

const env = {
  CRM_BASE_URL: "https://crm.example.com",
  FEISHU_APP_ID: "cli_test",
  FEISHU_APP_SECRET: "fixture-only",
  FEISHU_TENANT_KEYS: "mock",
  SESSION_SECRET: "a".repeat(40),
};
const testPath = "/crm/staff-test";

async function serverFor(t, codes = "S001", policy = {}) {
  const config = loadConfig({ ...env, CRM_TEST_STAFF_CODES: codes });
  const sessions = createSessionStore({ ttlMs: config.sessionTtlMs });
  const cookies = createCookies({ secret: config.sessionSecret, secure: config.secure });
  const data = {
    snapshot: async ({ role, person, region }) => ({
      role, person, region, preview: false, canTest: true,
      sales: [{ id: 0, client: "employee-only" }],
      meta: { features: policy, flows: { "拜访记录": { via: "server" } }, staff: ["employee-only"] },
    }),
    matches: async () => { throw Error("The test matrix must not call the live matrix service"); },
  };
  const assets = new Map([["index.html", '<div id="mws" data-view="static"></div>']]);
  const http = createServer(createApp({ config, feishu: {}, sessions, data, assets })).listen(0, "127.0.0.1");
  await new Promise(resolve => http.once("listening", resolve));
  t.after(() => http.close());
  const login = (role = 0, staffCode = "S001") => {
    const session = sessions.create({
      identity: { openId: "ou_" + staffCode, tenantKey: "mock" },
      principal: { staffCode, role, person: 9, region: 1 },
    });
    return cookies.session.set(session.id, 60).split(";")[0];
  };
  const req = (path, cookie, method = "GET") =>
    fetch("http://127.0.0.1:" + http.address().port + path,
      { method, headers: cookie ? { cookie } : {}, redirect: "manual" });
  return { req, login, data };
}

test("测试空间不接受通配符，默认关闭，不使用上游传入的授权标志", async (t) => {
  assert.throws(() => loadConfig({ ...env, CRM_TEST_STAFF_CODES: "*" }), /CRM_TEST_STAFF_CODES/);
  assert.deepEqual(loadConfig({ ...env, CRM_TEST_STAFF_CODES: " S001, M101,S001 " }).testStaffCodes, ["S001", "M101"]);
  assert.deepEqual(loadConfig(env).testStaffCodes, []);
  const { req, login } = await serverFor(t, "");
  assert.equal((await req(testPath, login())).status, 403);
  assert.equal((await (await req("/crm/state", login())).json()).canTest, undefined);
});

test("员工测试入口要求有效会话及精确员工编码，不能由 URL 切换角色或写入", async (t) => {
  const { req, login } = await serverFor(t);
  for (const path of [testPath, testPath + "/matches?customer=0"]) {
    assert.equal((await req(path)).status, 401);
    assert.equal((await req(path, login(2, "S00"))).status, 403);
    assert.equal((await req(path, login(), "POST")).status, 405);
  }
  for (const suffix of ["?role=2", "?person=1", "/matches?customer=0&role=2", "/matches?customer=0&customer=1"])
    assert.equal((await req(testPath + suffix, login())).status, 400);
  assert.equal((await (await req("/crm/state", login())).json()).canTest, true);
});

test("四岗使用同岗测试替身，员工数据与测试数据往返隔离，研发无客户权限", async (t) => {
  const { req, login } = await serverFor(t);
  for (const role of [0, 1, 2, 3]) {
    const cookie = login(role);
    const live = await (await req("/crm/state", cookie)).json();
    const response = await req(testPath, cookie);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const state = await response.json();
    assert.equal(state.canTest, true);
    assert.equal(state.space, "staff-test");
    assert.equal(state.preview, false);
    assert.equal(state.role, role);
    assert.equal(state.person, 0);
    assert.equal(state.region, 0);
    assert.deepEqual(state.meta.flows, {});
    assert.deepEqual(state.meta.flowHosts, []);
    assert.doesNotMatch(JSON.stringify(state), /employee-only|经营计划节点|禾谷中央厨房|河畔餐饮/);
    assert.equal(state.samples.length > 0, role >= 2);
    assert.equal(state.sales.length > 0, role !== 3);
    if (role === 0) assert.ok(state.sales.every(r => r.p === state.person));
    if (role === 1) assert.ok(state.sales.every(r => r.area === state.region));
    const visible = new Set(state.sales.map(r => r.id));
    assert.ok(state.trends.every(s => s.salesIds.every(id => visible.has(id))));
    assert.ok(state.sales.every(r => !r.terminalPlan?.contacts && !r.terminalPlan?.direction &&
      !Object.hasOwn(r.terminalPlan ?? {}, "categoryPurchasesWan") && !r.dealerPlan?.visitFactory));
    assert.ok(state.portfolio.every(r => !Object.hasOwn(r, "supportDays") && !Object.hasOwn(r, "incrementWan")));
    assert.equal((await req(testPath + "/matches?customer=0", cookie)).status, role === 3 ? 404 : 200);
    assert.deepEqual(await (await req("/crm/state", cookie)).json(), live);
  }
});

test("测试矩阵复用范围与分页，策略关闭后行键也不泄露下游名称", async (t) => {
  const policy = Object.fromEntries(FEATURES.map(k => [k, true]));
  const { req, login, data } = await serverFor(t, "S001", policy);
  const cookie = login();
  const read = (query) => req(testPath + "/matches?customer=" + query, cookie);
  assert.equal((await read("8")).status, 404);
  assert.equal((await req(testPath + "/matches?customer=40", login(1))).status, 404);
  assert.equal((await read("4&page=1")).status, 200);
  assert.equal((await (await read("4&page=1")).json()).offset, 5);
  const matrix = await (await read("0")).json();
  assert.match(matrix.customer, /测试/);
  assert.ok(matrix.rows.some(r => r.subject));
  policy.downstreamNames = false;
  const hidden = await (await read("0")).json();
  assert.ok(hidden.rows.every(r => !Object.hasOwn(r, "subject") && /^\d+$/.test(r.id)));
  assert.doesNotMatch(JSON.stringify(hidden), /禾谷中央厨房|河畔餐饮/);
  data.snapshot = async () => { throw Object.assign(Error("业务服务暂不可用"), { status: 503 }); };
  assert.equal((await req(testPath, cookie)).status, 503);
  assert.equal((await read("0")).status, 503);
});
