// 登录被拒时说清楚缺什么：项目负责人、研发总监不在销售人员表里，
// 或全局岗位没有进白名单。全部为虚构数据。
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createDataService } from "../server/data/service.mjs";
import { createBitableSource, validateMapping } from "../server/data/sources/bitable.mjs";

const mapping = validateMapping(JSON.parse(await readFile(new URL("../config/bitable-mapping.example.json", import.meta.url), "utf8")));
const m = mapping.tables;
const who = (id) => [{ id }];
const PEOPLE = [["S001", "ou_rep", "业务员"], ["S002", "ou_noregion", "业务员"], ["S003", "ou_left", "业务员"], ["D001", "ou_lead", "营销总监"], ["D002", "ou_lead2", "营销总监"],
  ["R001", "ou_rd", "研发总监"], ["G001", "ou_clerk", "跟单员"], ["E001", "ou_e", "研发助理"]];
const join = (id, extra) => ({ record_id: "recR" + id, fields: { "人员 2": who(id), 在职状态: "在职", Q1目标: 3000, Q2目标: 3000, Q3目标: 3000, Q4目标: 3000, ...extra } });
const TABLES = {
  [m.staff.tableId]: PEOPLE.map(([code, id, title]) => ({ record_id: "recS" + code, fields: { 编码: code, 员工名称: "员工" + code, 人员: who(id), "人员.职务": title } })),
  // 销售人员管理：研发总监 R001 没有记录；D002 有记录但不在白名单。
  [m.staff.join.tableId]: [join("ou_rep", { 所属区域: "南区" }), join("ou_noregion", {}), join("ou_left", { 所属区域: "南区", 在职状态: "离职" }), join("ou_lead", {}), join("ou_lead2", {})],
  [m.customers.tableId]: [{ record_id: "recC1", fields: { 金蝶客户编码: "C001", 客户名称: "虚构客户", 客户类别: "咸味-经销商", 业务员姓名: who("ou_rep") } }],
  [m.products.tableId]: [{ record_id: "recP1", fields: { 产品编码: "P1", 产品名称: "虚构产品" } }],
  [m.orders.tableId]: [],
  [m.orderLines.tableId]: [],
};

test("拒绝登录时给出具体原因；允许登录的人没有原因", async () => {
  const feishu = { async *bitableRecords(app, table) { yield* TABLES[table] ?? []; } };
  // live 数据源（名称为 bitable）才要求全局岗位白名单。
  const data = await createDataService({ source: createBitableSource({ feishu, mapping, asOf: "2026-12-15" }), env: { FEISHU_TENANT_KEYS: "t", CRM_FULL_SCOPE_STAFF_CODES: "D001" }, computeSignals: null });
  const why = async (openId) => (await data.denial({ openId, tenantKey: "t" }))?.code ?? null;
  assert.ok(await data.principal({ openId: "ou_rep", tenantKey: "t" }));
  assert.ok(await data.principal({ openId: "ou_lead", tenantKey: "t" }));
  assert.equal(await why("ou_rep"), null);
  assert.equal(await why("ou_lead"), null);
  assert.equal(await why("ou_rd"), "inactive", "研发总监不在销售人员表：视为未在职");
  assert.equal(await why("ou_lead2"), "full_scope", "全局岗位未列入白名单");
  assert.equal(await why("ou_left"), "inactive");
  assert.equal(await why("ou_noregion"), "not_listed", "缺区域的一线记录在校验时已被排除");
  assert.match((await data.denial({ openId: "ou_noregion", tenantKey: "t" })).message, /所属区域/);
  assert.equal(await why("ou_clerk"), "no_role");
  assert.equal(await why("ou_stranger"), "not_listed");

  const rd = await data.denial({ openId: "ou_rd", tenantKey: "t" });
  assert.match(rd.message, /在职/);
  const lead = await data.denial({ openId: "ou_lead2", tenantKey: "t" });
  assert.match(lead.message, /全公司|全局/);
  // 给用户看的话不含配置项名称、工号或他人信息；怎么修写在 docs/deploy.md。
  for (const d of [rd, lead]) assert.doesNotMatch(d.message, /CRM_|D00|R00|ou_/);
  const deploy = await readFile(new URL("../docs/deploy.md", import.meta.url), "utf8");
  for (const code of ["not_listed", "no_role", "inactive", "full_scope"]) assert.match(deploy, new RegExp("principal:" + code), code);
  assert.match(deploy, /CRM_FULL_SCOPE_STAFF_CODES/);
  assert.match(await readFile(new URL("../.env.example", import.meta.url), "utf8"), /CRM_FULL_SCOPE_STAFF_CODES/);
});
