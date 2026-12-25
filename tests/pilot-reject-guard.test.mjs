// 试点规模下的拒绝护栏：离职人员的客户和未开户的新客不算坏数据，
// 但真正的坏数据（以及大面积缺失）仍然拒绝加载。全部为虚构数据。
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createBitableSource, validateMapping } from "../server/data/sources/bitable.mjs";
import { createDataService } from "../server/data/service.mjs";
import { computeSignals } from "../server/data/signals.mjs";

const mapping = validateMapping(JSON.parse(await readFile(new URL("../config/bitable-mapping.example.json", import.meta.url), "utf8")));
const m = mapping.tables;
const who = (id) => [{ id }];
const link = (id) => ({ link_record_ids: [id] });
const PEOPLE = [["S001", "ou_a", "业务员"], ["S002", "ou_b", "业务员"], ["S003", "ou_c", "业务员"], ["M001", "ou_m", "大区经理"], ["D001", "ou_d", "营销总监"]];

function base({ customers = 8, prospects = 0, drop = [], blankOwners = 0 } = {}) {
  const reps = ["ou_a", "ou_b", "ou_c", "ou_m"];
  return {
    [m.staff.tableId]: PEOPLE.filter(([code]) => !drop.includes(code)).map(([code, id, title]) => ({ record_id: "recS" + code, fields: { 编码: code, 员工名称: "员工" + code, 人员: who(id), "人员.职务": title } })),
    [m.staff.join.tableId]: [...reps, "ou_d"].map((id) => ({ record_id: "recR" + id, fields: { "人员 2": who(id), ...(id !== "ou_d" && { 所属区域: "南区" }), 在职状态: "在职", Q1目标: 3000, Q2目标: 3000, Q3目标: 3000, Q4目标: 3000 } })),
    [m.customers.tableId]: [
      ...Array.from({ length: customers }, (_, i) => ({ record_id: "recC" + i, fields: { 金蝶客户编码: "C" + String(i).padStart(3, "0"), 客户名称: "虚构客户" + i, 客户类别: i % 2 ? "咸味-工业" : "咸味-经销商", ...(i < blankOwners ? {} : { 业务员姓名: who(reps[i % 4]) }) } })),
      ...Array.from({ length: prospects }, (_, i) => ({ record_id: "recN" + i, fields: { 客户名称: "虚构新客" + i, 客户类别: "咸味-经销商", 业务员姓名: who("ou_a"), CRM编号: "ref" + i } })),
    ],
    [m.products.tableId]: [{ record_id: "recP1", fields: { 产品编码: "P1", 产品名称: "虚构产品" } }],
    [m.orders.tableId]: [{ record_id: "recO1", fields: { 订单内码: "SO1", 订单日期: "2026-12-01", 金蝶客户编码: "C000", 订单状态: "已审核" } }],
    [m.orderLines.tableId]: [{ record_id: "recL1", fields: { 订单内码: "SO1", 产品编码: "P1", 销售金额: 12000 } }],
    // 每个客户一条商机、一条拜访，负责人都是客户的业务员；新客各有一条商机。
    [m.engagements.tableId]: [
      ...Array.from({ length: customers }, (_, i) => ({ record_id: "recE" + i, fields: { 关联客户: link("recC" + i), 阶段: "报价", 阶段变更日期: "2026-12-01", 销售负责人: who(reps[i % 4]) } })),
      ...Array.from({ length: prospects }, (_, i) => ({ record_id: "recEN" + i, fields: { 关联客户: link("recN" + i), 阶段: "需求确认", 销售负责人: who("ou_a") } })),
    ],
    [m.samples.tableId]: Array.from({ length: customers }, (_, i) => ({ record_id: "recY" + i, fields: { 样品编号: "Y" + i, 关联客户: link("recC" + i), 关联产品: link("recP1"), 申请日期: "2026-11-20", 样品状态: "已寄出", 客户反馈: "未反馈" } })),
    [m.customerTasks.tableId]: Array.from({ length: customers }, (_, i) => ({ record_id: "recV" + i, fields: { 关联客户名称: link("recC" + i), 下一步动作: "回访", 下次跟进日期: "2026-12-20", 拜访人: who(reps[i % 4]), 提交时间: Date.UTC(2026, 11, 1) } })),
  };
}

async function service(tables, env = {}) {
  const logs = [];
  const feishu = { async *bitableRecords(app, table) { yield* tables[table] ?? []; } };
  const svc = await createDataService({
    source: createBitableSource({ feishu, mapping, asOf: "2026-12-15" }), computeSignals,
    env: { FEISHU_TENANT_KEYS: "t", CRM_FULL_SCOPE_STAFF_CODES: "D001", ...env }, log: (event, detail) => logs.push({ event, ...detail }),
  });
  const login = (openId) => svc.principal({ openId, tenantKey: "t" });
  return { svc, logs, login, health: await svc.health() };
}

