import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { snapshot } from "../scripts/build.mjs";
import { derive } from "../demo/derive.mjs";
import { createCatalog } from "../demo/catalog.mjs";
import { filterDemo } from "../src/catalog/matches.js";
import { fixtureTables } from "../server/data/sources/fixture.mjs";
import { validateDataset, validateRecord, FEATURES } from "../server/data/schema.mjs";
import { project, periodsFor, SHAPES, shapesFor } from "../server/data/viewmodel.mjs";
import { resolvePrincipal, scopeSnapshot, authorizeCustomer, customerRef, taskRef } from "../server/data/scope.mjs";
import { createDataService, assemble } from "../server/data/service.mjs";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const fixtures = await json("../demo/fixtures.json");
const masterdata = await json("../demo/masterdata.json");
const directory = await json("../demo/staff-directory.json");
const data = derive(fixtures, masterdata);
const raw = () => fixtureTables({ fixtures: structuredClone(fixtures), masterdata, directory });
const build = (r = raw()) => assemble(r);
const { report, dataset: ds, vm } = build();
const id = (openId) => ({ openId, tenantKey: "demo-tenant" });
const who = (openId, d = ds) => resolvePrincipal(id(openId), d);
const service = await createDataService({ env: { CRM_DATA_SOURCE: "fixture" }, computeSignals: null });
// Documented difference: an empty `production` string in the fixtures is an
// empty cell in the normalized model and is omitted from the row.
const normalize = (rows) =>
  rows.map((r) => {
    if (r.production !== "") return r;
    const { production, ...rest } = r;
    return rest;
  });
const allOff = () => {
  const r = raw();
  r.tables.settings[0].features = {};
  return r;
};

test("fixture source validates without errors", () => {
  assert.deepEqual(report.errors, []);
  assert.equal(report.fatal, false);
  assert.equal(vm.sales.length, data.sales.length);
});

test("equivalence: roles 0, 2, 3 match the demo snapshot, derived fields and trends included", async () => {
  for (const [role, openId] of [[0, "ou_demo_s001"], [2, "ou_demo_m201"], [3, "ou_demo_m301"]]) {
    const principal = await service.principal(id(openId));
    assert.equal(principal.role, role);
    const mine = await service.snapshot(principal);
    const demo = snapshot(data, role, masterdata);
    for (const key of ["role", "person", "region", "sales", "trends"]) assert.deepStrictEqual(mine[key], demo[key], role + key);
    // 员工模式的样品行多一个所属客户的序号；一线业务只收到本人客户的样品，且不含工时。
    const all = snapshot(data, 2, masterdata).samples;
    const expected = role === 0 ? all.filter((r) => r.p === mine.person).map(({ hours, ...r }) => r) : demo.samples;
    assert.deepStrictEqual(mine.samples.map(({ baseId, ...r }) => r), expected, role + "samples");
    assert.ok(mine.samples.every((r) => mine.role === 3 || mine.sales.some((c) => c.id === r.baseId && c.client === r.client)));
    assert.deepStrictEqual(mine.portfolio, normalize(demo.portfolio), role + "portfolio");
    assert.equal(mine.preview, false);
  }
});

test("equivalence: role 1 is limited to the manager's own region", async () => {
  for (const [openId, region] of [["ou_demo_m101", 0], ["ou_demo_m102", 1]]) {
    const snap = await service.snapshot(await service.principal(id(openId)));
    const demo = snapshot(data, 1, masterdata);
    assert.equal(snap.region, region);
    assert.deepStrictEqual(snap.sales, demo.sales.filter((r) => r.area === region));
    assert.deepStrictEqual(snap.portfolio, normalize(demo.portfolio.filter((r) => r.area === region)));
    const ids = new Set(snap.sales.map((r) => r.id));
    assert.deepStrictEqual(snap.trends, demo.trends.filter((t) => t.salesIds.every((i) => ids.has(i))));
    assert.ok(snap.trends.length > 0 && snap.trends.length < demo.trends.length);
    assert.ok(snap.sales.length > 0 && snap.sales.length < demo.sales.length);
    assert.ok(snap.samples.length > 0 && snap.samples.every((r) => r.area === region && !("hours" in r)));
    assert.equal(snap.samples.length, snapshot(data, 2, masterdata).samples.filter((r) => r.area === region).length);
  }
});

