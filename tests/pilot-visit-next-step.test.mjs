// 拜访记录里填的下一步和下次跟进日期，要回到业务员自己的待办里。
// 示例映射 + 真实前端渲染；全部为虚构数据。
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createDataService } from "../server/data/service.mjs";
import { createBitableSource, validateMapping } from "../server/data/sources/bitable.mjs";
import { assemble as bundle } from "../scripts/build.mjs";

const mapping = validateMapping(JSON.parse(await readFile(new URL("../config/bitable-mapping.example.json", import.meta.url), "utf8")));
const m = mapping.tables;
const who = (id) => [{ id }];
const link = (id) => ({ link_record_ids: [id] });
const visit = (n, customer, next, due, by, at) => ({ record_id: "recV" + n, fields: { 关联客户名称: link("rec" + customer), 下一步动作: next, 下次跟进日期: due, 拜访人: who(by), 提交时间: Date.parse(at) } });
const TABLES = {
  [m.staff.tableId]: [["S001", "ou_a", "业务员"], ["S002", "ou_b", "业务员"], ["M001", "ou_m", "大区经理"], ["E001", "ou_e", "研发助理"]].map(([code, id, title]) => ({ record_id: "recS" + code, fields: { 编码: code, 员工名称: "员工" + code, 人员: who(id), "人员.职务": title } })),
  [m.staff.join.tableId]: ["ou_a", "ou_b", "ou_m"].map((id) => ({ record_id: "recR" + id, fields: { "人员 2": who(id), 所属区域: "南区", 在职状态: "在职", Q1目标: 3000, Q2目标: 3000, Q3目标: 3000, Q4目标: 3000 } })),
  [m.customers.tableId]: [["C001", "虚构经销甲", "咸味-经销商", "ou_a"], ["C002", "虚构食品厂乙", "咸味-工业", "ou_a"], ["C003", "虚构经销丙", "咸味-经销商", "ou_a"], ["C004", "虚构经销丁", "咸味-经销商", "ou_b"]]
    .map(([code, name, cls, owner]) => ({ record_id: "rec" + code, fields: { 金蝶客户编码: code, 客户名称: name, 客户类别: cls, 业务员姓名: who(owner) } })),
  [m.products.tableId]: [{ record_id: "recP1", fields: { 产品编码: "P1", 产品名称: "虚构产品" } }],
  [m.orders.tableId]: [{ record_id: "recO1", fields: { 订单内码: "SO1", 订单日期: "2026-12-01", 金蝶客户编码: "C001", 订单状态: "已审核" } }],
  [m.orderLines.tableId]: [{ record_id: "recL1", fields: { 订单内码: "SO1", 产品编码: "P1", 销售金额: 12000 } }],
  [m.customerTasks.tableId]: [
    visit(1, "C001", "旧的下一步", "2026-11-20", "ou_a", "2026-11-10"),
    visit(2, "C001", "回访库存并确认补货量", "2026-12-05", "ou_a", "2026-11-28"), // 最新一条，已逾期 10 天
    visit(3, "C002", "陪同确认减量原因", "2026-12-18", "ou_m", "2026-12-09"), // 经理陪访，尚未到期
    visit(4, "C004", "同事客户的下一步", "2026-12-01", "ou_b", "2026-11-25"),
  ],
};

async function snapshot(openId) {
  const feishu = { async *bitableRecords(app, table) { yield* TABLES[table] ?? []; } };
  const data = await createDataService({ source: createBitableSource({ feishu, mapping, asOf: "2026-12-15" }), env: { FEISHU_TENANT_KEYS: "t" }, computeSignals: null });
  const state = await data.snapshot(await data.principal({ openId, tenantKey: "t" }));
  state.meta.flows = { 拜访记录: { kind: "form", via: "server" } };
  return JSON.parse(JSON.stringify(state));
}
const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
async function workbench(state) {
  const root = { dataset: { view: "staff" }, innerHTML: "", addEventListener() {}, querySelector: () => null, getBoundingClientRect: () => ({ top: 0 }), setAttribute() {}, removeAttribute() {} };
  const env = { document: { getElementById: () => root }, URL, location: { hash: "", origin: "http://localhost", replace() {} }, history: { replaceState() {} }, fetch: async () => ({ ok: true, status: 200, json: async () => structuredClone(state) }) };
  runInNewContext((await bundle()).replace("boot().catch", "globalThis.ready=boot().then(()=>{globalThis.app={S,openPage,draw,inboxItems,sales:()=>sales}});globalThis.ready.catch"), env);
  await env.ready;
  return { app: env.app, page: () => text(root.innerHTML), html: () => root.innerHTML };
}

