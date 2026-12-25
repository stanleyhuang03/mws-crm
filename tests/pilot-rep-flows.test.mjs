// 一线业务用示例映射 + 示例流程注册表能走通三个入口：新客户登记、寄样申请、报价申请。
// 浏览器只拿到链接；表单在飞书里打开。全部为虚构数据。
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { loadConfig } from "../server/config.mjs";
import { createApp } from "../server/http.mjs";
import { createSessionStore, createCookies } from "../server/sessions.mjs";
import { createDataService } from "../server/data/service.mjs";
import { createBitableSource, validateMapping } from "../server/data/sources/bitable.mjs";
import { createFlows, createLedger, loadFlowRegistry } from "../server/flows.mjs";
import { assemble as bundle } from "../scripts/build.mjs";

const json = async (p) => JSON.parse(await readFile(new URL(p, import.meta.url), "utf8"));
const mapping = validateMapping(await json("../config/bitable-mapping.example.json"));
const m = mapping.tables;
const who = (id) => [{ id }];
// 示例映射原样：没有 flows 主数据表。
const TABLES = {
  [m.staff.tableId]: [["S001", "ou_a", "业务员"], ["S002", "ou_b", "业务员"], ["E001", "ou_e", "研发助理"], ["M001", "ou_m", "大区经理"], ["D001", "ou_d", "营销总监"], ["R001", "ou_r", "研发总监"]].map(([code, id, title]) => ({ record_id: "recS" + code, fields: { 编码: code, 员工名称: "员工" + code, 人员: who(id), "人员.职务": title } })),
  [m.staff.join.tableId]: ["ou_a", "ou_b", "ou_m", "ou_d", "ou_r"].map((id) => ({ record_id: "recR" + id, fields: { "人员 2": who(id), ...(!["ou_d", "ou_r"].includes(id) && { 所属区域: "南区" }), 在职状态: "在职", Q1目标: 3000, Q2目标: 3000, Q3目标: 3000, Q4目标: 3000 } })),
  [m.customers.tableId]: [["C001", "虚构经销甲", "咸味-经销商", "ou_a"], ["C002", "虚构食品厂乙", "咸味-工业", "ou_a"], ["C003", "虚构经销丙", "咸味-经销商", "ou_b"]]
    .map(([code, name, cls, owner]) => ({ record_id: "rec" + code, fields: { 金蝶客户编码: code, 客户名称: name, 客户类别: cls, 业务员姓名: who(owner) } })),
  [m.products.tableId]: [{ record_id: "recP1", fields: { 产品编码: "P1", 产品名称: "虚构产品" } }],
  [m.orders.tableId]: [{ record_id: "recO1", fields: { 订单内码: "SO1", 订单日期: "2026-12-01", 金蝶客户编码: "C001", 订单状态: "已审核" } }],
  [m.orderLines.tableId]: [{ record_id: "recL1", fields: { 订单内码: "SO1", 产品编码: "P1", 销售金额: 12000 } }],
};

async function setup() {
  const config = loadConfig({ CRM_BASE_URL: "https://crm.example.com", FEISHU_APP_ID: "cli_test", FEISHU_APP_SECRET: "secret-test", FEISHU_TENANT_KEYS: "t", SESSION_SECRET: "s".repeat(40) });
  const feishu = { async *bitableRecords(app, table) { yield* TABLES[table] ?? []; } };
  const data = await createDataService({ source: createBitableSource({ feishu, mapping, asOf: "2026-12-15" }), env: { FEISHU_TENANT_KEYS: "t", CRM_FULL_SCOPE_STAFF_CODES: "D001" }, computeSignals: null });
  const hosts = ["feishu.cn"];
  const flows = createFlows({ registry: loadFlowRegistry(await json("../config/flows.example.json"), { hosts }), ledger: createLedger({}), data, feishu: {}, hosts });
  const sessions = createSessionStore({ ttlMs: config.sessionTtlMs });
  const server = createServer(createApp({ config, feishu: {}, sessions, data, assets: new Map([["index.html", '<div id="mws" data-view="static"></div>'], ["app.js", "x"]]), flows })).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const cookies = createCookies({ secret: config.sessionSecret, secure: config.secure });
  const as = async (openId) => {
    const identity = { openId, tenantKey: "t" };
    const principal = await data.principal(identity);
    assert.ok(principal, openId + " 应能登录");
    const cookie = cookies.session.set(sessions.create({ identity, principal }).id, 60).split(";")[0];
    return (path) => fetch("http://127.0.0.1:" + server.address().port + path, { redirect: "manual", headers: { cookie } });
  };
  return { get: await as("ou_a"), as, close: () => server.close() };
}