test("equivalence: meta equals the demo snapshot meta, plus load state", async () => {
  const { demo, ...expected } = masterdata;
  assert.deepStrictEqual(vm.meta, expected);
  const snap = await service.snapshot(await service.principal(id("ou_demo_m201")));
  const { loadedAt, stale, ...meta } = snap.meta;
  assert.deepStrictEqual(meta, snapshot(data, 2, masterdata).meta);
  assert.equal(stale, false);
  assert.ok(!Number.isNaN(Date.parse(loadedAt)));
  assert.deepEqual(periodsFor("2026-12-15"), masterdata.periods);
  assert.deepEqual(periodsFor("2024-02-29")[0], { label: "2024 年 2 月", elapsed: 29, days: 29 });
  assert.deepEqual(periodsFor("2026-01-01")[1], { label: "2026 年第一季度", elapsed: 1, days: 90 });
});

test("equivalence: matches equal filterDemo for every customer and filter", async () => {
  const catalog = createCatalog(fixtures);
  const principal = await service.principal(id("ou_demo_m201"));
  const combos = [["", ""], ["supplied", ""], ["lead", ""], ["", "0"], ["", "4"], ["need", "1"], ["", "6"]];
  for (const [customer, record] of catalog)
    for (const [status, product] of combos)
      for (const page of [0, 1]) {
        const { demo, ...expected } = filterDemo(record, status, product, page);
        assert.equal(demo, true);
        const got = await service.matches(principal, { customer: String(customer), status, product, page: String(page) });
        assert.deepStrictEqual(got, expected, `${customer}/${status}/${product}/${page}`);
      }
});

test("gates: staff default is all off and each gate strips exactly its fields", () => {
  const off = build(allOff()).vm;
  assert.deepEqual(off.meta.features, Object.fromEntries(FEATURES.map((k) => [k, false])));
  const diff = (a, b, path = "") => {
    // Paths present in a (all on) but missing in b (gated).
    if (a === null || typeof a !== "object") return [];
    return Object.keys(a).flatMap((k) =>
      !(k in b) ? [path + "." + k] : diff(a[k], b[k], path + "." + (Array.isArray(a) ? "[]" : k)),
    );
  };
  const removed = (features) => {
    const r = raw();
    r.tables.settings[0].features = features;
    const v = build(r).vm;
    const gone = new Set([
      ...diff(vm.sales, v.sales, "sales"),
      ...diff(vm.portfolio, v.portfolio, "portfolio"),
      ...diff([...vm.catalogByCustomer.values()], [...v.catalogByCustomer.values()], "matrix"),
    ]);
    return [...gone].map((p) => p.replace(/\.\d+/g, "").replace(/\.\[\]/g, "[]")).filter((p, i, a) => a.indexOf(p) === i).sort();
  };
  const on = Object.fromEntries(FEATURES.map((k) => [k, true]));
  const without = (gate) => removed({ ...on, [gate]: false });
  assert.deepEqual(without("downstreamNames"), [
    "matrix[].rows[].subject", "sales[].dealerPlan.visitFactory", "sales[].downstream[].factory",
  ]);
  assert.deepEqual(without("keyContacts"), ["sales[].terminalPlan.contacts"]);
  assert.deepEqual(without("walletShare"), ["sales[].terminalPlan.categoryPurchasesWan"]);
  assert.deepEqual(without("customerStrategy"), [
    "portfolio[].tasks",
    "sales[].terminalPlan.direction", "sales[].terminalPlan.focus", "sales[].terminalPlan.hypothesis",
    "sales[].terminalPlan.milestones", "sales[].terminalPlan.proposal", "sales[].terminalPlan.risk",
  ]);
  assert.deepEqual(without("betRanking"), [
    "portfolio[].dealerBet.days", "portfolio[].dealerBet.gain", "portfolio[].incrementWan", "portfolio[].supportDays",
  ]);
  // A gated subject also leaves the matrix row id, which used to embed it.
  const rec = [...off.catalogByCustomer.values()].find((r) => r.rows.length);
  assert.ok(rec.rows.every((r, i) => r.id === String(i) && !("subject" in r)));
  assert.doesNotMatch(JSON.stringify([...off.catalogByCustomer.values()]), /禾谷中央厨房/);
});

