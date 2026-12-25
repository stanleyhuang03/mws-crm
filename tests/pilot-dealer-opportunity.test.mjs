// 已有订单的经销商上的商机不是「新商开发」：阶段走项目阶梯，不进新商开发页。
// 从未下过单的经销商仍是新商。示例映射 + 真实前端；全部为虚构数据。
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
const TABLES = {
  [m.staff.tableId]: [["S001", "ou_a", "业务员"], ["E001", "ou_e", "研发助理"]].map(([code, id, title]) => ({ record_id: "recS" + code, fields: { 编码: code, 员工名称: "员工" + code, 人员: who(id), "人员.职务": title } })),
  [m.staff.join.tableId]: [{ record_id: "recR1", fields: { "人员 2": who("ou_a"), 所属区域: "南区", 在职状态: "在职", Q1目标: 3000, Q2目标: 3000, Q3目标: 3000, Q4目标: 3000 } }],
  [m.customers.tableId]: [["C001", "虚构老经销"], ["C002", "虚构新经销"]].map(([code, name]) => ({ record_id: "rec" + code, fields: { 金蝶客户编码: code, 客户名称: name, 客户类别: "咸味-经销商", 业务员姓名: who("ou_a") } })),
  [m.products.tableId]: [{ record_id: "recP1", fields: { 产品编码: "P1", 产品名称: "虚构产品" } }],
  // 老经销有订单；新经销一单都没有。
  [m.orders.tableId]: [{ record_id: "recO1", fields: { 订单内码: "SO1", 订单日期: "2026-12-01", 金蝶客户编码: "C001", 订单状态: "已审核" } }],
  [m.orderLines.tableId]: [{ record_id: "recL1", fields: { 订单内码: "SO1", 产品编码: "P1", 销售金额: 255000 } }],
  [m.engagements.tableId]: [["C001", "报价"], ["C002", "报价"]].map(([c, stage], i) => ({ record_id: "recE" + i, fields: { 关联客户: link("rec" + c), 阶段: stage, 阶段变更日期: "2026-12-10", 下一步日期: "2026-12-20", 销售负责人: who("ou_a") } })),
};
const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("有订单的经销商：商机按项目显示；没有订单的经销商：仍是新商开发", async () => {
  const feishu = { async *bitableRecords(app, table) { yield* TABLES[table] ?? []; } };
  const data = await createDataService({ source: createBitableSource({ feishu, mapping, asOf: "2026-12-15" }), env: { FEISHU_TENANT_KEYS: "t" }, computeSignals: null });
  const state = JSON.parse(JSON.stringify(await data.snapshot(await data.principal({ openId: "ou_a", tenantKey: "t" }))));
  const byClient = Object.fromEntries(state.portfolio.map((r) => [r.client, r]));
  assert.equal(byClient.虚构老经销.type, 3, "本月有 25.5 万订单的经销商不是新商");
  assert.equal(byClient.虚构新经销.type, 1);

  const root = { dataset: { view: "staff" }, innerHTML: "", addEventListener() {}, querySelector: () => null, getBoundingClientRect: () => ({ top: 0 }), setAttribute() {}, removeAttribute() {} };
  const env = { document: { getElementById: () => root }, URL, location: { hash: "", origin: "http://localhost", replace() {} }, history: { replaceState() {} }, fetch: async () => ({ ok: true, status: 200, json: async () => structuredClone(state) }) };
  runInNewContext((await bundle()).replace("boot().catch", "globalThis.ready=boot().then(()=>{globalThis.app={S,freshPage,openPage,draw,portfolio:()=>portfolio}});globalThis.ready.catch"), env);
  await env.ready;
  const { app } = env;
  const page = () => text(root.innerHTML);

  // 首页工作列表：老经销是「项目 · 报价确认」，新经销是「新商 · 首批铺货」。
  assert.match(page(), /虚构老经销 [^·]*· 项目 报价确认/);
  assert.match(page(), /虚构新经销 [^·]*· 新商 首批铺货/);
  assert.doesNotMatch(page(), /虚构老经销 [^·]*· 新商/);

  // 新商开发页只列真正的新商。
  app.openPage("new", 1);
  assert.match(page(), /虚构新经销/);
  assert.doesNotMatch(page(), /虚构老经销/);

  // 详情页的标题和推进条件。
  const open = (client) => { Object.assign(app.S, app.freshPage(), { track: 1, channel: 1, detail: app.portfolio().find((r) => r.client === client) }); app.draw(); return page(); };
  assert.match(open("虚构老经销"), /经销商项目/);
  assert.doesNotMatch(open("虚构老经销"), /新经销商|首批铺货|铺货网点/);
  assert.match(open("虚构新经销"), /新经销商/);
});