test("离职人员的员工行被删除：服务不中断，客户按未分配保留；客户表没有区域时只有全范围岗位可见", async () => {
  const { svc, login, health } = await service(base({ drop: ["S001"] }));
  assert.equal(health.ok, true, "4 个业务里走 1 个不应让所有人 503");
  assert.equal(health.rows.sales, 8, "离职人员的客户连同订单、商机、样品都保留");
  assert.equal(health.rows.portfolio, 8);
  assert.equal(health.rows.samples, 8);
  assert.deepEqual(health.validation.pending, { customers: 2 });
  assert.equal(await login("ou_a"), null, "离职人员不能登录");

  const lead = await svc.snapshot(await login("ou_d"));
  const orphans = lead.sales.filter((r) => lead.meta.staff[r.p] === "未分配");
  assert.deepEqual(orphans.map((r) => r.client), ["虚构客户0", "虚构客户4"]);
  for (const r of orphans) {
    assert.equal(lead.meta.regions[r.area], "未分配", "区域随负责人而来，负责人缺失即无区域");
    assert.equal(r.owner, "未分配");
  }
  assert.ok(lead.portfolio.filter((r) => r.owner === "未分配").length === 2);
  assert.equal(lead.meta.dataQuality.unassigned, 2, "管理岗被告知有多少客户待分配");
  assert.equal((await svc.snapshot(await login("ou_m"))).meta.dataQuality.unassigned, undefined, "经理看不到这两个客户，也不下发数字");
  assert.equal((await svc.snapshot(await login("ou_b"))).meta.dataQuality.unassigned, undefined, "一线不下发");
  assert.doesNotMatch(JSON.stringify(lead), /undefined|null,"area"/);

  // 访问范围不扩大：同事和大区经理都看不到未分配客户。
  for (const id of ["ou_b", "ou_c", "ou_m"]) {
    const snap = await svc.snapshot(await login(id));
    assert.ok(!snap.sales.some((r) => /虚构客户[04]$/.test(r.client)), id + " 不应看到未分配客户");
    assert.ok(!snap.portfolio.some((r) => /虚构客户[04]$/.test(r.client)));
    assert.ok(!(snap.signals ?? []).some((s) => orphans.some((o) => o.id === s.salesId)));
  }
  const rep = await svc.snapshot(await login("ou_b"));
  assert.deepEqual(rep.sales.map((r) => r.client), ["虚构客户1", "虚构客户5"], "其他业务员的客户不变");
  assert.equal((await svc.customer(await login("ou_m"), orphans[0].id)), null, "经理不能为未分配客户打开表单");
});

test("客户表里未开户的新客（无金蝶客户编码）单独跳过，不计为坏数据", async () => {
  for (const [customers, prospects] of [[10, 3], [60, 16]]) {
    const { svc, login, health } = await service(base({ customers, prospects }));
    assert.equal(health.ok, true, `${customers} 个客户 + ${prospects} 个新客`);
    assert.equal(health.rows.sales, customers, "新客不进入客户列表");
    assert.equal(health.rows.portfolio, customers, "挂在新客上的商机一并跳过");
    assert.equal(health.validation.excluded.customers, 0);
    assert.equal(health.validation.excluded.engagements, 0);
    assert.deepEqual(health.validation.pending, { customers: prospects });
    const lead = await svc.snapshot(await login("ou_d"));
    assert.ok(!lead.sales.some((r) => r.client.startsWith("虚构新客")));
  }
});

test("护栏仍然有效：坏数据超过 20%、或待处理客户超过一半，都拒绝加载", async () => {
  // 类别未映射是真正的坏数据：8 个里坏 2 个（25%）。
  const bad = base();
  for (const i of [0, 1]) bad[m.customers.tableId][i].fields.客户类别 = "未知类别";
  const a = await service(bad);
  assert.equal(a.health.ok, false);
  assert.match(a.logs.find((l) => l.event === "data.refresh_failed").reason, /customers 被排除的行过多/);

  // 员工表只读到一半（同步半失败）：大多数客户失去负责人。
  const b = await service(base({ drop: ["S001", "S002", "S003"] }));
  assert.equal(b.health.ok, false);
  assert.match(b.logs.find((l) => l.event === "data.refresh_failed").reason, /customers 待处理的行过多/);

  // 编码列整列读空：全部像“新客”，同样拒绝。
  const c = await service(base({ customers: 2, prospects: 6 }));
  assert.equal(c.health.ok, false);

  // 阈值可配置，写错即启动失败。
  const d = await service(base({ drop: ["S001"] }), { CRM_DATA_MAX_PENDING_RATIO: "0.1" });
  assert.equal(d.health.ok, false);
  await assert.rejects(service(base(), { CRM_DATA_MAX_PENDING_RATIO: "0,5" }), /MAX_PENDING_RATIO/);
});