test("gates: staff snapshot and matrix responses carry no gated data", async () => {
  const r = allOff();
  const svc = await createDataService({ source: { name: "fixture-off", load: async () => structuredClone(r) }, env: {}, computeSignals: null });
  const lead = await svc.principal(id("ou_demo_m201"));
  const snap = await svc.snapshot(lead);
  const text = JSON.stringify(snap);
  for (const field of ["factory", "visitFactory", "contacts", "categoryPurchasesWan", "direction", "hypothesis", "milestones", "incrementWan", "supportDays"])
    assert.doesNotMatch(text, new RegExp(`"${field}"`), field);
  assert.ok(snap.portfolio.filter((x) => x.dealerBet).every((x) => !("gain" in x.dealerBet) && !("days" in x.dealerBet)));
  const dealer = snap.sales.find((x) => x.ch === 1);
  const m = await svc.matches(lead, { customer: String(dealer.id) });
  assert.ok(m.rows.length && m.rows.every((row) => !("subject" in row)));
  assert.equal(snap.meta.features.downstreamNames, false);
});

test("flows: staff meta never carries URLs", () => {
  const r = raw();
  r.flowHosts = ["applink.feishu.cn"];
  r.tables.flows = [{ name: "寄样申请", url: "https://applink.feishu.cn/client/x", kind: "审批" }];
  const { vm: v } = build(r);
  assert.deepEqual(v.meta.flows, { 寄样申请: { kind: "approval", via: "server" } });
  assert.deepEqual(v.meta.flowHosts, []);
  assert.doesNotMatch(JSON.stringify(v.meta), /applink/);
});

test("scope: role 0 sees only own rows, own target and the samples of own customers", async () => {
  const principal = await service.principal(id("ou_demo_s002"));
  assert.deepEqual({ role: principal.role, person: principal.person, staffCode: principal.staffCode }, { role: 0, person: 1, staffCode: "S002" });
  const snap = await service.snapshot(principal);
  assert.ok(snap.sales.length && snap.sales.every((r) => r.p === 1));
  assert.ok(snap.portfolio.length && snap.portfolio.every((r) => r.p === 1));
  assert.ok(snap.samples.every((r) => r.p === 1 && !("hours" in r)));
  const ids = new Set(snap.sales.map((r) => r.id));
  assert.ok(snap.trends.length && snap.trends.every((t) => t.salesIds.every((i) => ids.has(i))));
  assert.deepEqual(snap.meta.monthlyTargets.map((t, i) => (t === null ? null : i)).filter((x) => x !== null), [1]);
  const foreign = vm.sales.find((r) => r.p === 0).id;
  await assert.rejects(service.matches(principal, { customer: String(foreign) }), { status: 404 });
  const own = snap.sales[0].id;
  assert.equal((await service.matches(principal, { customer: String(own) })).customer, snap.sales[0].client);
});

test("scope: cross-region customer is 404 for a regional manager", () => {
  const south = who("ou_demo_m101");
  const east = vm.sales.find((r) => r.area === 1).id;
  assert.throws(() => authorizeCustomer(south, east, vm), { status: 404 });
  assert.ok(authorizeCustomer(who("ou_demo_m102"), east, vm));
  const snap = scopeSnapshot(south, vm);
  vm.staffRegion.forEach((r, i) => assert.equal(snap.meta.monthlyTargets[i] === null, r !== 0));
});