// 用真实前端渲染员工快照，返回各页 HTML 中的 /crm/flow 链接。
async function render(state) {
  const root = { dataset: { view: "staff" }, innerHTML: "", addEventListener() {}, querySelector: () => null, getBoundingClientRect: () => ({ top: 0 }), setAttribute() {}, removeAttribute() {} };
  const env = { document: { getElementById: () => root }, URL, location: { hash: "", origin: "http://localhost", replace() {} }, history: { replaceState() {} }, fetch: async () => ({ ok: true, status: 200, json: async () => structuredClone(state) }) };
  runInNewContext((await bundle()).replace("boot().catch", "globalThis.ready=boot().then(()=>{globalThis.app={S,openPage,draw,sales:()=>sales}});globalThis.ready.catch"), env);
  await env.ready;
  const links = () => [...root.innerHTML.matchAll(/href="(\/crm\/flow\?[^"]+)"/g)].map((x) => x[1].replaceAll("&amp;", "&"));
  return { app: env.app, links, html: () => root.innerHTML };
}

test("示例映射没有 flows 主数据表：登记过的流程仍然下发，名称只配置一次", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const state = await (await ctx.get("/crm/state")).json();
  assert.deepEqual(Object.keys(state.meta.flows).sort(), ["促销费用申请", "初次拜访登记", "商机跟进", "寄样申请", "报价申请", "拜访记录", "联合拜访"].sort());
  assert.deepEqual(state.meta.flows.报价申请, { kind: "approval", via: "server" });
  assert.doesNotMatch(JSON.stringify(state.meta.flows), /https?:/, "网址不下发");
});

test("一线业务：新客户登记、寄样申请、报价申请都有入口，并能打开飞书", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const state = await (await ctx.get("/crm/state")).json();
  const { app, links, html } = await render(state);
  const linkFor = (name) => links().find((h) => h.includes("name=" + encodeURIComponent(name)));

  // 新客户登记：还没有客户，链接不带客户，服务端不应拒绝。
  app.openPage("new", 1);
  const register = linkFor("初次拜访登记");
  assert.ok(register, "新商开发页有 初次拜访登记 入口");
  assert.doesNotMatch(html(), /流程尚未接入/);
  const r1 = await ctx.get(register);
  assert.equal(r1.status, 302, "初次拜访登记 不需要客户");
  const target = new URL(r1.headers.get("location"));
  assert.equal(target.hostname, "example.feishu.cn");
  assert.equal(target.searchParams.get("prefill_业务员编码"), "S001");
  assert.ok(target.searchParams.get("prefill_CRM编号"));

  // 寄样申请、报价申请：在业务员自己的客户页上。
  const mine = app.sales().find((r) => r.client === "虚构食品厂乙");
  app.openPage("plans", 2, mine.id);
  for (const [name, host] of [["寄样申请", "example.feishu.cn"], ["报价申请", "applink.feishu.cn"]]) {
    const href = linkFor(name);
    assert.ok(href, `客户页有 ${name} 入口`);
    const res = await ctx.get(href);
    assert.equal(res.status, 302, name);
    assert.equal(new URL(res.headers.get("location")).hostname, host);
  }
  assert.equal(new URL((await ctx.get(linkFor("寄样申请"))).headers.get("location")).searchParams.get("prefill_客户编码"), "C002");
  // 经销商客户页同样有入口。
  app.openPage("plans", 1, app.sales().find((r) => r.client === "虚构经销甲").id);
  assert.ok(linkFor("寄样申请") && linkFor("报价申请"));
});

test("需要客户的流程不带客户仍被拒绝；别人的客户仍是 404；流程记录只属于本人", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const q = (name, rest = "") => "/crm/flow?name=" + encodeURIComponent(name) + rest;
  assert.equal((await ctx.get(q("寄样申请"))).status, 400, "寄样申请 预填客户编码，必须带客户");
  assert.equal((await ctx.get(q("拜访记录", "&customer="))).status, 400);
  const state = await (await ctx.get("/crm/state")).json();
  assert.deepEqual(state.sales.map((r) => r.client), ["虚构经销甲", "虚构食品厂乙"]);
  assert.equal((await ctx.get(q("寄样申请", "&customer=2"))).status, 404, "同事的客户");
  assert.equal((await ctx.get(q("初次拜访登记", "&customer=2"))).status, 404, "带了客户就照常鉴权");
  assert.equal((await ctx.get(q("初次拜访登记"))).status, 302);
  const { flows } = await (await ctx.get("/crm/flows")).json();
  assert.deepEqual(flows.map((f) => [f.flow, f.customer, f.status]), [["初次拜访登记", null, "opened"]]);
});

test("不带客户的流程只对登记客户的岗位开放：研发打不开，也拿不到 crm_ref", async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const path = "/crm/flow?name=" + encodeURIComponent("初次拜访登记");
  const rd = await ctx.as("ou_r");
  assert.equal((await (await rd("/crm/state")).json()).role, 3);
  const refused = await rd(path);
  assert.equal(refused.status, 404, "与主干一致：研发没有可见客户，流程一律 404");
  assert.equal(refused.headers.get("location"), null);
  assert.deepEqual((await (await rd("/crm/flows")).json()).flows, [], "没有开出流程记录");
  // 业务、大区经理、项目负责人照常。
  for (const id of ["ou_a", "ou_m", "ou_d"]) {
    const res = await (await ctx.as(id))(path);
    assert.equal(res.status, 302, id);
    assert.ok(new URL(res.headers.get("location")).searchParams.get("prefill_CRM编号"));
  }
});