test("商机表里 30% 的行填写不完整：只丢这些行，不影响任何人登录", async () => {
  const t = base({ customers: 20 });
  const opp = t[m.engagements.tableId];
  for (const i of [0, 1, 2, 3]) opp[i].fields.阶段 = "底座里新加的选项"; // 未映射的阶段
  for (const i of [4, 5]) delete opp[i].fields.关联客户; // 没有关联客户
  const { svc, login, health, logs } = await service(t);
  assert.equal(health.ok, true, "20 条商机坏 6 条（30%）不应让全公司无法登录");
  assert.equal(health.rows.sales, 20);
  assert.equal(health.rows.portfolio, 14);
  assert.equal(health.validation.excluded.engagements, 6);
  assert.ok(logs.some((l) => l.event === "data.validation" && l.excluded.engagements === 6));
  // 项目负责人被告知丢了几条；其他岗位只有一句不带数字的提示。
  const lead = await svc.snapshot(await login("ou_d"));
  assert.deepEqual(lead.meta.dataQuality.dropped, { engagements: 6 });
  for (const id of ["ou_m", "ou_a"]) {
    const q = (await svc.snapshot(await login(id))).meta.dataQuality;
    assert.equal(q.dropped, undefined);
    assert.equal(q.partial, true);
  }
  // 样品表整张读坏也一样：只是没有样品。
  for (const s of t[m.samples.tableId]) delete s.fields.样品编号;
  const again = await service(t);
  assert.equal(again.health.ok, true);
  assert.equal(again.health.rows.samples, 0);
  assert.equal(again.health.validation.excluded.samples, 20);
});

test("负责人一格为空的客户同样按未分配保留", async () => {
  const { svc, login, health } = await service(base({ blankOwners: 1 }));
  assert.equal(health.ok, true);
  assert.equal(health.rows.sales, 8);
  const lead = await svc.snapshot(await login("ou_d"));
  assert.equal(lead.meta.staff[lead.sales[0].p], "未分配");
  assert.ok(!(await svc.snapshot(await login("ou_a"))).sales.some((r) => r.client === "虚构客户0"));
});

// ---- 安全评审后的补充：提示的范围、未分配客户的可见范围、静默丢行 ----
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fixtureTables } from "../server/data/sources/fixture.mjs";
import { createApp } from "../server/http.mjs";
import { loadConfig } from "../server/config.mjs";
import { createSessionStore } from "../server/sessions.mjs";
import { createServer } from "node:http";

const demo = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const demoTables = fixtureTables({
  fixtures: await demo("../demo/fixtures.json"),
  masterdata: await demo("../demo/masterdata.json"),
  directory: await demo("../demo/staff-directory.json"),
});
/** 演示数据（两个区域、四种岗位）经 change 改动后的服务。 */
async function demoService(change) {
  const raw = structuredClone(demoTables);
  change(raw.tables);
  const svc = await createDataService({ source: { name: "test", load: async () => structuredClone(raw) }, computeSignals, env: {}, log() {} });
  const snap = async (code) => svc.snapshot(await svc.principal({ openId: "ou_demo_" + code, tenantKey: "demo-tenant" }));
  return { svc, snap };
}

test("员工服务入口不把数据层的错误原文写进标准输出（接线只在 fix-observability）", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "crm-guard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const broken = join(dir, "directory.json");
  await writeFile(broken, "虚构客户甲 13800000000");
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server/main.mjs", import.meta.url))], {
    env: {
      PATH: process.env.PATH, CRM_BASE_URL: "http://localhost:8787", FEISHU_APP_ID: "cli_test", FEISHU_APP_SECRET: "secret-test",
      FEISHU_TENANT_KEYS: "demo-tenant", SESSION_SECRET: "s".repeat(40), CRM_DATA_SOURCE: "fixture", CRM_ALLOW_FIXTURE: "1", PORT: "0",
      CRM_STAFF_DIRECTORY: broken,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGKILL"));
  let out = "";
  await new Promise((resolve, reject) => {
    child.on("exit", (code) => reject(Error("exited with " + code)));
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (chunk) => {
        out += chunk;
        if (out.includes('"listening"')) resolve();
      });
  });
  assert.doesNotMatch(out, /虚构客户|138000|crm-guard-/);
});