test("scope: unknown, inactive, wrong-tenant and engineer identities are denied", () => {
  assert.equal(who("ou_unknown"), null);
  assert.equal(who("ou_demo_m202"), null, "inactive");
  assert.equal(resolvePrincipal({ openId: "ou_demo_s001", tenantKey: "other" }, ds), null);
  assert.equal(resolvePrincipal({ openId: "ou_demo_s001" }, ds), null);
  assert.equal(resolvePrincipal({ openId: "", tenantKey: "demo-tenant" }, ds), null);
  assert.equal(resolvePrincipal(null, ds), null);
  assert.equal(resolvePrincipal(id("ou_demo_s001"), { ...ds, tenantKeys: [] }), null, "fail closed");
  const engineer = ds.staff.find((s) => s.engineer);
  assert.equal(resolvePrincipal(id(engineer.openId ?? "none"), ds), null);
});

test("scope: role 3 gets samples only and no customer matrix", async () => {
  const principal = await service.principal(id("ou_demo_m301"));
  const snap = await service.snapshot(principal);
  assert.deepEqual([snap.sales, snap.portfolio, snap.trends], [[], [], []]);
  assert.equal(snap.samples.length, data.samples.length);
  await assert.rejects(service.matches(principal, { customer: "0" }), { status: 404 });
  assert.equal(await service.customer(principal, "0"), null);
});

test("scope: malformed or missing customer ids are 404, bad filters 400", async () => {
  const principal = await service.principal(id("ou_demo_m201"));
  for (const customer of ["abc", "-1", "1e1", "0x1", "", undefined, "99999", "500", " 1"]) {
    await assert.rejects(service.matches(principal, { customer }), { status: 404 }, String(customer));
    assert.equal(await service.customer(principal, customer), null);
  }
  await assert.rejects(service.matches(principal, { customer: "0", status: "cost" }), { status: 400 });
  await assert.rejects(service.matches(principal, { customer: "0", product: "99" }), { status: 400 });
  await assert.rejects(service.matches(principal, { customer: "0", page: "-1" }), { status: 400 });
});

test("customer(): stable source code for a visible customer only", async () => {
  const rep = await service.principal(id("ou_demo_s002"));
  const own = vm.sales.find((r) => r.p === 1);
  assert.deepEqual(await service.customer(rep, String(own.id)), { code: "K" + String(own.id).padStart(4, "0"), name: own.client, channel: own.ch });
  assert.equal(await service.customer(rep, String(vm.sales.find((r) => r.p === 0).id)), null);
  assert.deepEqual(customerRef(who("ou_demo_m101"), 0, vm)?.code, "K0000");
});

test("task(): tasks are re-authorised through their case", async () => {
  const rep = await service.principal(id("ou_demo_s001"));
  const mine = vm.portfolio.find((r) => r.p === 0 && r.tasks.some((t) => typeof t.id === "string"));
  const secondary = mine.tasks.find((t) => typeof t.id === "string");
  assert.deepEqual(await service.task(rep, secondary.id), {
    id: secondary.id, caseId: mine.id, customer: vm.customerCodes[mine.baseId], salesId: mine.baseId,
  });
  const primary = vm.portfolio.find((r) => r.p === 0 && r.tasks.some((t) => t.id === r.id));
  assert.equal((await service.task(rep, String(primary.id))).caseId, primary.id);
  const foreign = vm.portfolio.find((r) => r.p === 1 && r.tasks.length);
  assert.equal(await service.task(rep, String(foreign.tasks[0].id)), null);
  assert.equal(await service.task(rep, "nope"), null);
  assert.equal(taskRef(who("ou_demo_m301"), String(primary.id), vm), null, "role 3 sees no cases");
});

test("scope: a revoked principal from an old session is refused", async () => {
  await assert.rejects(service.snapshot({ staffCode: "S999", role: 2, person: 0, region: 0, name: "x" }), { status: 403 });
  await assert.rejects(service.snapshot({ staffCode: "M202", role: 2, person: 0, region: 0, name: "x" }), { status: 403 });
});

test("allow-list: project drops everything not listed, at every level", () => {
  assert.deepEqual(project({ id: 1, cost: 2, profit: 3, client: "x" }, SHAPES.sales), { id: 1, client: "x" });
  const now = [1, 2];
  assert.notEqual(project({ now }, SHAPES.sales).now, now);
  assert.deepEqual(
    project({ id: 1, dealerPlan: { area: "a", cost: 1, growth: [{ source: "s", margin: 2 }] }, terminalPlan: "x", reason: { nested: 1 } }, SHAPES.sales),
    { id: 1, dealerPlan: { area: "a", growth: [{ source: "s" }] } },
  );
  assert.deepEqual(project({ tasks: [{ id: 1, unitCost: 2 }], dealerBet: null }, SHAPES.portfolio[0]), { tasks: [{ id: 1 }], dealerBet: null });
  assert.equal(shapesFor({}).sales.nested.terminalPlan.fields.includes("contacts"), false);
});

