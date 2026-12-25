// 用词跟着数据来源走：示例映射读的是销售订单，界面和信号就不能说「出库」。
// 全部为虚构数据。
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createDataService, assemble } from "../server/data/service.mjs";
import { createBitableSource, validateMapping } from "../server/data/sources/bitable.mjs";
import { computeSignals } from "../server/data/signals.mjs";
import { assemble as bundle } from "../scripts/build.mjs";

const mapping = validateMapping(JSON.parse(await readFile(new URL("../config/bitable-mapping.example.json", import.meta.url), "utf8")));
const m = mapping.tables;
const who = (id) => [{ id }];
const DAY = 86400000, END = Date.parse("2026-12-15");

// 两个经销商各有两年订单：甲每 30 天一单但已 55 天没下单；乙近两个月订单额连续下降。
// 乙的最近一单落在数据日当天：信号按数据日期（最近一笔订单）计时，这样数据日期就是 2026-12-15。
function tables() {
  const orders = [], lines = [];
  let n = 0;
  const add = (customer, t, amount, product = "P1") => {
    const id = "SO" + String(++n).padStart(4, "0");
    orders.push({ record_id: "recO" + id, fields: { 订单内码: id, 订单日期: new Date(t).toISOString().slice(0, 10), 金蝶客户编码: customer, 订单状态: "已审核" } });
    lines.push({ record_id: "recL" + id, fields: { 订单内码: id, 产品编码: product, 销售金额: amount } });
  };
  for (let t = END - 55 * DAY; t > END - 720 * DAY; t -= 30 * DAY) add("C001", t, 60000);
  for (let t = END; t > END - 720 * DAY; t -= 30 * DAY) add("C002", t, END - t < 20 * DAY ? 20000 : END - t < 50 * DAY ? 60000 : 120000);
  return {
    [m.staff.tableId]: [["S001", "ou_a", "业务员"], ["E001", "ou_e", "研发助理"]].map(([code, id, title]) => ({ record_id: "recS" + code, fields: { 编码: code, 员工名称: "员工" + code, 人员: who(id), "人员.职务": title } })),
    [m.staff.join.tableId]: [{ record_id: "recR1", fields: { "人员 2": who("ou_a"), 所属区域: "南区", 在职状态: "在职", Q1目标: 300000, Q2目标: 300000, Q3目标: 300000, Q4目标: 300000 } }],
    [m.customers.tableId]: [["C001", "虚构经销甲"], ["C002", "虚构经销乙"]].map(([code, name]) => ({ record_id: "rec" + code, fields: { 金蝶客户编码: code, 客户名称: name, 客户类别: "咸味-经销商", 业务员姓名: who("ou_a") } })),
    [m.products.tableId]: [{ record_id: "recP1", fields: { 产品编码: "P1", 产品名称: "虚构产品" } }],
    [m.orders.tableId]: orders,
    [m.orderLines.tableId]: lines,
  };
}
const source = () => {
  const t = tables();
  return createBitableSource({ feishu: { async *bitableRecords(app, table) { yield* t[table] ?? []; } }, mapping, asOf: "2026-12-15" });
};
const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("订单口径：信号的依据和来源说订单，不说出库", async () => {
  const data = await createDataService({ source: source(), env: { FEISHU_TENANT_KEYS: "t" }, computeSignals });
  const state = await data.snapshot(await data.principal({ openId: "ou_a", tenantKey: "t" }));
  assert.equal(state.meta.amountBasis, "orders");
  assert.ok(state.signals.length >= 2, "两个客户都应有信号");
  const all = state.signals.map((s) => [s.reason, s.source, s.action].join(" | ")).join("\n");
  assert.doesNotMatch(all, /出库/, all);
  assert.match(all, /惯常 30 天补货，已 55 天未下单/);
  assert.match(all, /近 2 个月订单环比/);
  // 来源写明读的是哪类单据，以及映射排除了哪些状态（待审核的急单看不到）。
  for (const s of state.signals) assert.equal(s.source, "销售订单（不含已取消、待审核） · 数据截至 2026-12-15");

  // 真实前端：首页卡片、指标口径、角色指引都不出现「出库」。
  const root = { dataset: { view: "staff" }, innerHTML: "", addEventListener() {}, querySelector: () => null, getBoundingClientRect: () => ({ top: 0 }), setAttribute() {}, removeAttribute() {} };
  const env = { document: { getElementById: () => root }, URL, location: { hash: "", origin: "http://localhost", replace() {} }, history: { replaceState() {} }, fetch: async () => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(state)) }) };
  runInNewContext((await bundle()).replace("boot().catch", "globalThis.ready=boot().then(()=>{globalThis.app={S,openPage,draw,roleGuides,guideStep}});globalThis.ready.catch"), env);
  await env.ready;
  const { app } = env;
  assert.match(text(root.innerHTML), /订单下滑 · 查看依据|补货到期 · 查看依据/);
  const seen = [];
  for (const track of [1, 2]) for (const page of ["home", "plans", "inbox", "analysis"]) {
    app.openPage(page, track);
    seen.push(text(root.innerHTML));
  }
  assert.doesNotMatch(seen.join("\n"), /出库/);
  // 角色指引的固定文案原本按出库写，订单口径下换成订单。
  const raw = JSON.stringify(app.roleGuides), shown = JSON.stringify(Array.from(app.roleGuides, (steps) => Array.from(steps, app.guideStep)));
  assert.match(raw, /金蝶出库/);
  assert.doesNotMatch(shown, /出库/);
  assert.match(shown, /看销售订单节奏/);
});

test("出库口径和未声明口径的数据源：措辞保持出库", async () => {
  const loaded = await source().load();
  // 同一批数据，若来源是金蝶出库（净额），沿用出库措辞。
  const shipped = assemble({ ...loaded, tenantKeys: ["t"], stats: { ...loaded.stats, kingdee: { shipments: {} } } });
  assert.equal(shipped.vm.meta.amountBasis, "net-shipments");
  const out = computeSignals({ dataset: shipped.dataset, viewmodel: shipped.vm, asOf: "2026-12-15", policy: shipped.dataset.policy });
  assert.match(out.map((s) => s.reason).join("\n"), /已 55 天未出库/);
  assert.ok(out.every((s) => s.source === "金蝶出库 · 数据截至 2026-12-15"));
  // 没有声明口径（演示、聚合出库表）：不变。
  const plain = assemble({ ...loaded, tenantKeys: ["t"], stats: {} });
  assert.equal(plain.vm.meta.amountBasis, undefined);
  assert.match(computeSignals({ dataset: plain.dataset, viewmodel: plain.vm, asOf: "2026-12-15", policy: plain.dataset.policy }).map((s) => s.reason).join("\n"), /未出库/);
});