test("未分配客户数按各人可见范围计：别的区域的经理收不到全公司的数字", async () => {
  // 华南区（R01）三个客户的负责人离职；演示客户表自带区域。
  const { svc, snap } = await demoService((t) => {
    for (const c of t.customers.filter((c) => c.regionCode === "R01").slice(0, 3)) c.ownerCode = "S999";
  });
  const lead = await snap("m201");
  const orphans = lead.sales.filter((r) => lead.meta.staff[r.p] === "未分配");
  assert.equal(orphans.length, 3);
  assert.equal(lead.meta.dataQuality.unassigned, 3);
  // 客户自带区域：仍计入该区域，本区域经理看得到，数字只数他看得到的。
  const south = await snap("m101");
  assert.deepEqual(south.sales.filter((r) => south.meta.staff[r.p] === "未分配").map((r) => r.id), orphans.map((r) => r.id));
  assert.equal(south.meta.dataQuality.unassigned, 3);
  // 另一个区域的经理一个也看不到，也不该知道有几个。
  const east = await snap("m102");
  assert.ok(!east.sales.some((r) => orphans.some((o) => o.id === r.id)));
  assert.equal(east.meta.dataQuality.unassigned, undefined);
  assert.equal(await svc.customer(await svc.principal({ openId: "ou_demo_m102", tenantKey: "demo-tenant" }), orphans[0].id), null);
  for (const code of ["s001", "s006", "m301"]) {
    const s = await snap(code);
    assert.equal(s.meta.dataQuality.unassigned, undefined, code);
    assert.ok(!s.sales.some((r) => orphans.some((o) => o.id === r.id)), code);
  }
});

test("商机或试样整表读坏：照常服务，每个受影响的岗位都看到一句提示，只有项目负责人看到条数", async (t) => {
  const { svc, snap } = await demoService((t) => {
    for (const e of t.engagements) e.customerCode = "K9999";
    for (const s of t.samples) s.customerCode = "K9999";
  });
  const health = await svc.health();
  assert.equal(health.ok, true);
  assert.equal(health.rows.portfolio, 0);
  assert.equal(health.partial, true, "运维从健康检查能看出数据不完整");
  // 无需登录的 /healthz 只给一个布尔值，不给条数和表名。
  const config = loadConfig({ CRM_BASE_URL: "https://crm.example.com", FEISHU_APP_ID: "cli_test", FEISHU_APP_SECRET: "secret-test", FEISHU_TENANT_KEYS: "demo-tenant", SESSION_SECRET: "s".repeat(40) });
  const app = createApp({ config, feishu: {}, sessions: createSessionStore({ ttlMs: config.sessionTtlMs }), data: svc, assets: new Map([["index.html", '<html><body><div id="mws" data-view="static"></div></body></html>']]), log() {} });
  const server = createServer(app).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((r) => server.once("listening", r));
  const res = await fetch("http://127.0.0.1:" + server.address().port + "/healthz");
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(body).sort(), ["asOf", "loadedAt", "ok", "partial", "source"]);
  assert.equal(body.partial, true);

  const lead = await snap("m201");
  assert.deepEqual(lead.meta.dataQuality.dropped, { engagements: demoTables.tables.engagements.length, samples: demoTables.tables.samples.length });
  assert.equal(lead.meta.dataQuality.partial, true);
  for (const code of ["s001", "m101", "m102", "m301"]) {
    const s = await snap(code);
    assert.equal(s.portfolio.length, 0, code);
    assert.equal(s.meta.dataQuality.partial, true, code + " 应被告知有数据未能读取");
    assert.equal(s.meta.dataQuality.dropped, undefined, code + " 不下发全公司的条数");
    assert.doesNotMatch(JSON.stringify(s.meta.dataQuality), /\d/, code);
  }
});

test("只坏了试样表：看不到试样的岗位不提示，研发提示", async () => {
  const { snap } = await demoService((t) => {
    for (const s of t.samples) s.customerCode = "K9999";
  });
  assert.equal((await snap("m301")).meta.dataQuality.partial, true);
  assert.equal((await snap("m201")).meta.dataQuality.partial, true);
  for (const code of ["s001", "m101"]) assert.equal((await snap(code)).meta.dataQuality.partial, undefined, code);
  // 数据完整时谁也不提示。
  const clean = await demoService(() => {});
  for (const code of ["s001", "m101", "m201", "m301"]) assert.equal((await clean.snap(code)).meta.dataQuality.partial, undefined, code);
  assert.equal((await clean.svc.health()).partial, undefined);
});