test("allow-list: injected cost/profit/unknown fields never reach the view-model", () => {
  const r = raw();
  const poison = { cost: 1, unitCost: 2, profit: 3, grossMargin: 4, 成本: 5, 利润: 6, secretNote: "x" };
  for (const [table, rows] of Object.entries(r.tables)) r.tables[table] = rows.map((row) => ({ ...row, ...poison }));
  const { vm: dirty } = build(r);
  const text = JSON.stringify({ ...dirty, catalogByCustomer: [...dirty.catalogByCustomer], taskIndex: null });
  // Field names only: demo prose may legitimately mention 成本.
  assert.doesNotMatch(text, /"(cost|unitCost|profit|grossMargin|成本|利润|secretNote)":/);
  const within = (value, s, path) => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach((v) => within(v, s, path));
    for (const k of Object.keys(value)) {
      assert.ok(s.fields.includes(k), path + "." + k);
      if (s.nested[k]) within(value[k], s.nested[k], path + "." + k);
    }
  };
  within(dirty.sales, SHAPES.sales, "sales");
  dirty.portfolio.forEach((row) => within(row, SHAPES.portfolio[row.type], "portfolio"));
  within(dirty.samples, SHAPES.samples, "samples");
  within(dirty.trends, SHAPES.trend, "trends");
  for (const rec of dirty.catalogByCustomer.values()) within(rec.rows, SHAPES.catalogRow, "matrix");
});

test("validation: dangling references are reported precisely and excluded", () => {
  const r = raw();
  r.tables.customers[3].ownerCode = "S999";
  r.tables.customers[4].regionCode = "R99";
  r.tables.customers[5].productCode = "M06"; // catalog-only product
  r.tables.customers[6].ownerCode = "E01"; // an application engineer cannot own accounts
  const { report: rep, vm: v } = build(r);
  const find = (key, field) => rep.errors.find((e) => e.table === "customers" && e.key === key && e.field === field);
  assert.equal(find("K0003", "ownerCode").reason, "负责人不存在");
  assert.equal(find("K0004", "regionCode").reason, "区域不存在");
  assert.equal(find("K0005", "productCode").reason, "产品未纳入经营汇总");
  assert.equal(find("K0006", "ownerCode").reason, "负责人不能是应用工程师");
  assert.equal(rep.counts.customers.excluded, 4);
  assert.equal(v.sales.length, data.sales.length - 4);
  const gone = new Set([3, 4, 5, 6].map((i) => data.sales[i].client));
  assert.ok(!v.sales.some((s) => gone.has(s.client)));
  // Dependants of excluded customers are excluded too, never re-attached.
  for (const table of ["customerMetrics", "customerTasks", "customerFamilies"])
    assert.ok(rep.errors.some((e) => e.table === table && e.key.startsWith("K0003") && e.reason === "客户不存在或已排除"), table);
  const orphans = r.tables.engagements.filter((e) => e.customerCode === "K0003").length;
  assert.ok(orphans > 0);
  assert.ok(rep.counts.engagements.excluded >= orphans);
  assert.ok(rep.errors.some((e) => e.table === "trendSeries" && e.field === "customerCodes"));
  assert.ok(rep.errors.every((e) => e.table && e.key && e.field && e.reason));
});