test("拜访记录的下一步回到业务员的今天要办和待办事项", async () => {
  const state = await snapshot("ou_a");
  assert.deepEqual(state.sales.map((r) => [r.client, r.next, r.due]), [
    ["虚构经销甲", "回访库存并确认补货量", "2026-12-05"], ["虚构食品厂乙", "陪同确认减量原因", "2026-12-18"], ["虚构经销丙", "", "2026-12-15"],
  ], "数据早已下发：每个客户取最新一条拜访记录");
  const { app, page, html } = await workbench(state);

  // 首页（经销商）：逾期的回访出现在今天要办。
  assert.match(page(), /今天要办 1 /);
  assert.match(page(), /逾期 10 天 回访库存并确认补货量 虚构经销甲/);
  assert.doesNotMatch(page(), /暂无待办数据|旧的下一步|同事客户的下一步/);
  // 终端首页：未到期的不算今天要办。
  app.openPage("home", 2);
  assert.match(page(), /今天要办 0 /);

  // 待办页：两条都在待我处理；没有下一步的客户不生成待办。
  app.openPage("inbox", 1);
  assert.match(page(), /待我处理 2 /);
  assert.match(page(), /客户跟进 虚构经销甲 员工S001 逾期 10 天 回访库存并确认补货量/);
  assert.match(page(), /客户跟进 虚构食品厂乙 员工M001 2026-12-18 陪同确认减量原因/);
  assert.doesNotMatch(page(), /虚构经销丙/);
  assert.deepEqual(Array.from(app.inboxItems(), (x) => x.r.client), ["虚构经销甲", "虚构食品厂乙"]);

  // 打开一条：能看到下一步，并能直接去飞书登记新的拜访（不带虚构的任务编号）。
  app.S.ticket = app.inboxItems()[0].id;
  app.draw();
  assert.match(page(), /回访库存并确认补货量/);
  assert.match(html(), /href="\/crm\/flow\?name=%E6%8B%9C%E8%AE%BF%E8%AE%B0%E5%BD%95&amp;customer=0"/);
  for (const pg of ["home", "plans", "inbox"]) for (const track of [1, 2]) {
    app.openPage(pg, track);
    assert.doesNotMatch(html(), /undefined|NaN/, pg + track);
  }
  // 客户页的「下一步」指向同一条待办。
  app.openPage("plans", 1, 0);
  assert.match(page(), /下一步 查看待办 回访库存并确认补货量/);
});

test("同一客户已有项目待办时不重复；已完成或缺日期的不生成", async () => {
  const state = await snapshot("ou_a");
  // 源表提供了项目待办（caseTasks）的情形：以项目待办为准。
  state.portfolio.push({ id: 500, type: 0, client: "虚构经销甲", ch: 1, p: 0, area: 0, product: 0, baseId: 0, stage: 0, due: "2026-12-14", owner: "员工S001", done: false, history: [],
    tasks: [{ id: 500, due: "2026-12-14", bucket: 0, title: "补货确认", assignee: "员工S001", flow: "拜访记录", next: "确认补货单" }] });
  state.sales[1].done = true;
  const { app } = await workbench(state);
  assert.deepEqual(Array.from(app.inboxItems(), (x) => [x.r.client, x.title]), [["虚构经销甲", "补货确认"]]);
});

test("最新一条拜访没填下次跟进日期：视为没有待办，不算坏数据，也不回退到旧记录", async () => {
  const visits = TABLES[m.customerTasks.tableId];
  visits.push({ record_id: "recV9", fields: { 关联客户名称: link("recC001"), 下一步动作: "已回访，暂无下一步", 拜访人: who("ou_a"), 提交时间: Date.parse("2026-12-12") } });
  try {
    const feishu = { async *bitableRecords(app, table) { yield* TABLES[table] ?? []; } };
    const loaded = await createBitableSource({ feishu, mapping, asOf: "2026-12-15" }).load();
    assert.equal(loaded.skipped.customerTasks["最新一条未填下次跟进日期（视为没有待办）"], 1);
    assert.ok(!loaded.tables.customerTasks.some((t) => t.customerCode === "C001"));
    assert.deepEqual(loaded.errors.filter((e) => e.table === "customerTasks"), []);
    const { app } = await workbench(await snapshot("ou_a"));
    assert.deepEqual(Array.from(app.inboxItems(), (x) => x.r.client), ["虚构食品厂乙"]);
  } finally {
    visits.pop();
  }
});

test("同事看不到别人的拜访下一步", async () => {
  const { app, page } = await workbench(await snapshot("ou_b"));
  assert.deepEqual(Array.from(app.inboxItems(), (x) => x.next), ["同事客户的下一步"]);
  assert.doesNotMatch(page(), /回访库存|陪同确认/);
});