test("validation: child tables are checked against channel, case type and completeness", () => {
  const r = raw();
  const terminal = r.tables.customers.find((c) => c.channel !== 1).code;
  r.tables.downstream[0].customerCode = terminal;
  r.tables.dealerBets[0].engagementCode = r.tables.engagements.find((e) => e.type === 3).code;
  const primary = r.tables.caseTasks.find((t) => t.primary);
  r.tables.caseTasks.push({ ...primary, code: "TX1" });
  r.tables.customerFamilies = r.tables.customerFamilies.filter((x) => !(x.customerCode === "K0001" && x.familyCode === "F08"));
  const { report: rep, vm: v } = build(r);
  const reason = (table) => rep.errors.find((e) => e.table === table)?.reason;
  assert.equal(reason("downstream"), "仅适用于经销商");
  assert.equal(reason("dealerBets"), "须关联经销商存量跟进");
  assert.equal(reason("caseTasks"), "同一跟进只能有一个主任务");
  assert.equal(rep.errors.filter((e) => e.table === "customerFamilies").length, 7);
  const k1 = v.sales[1];
  for (const f of ["newFamily", "firstPurchase", "referringTeam", "familyPeriods"]) assert.equal(f in k1, false, f);
  assert.ok("familyPeriods" in v.sales[0]);
});

test("validation: shape errors are all reported, labels accepted, keys deduplicated", () => {
  assert.deepEqual(
    validateRecord("customers", { code: "K1", name: "", channel: 9, ownerCode: "a b", regionCode: "R01", productCode: "M01", priorYearNetWan: -1 }).errors,
    [
      { field: "name", reason: "必填" },
      { field: "channel", reason: "取值不在允许范围" },
      { field: "ownerCode", reason: "编码格式无效" },
      { field: "priorYearNetWan", reason: "不能小于 0" },
    ],
  );
  const ok = validateRecord("catalogLinks", { code: "L1", customerCode: "K1", finishedProduct: "水饺", productCode: "M01", status: "已供货" });
  assert.equal(ok.value.status, "supplied");
  assert.equal(validateRecord("customers", { code: "K1", name: "甲", channel: "经销商", ownerCode: "S1", regionCode: "R1", productCode: "M1", priorYearNetWan: 0 }).value.channel, 1);
  assert.deepEqual(validateRecord("samples", { code: "Y", customerCode: "K", engineerCode: "E", productCode: "M", date: "2026-02-30", group: 5, days: 1.5, hours: 1, due: "2026-01-01" }).errors.map((e) => e.field), ["date", "group", "days"]);
  assert.deepEqual(validateRecord("engagements", { ...raw().tables.engagements[0], norm: undefined }).errors, [{ field: "norm", reason: "必填" }]);
  const t3 = raw().tables.engagements.find((e) => e.type === 3 && e.production === undefined);
  assert.equal("production" in validateRecord("engagements", t3).value, false);
  assert.deepEqual(validateRecord("dealerPlans", { customerCode: "K1", quarterlyOrders: [1, "x"] }).errors, [{ field: "quarterlyOrders[1]", reason: "应为数字" }]);
  assert.deepEqual(validateRecord("settings", { asOf: "2026-12-15", keyAccountWan: 1, features: { keyContacts: "yes" } }).errors, [{ field: "features.keyContacts", reason: "应为是/否" }]);

  const r = raw();
  r.tables.customers.push({ ...r.tables.customers[0] });
  r.tables.staff[1].openId = r.tables.staff[0].openId;
  r.tables.flows = [{ name: "寄样", url: "https://evil.example/x", kind: "form" }];
  const { report: rep, dataset } = build(r);
  assert.equal(rep.errors.filter((e) => e.key === "K0000" && e.reason === "编码重复").length, 2);
  assert.ok(rep.errors.some((e) => e.table === "staff" && e.field === "openId"));
  assert.ok(rep.errors.some((e) => e.table === "flows" && e.reason.includes("白名单")));
  assert.equal(resolvePrincipal(id("ou_demo_s001"), dataset), null, "shared login disabled");
});

test("validation: missing settings is fatal; missing features default off", () => {
  const r = raw();
  r.tables.settings = [];
  assert.equal(validateDataset(r).fatal, true);
  const s = raw();
  delete s.tables.settings[0].features;
  delete s.tables.settings[0].priorYear;
  const d = validateDataset(s).dataset;
  assert.ok(FEATURES.every((k) => d.features[k] === false));
  assert.equal(d.dataQuality.priorYear, false);
});
