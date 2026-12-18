import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { snapshot } from "../scripts/build.mjs";
import { createCatalog } from "../demo/catalog.mjs";
import { filterDemo } from "../src/catalog/matches.js";
import { fixtureTables } from "../server/data/sources/fixture.mjs";
import { validateDataset, validateRecord } from "../server/data/schema.mjs";
import {
  buildViewModel, project, periodsFor,
  SALES_FIELDS, PORTFOLIO_FIELDS, SAMPLE_FIELDS, LINK_FIELDS, CATALOG_ROW_FIELDS,
} from "../server/data/viewmodel.mjs";
import { resolvePrincipal, scopeSnapshot, authorizeCustomer } from "../server/data/scope.mjs";
import { createDataService } from "../server/data/service.mjs";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const data = await json("../demo/fixtures.json");
const masterdata = await json("../demo/masterdata.json");
const directory = await json("../demo/staff-directory.json");
const raw = () => fixtureTables({ fixtures: structuredClone(data), masterdata, directory });
const build = (r = raw()) => {
  const report = validateDataset(r);
  return { report, ds: report.dataset, vm: buildViewModel(report.dataset) };
};
const { report, ds, vm } = build();
const id = (openId) => ({ openId, tenantKey: "demo-tenant" });
const who = (openId) => resolvePrincipal(id(openId), ds);
const service = await createDataService({ env: { CRM_DATA_SOURCE: "fixture" } });
// Documented difference: an empty `production` string in the fixtures is an
// empty cell in the normalized model and is omitted from the row.
const normalize = (rows) =>
  rows.map((r) => {
    if (r.production !== "") return r;
    const { production, ...rest } = r;
    return rest;
  });

test("fixture source validates without errors", () => {
  assert.deepEqual(report.errors, []);
  assert.equal(report.fatal, false);
  assert.equal(vm.sales.length, data.sales.length);
});

test("equivalence: roles 0, 2, 3 match the demo snapshot", async () => {
  for (const [role, openId] of [[0, "ou_demo_s001"], [2, "ou_demo_m201"], [3, "ou_demo_m301"]]) {
    const principal = await service.principal(id(openId));
    assert.equal(principal.role, role);
    const mine = await service.snapshot(principal);
    const demo = snapshot(data, role);
    for (const key of ["role", "person", "region", "sales", "samples"]) assert.deepStrictEqual(mine[key], demo[key], role + key);
    assert.deepStrictEqual(mine.portfolio, normalize(demo.portfolio), role + "portfolio");
    assert.equal(mine.preview, false);
  }
});

test("equivalence: role 1 is limited to the manager's own region", async () => {
  for (const [openId, region] of [["ou_demo_m101", 0], ["ou_demo_m102", 1]]) {
    const snap = await service.snapshot(await service.principal(id(openId)));
    const demo = snapshot(data, 1);
    assert.equal(snap.region, region);
    assert.deepStrictEqual(snap.sales, demo.sales.filter((r) => r.area === region));
    assert.deepStrictEqual(snap.portfolio, normalize(demo.portfolio.filter((r) => r.area === region)));
    assert.ok(snap.sales.length > 0 && snap.sales.length < demo.sales.length);
    assert.deepEqual(snap.samples, []);
  }
});

test("equivalence: meta equals masterdata minus demo parameters, plus load state", async () => {
  const { demo, ...expected } = masterdata;
  assert.deepStrictEqual(vm.meta, expected);
  const snap = await service.snapshot(await service.principal(id("ou_demo_m201")));
  const { loadedAt, stale, ...meta } = snap.meta;
  assert.deepStrictEqual(meta, expected);
  assert.equal(stale, false);
  assert.ok(!Number.isNaN(Date.parse(loadedAt)));
  assert.deepEqual(periodsFor("2026-12-15"), masterdata.periods);
  assert.deepEqual(periodsFor("2024-02-29")[0], { label: "2024 年 2 月", elapsed: 29, days: 29 });
  assert.deepEqual(periodsFor("2026-01-01")[1], { label: "2026 年第一季度", elapsed: 1, days: 90 });
});

test("equivalence: matches equal filterDemo for every customer and filter", async () => {
  const catalog = createCatalog(data);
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

test("scope: role 0 sees only own rows, own target and no samples", async () => {
  const principal = await service.principal(id("ou_demo_s002"));
  assert.deepEqual({ role: principal.role, person: principal.person, staffCode: principal.staffCode }, { role: 0, person: 1, staffCode: "S002" });
  const snap = await service.snapshot(principal);
  assert.ok(snap.sales.length && snap.sales.every((r) => r.p === 1));
  assert.ok(snap.portfolio.length && snap.portfolio.every((r) => r.p === 1));
  assert.deepEqual(snap.samples, []);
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
  const targets = snap.meta.monthlyTargets;
  vm.staffRegion.forEach((r, i) => assert.equal(targets[i] === null, r !== 0));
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
  assert.deepEqual([snap.sales, snap.portfolio], [[], []]);
  assert.equal(snap.samples.length, data.samples.length);
  await assert.rejects(service.matches(principal, { customer: "0" }), { status: 404 });
});

test("scope: malformed or missing customer ids are 404, bad filters 400", async () => {
  const principal = await service.principal(id("ou_demo_m201"));
  for (const customer of ["abc", "-1", "1e1", "0x1", "", undefined, "99999", "500", " 1"])
    await assert.rejects(service.matches(principal, { customer }), { status: 404 }, String(customer));
  await assert.rejects(service.matches(principal, { customer: "0", status: "cost" }), { status: 400 });
  await assert.rejects(service.matches(principal, { customer: "0", product: "99" }), { status: 400 });
  await assert.rejects(service.matches(principal, { customer: "0", page: "-1" }), { status: 400 });
});

test("scope: a revoked principal from an old session is refused", async () => {
  await assert.rejects(service.snapshot({ staffCode: "S999", role: 2, person: 0, region: 0, name: "x" }), { status: 403 });
  await assert.rejects(service.snapshot({ staffCode: "M202", role: 2, person: 0, region: 0, name: "x" }), { status: 403 });
});

test("allow-list: project drops everything not listed", () => {
  assert.deepEqual(project({ id: 1, cost: 2, profit: 3, client: "x" }, SALES_FIELDS), { id: 1, client: "x" });
  const now = [1, 2];
  const out = project({ now }, SALES_FIELDS);
  assert.notEqual(out.now, now);
});

test("allow-list: injected cost/profit/unknown fields never reach the view-model", () => {
  const r = raw();
  const poison = { cost: 1, unitCost: 2, profit: 3, grossMargin: 4, 成本: 5, 利润: 6, secretNote: "x" };
  for (const table of ["customers", "customerMetrics", "customerTasks", "engagements", "samples", "catalogLinks", "products", "staff"])
    r.tables[table] = r.tables[table].map((row) => ({ ...row, ...poison }));
  const { vm: dirty } = build(r);
  const text = JSON.stringify({ ...dirty, catalogByCustomer: [...dirty.catalogByCustomer] });
  assert.doesNotMatch(text, /cost|Cost|profit|Margin|成本|利润|secretNote/);
  const within = (rows, fields) => rows.forEach((row) => Object.keys(row).forEach((k) => assert.ok(fields.includes(k), k)));
  within(dirty.sales, SALES_FIELDS);
  dirty.portfolio.forEach((row) => within([row], PORTFOLIO_FIELDS[row.type]));
  within(dirty.samples, SAMPLE_FIELDS);
  for (const rec of dirty.catalogByCustomer.values()) {
    within(rec.rows, CATALOG_ROW_FIELDS);
    rec.rows.forEach((row) => within(row.links, LINK_FIELDS));
  }
});

test("validation: dangling references are reported precisely and excluded", () => {
  const r = raw();
  r.tables.customers[3].ownerCode = "S999";
  r.tables.customers[4].regionCode = "R99";
  r.tables.customers[5].productCode = "M06"; // catalog-only product
  r.tables.customers[6].ownerCode = "M101"; // not a frontline rep
  const { report: rep, vm: v } = build(r);
  const find = (key, field) => rep.errors.find((e) => e.table === "customers" && e.key === key && e.field === field);
  assert.equal(find("K0003", "ownerCode").reason, "负责人不存在");
  assert.equal(find("K0004", "regionCode").reason, "区域不存在");
  assert.equal(find("K0005", "productCode").reason, "产品未纳入经营汇总");
  assert.equal(find("K0006", "ownerCode").reason, "负责人不是一线业务");
  assert.equal(rep.counts.customers.excluded, 4);
  assert.equal(v.sales.length, data.sales.length - 4);
  const gone = new Set([3, 4, 5, 6].map((i) => data.sales[i].client));
  assert.ok(!v.sales.some((s) => gone.has(s.client)));
  // Dependents of excluded customers are excluded too, never re-attached.
  for (const table of ["customerMetrics", "customerTasks"])
    assert.ok(rep.errors.some((e) => e.table === table && e.key === "K0003" && e.reason === "客户不存在或已排除"));
  const orphans = r.tables.engagements.filter((e) => e.customerCode === "K0003").length;
  assert.ok(orphans > 0);
  assert.ok(rep.counts.engagements.excluded >= orphans);
  assert.ok(rep.errors.every((e) => e.table && e.key && e.field && e.reason));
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

  const r = raw();
  r.tables.customers.push({ ...r.tables.customers[0] });
  r.tables.staff[1].openId = r.tables.staff[0].openId;
  r.tables.flows = [{ name: "寄样", url: "https://evil.example/x", kind: "form" }];
  const { report: rep } = build(r);
  assert.equal(rep.errors.filter((e) => e.key === "K0000" && e.reason === "编码重复").length, 2);
  assert.ok(rep.errors.some((e) => e.table === "staff" && e.field === "openId"));
  assert.ok(rep.errors.some((e) => e.table === "flows" && e.reason.includes("白名单")));
  assert.equal(resolvePrincipal(id("ou_demo_s001"), rep.dataset), null, "shared login disabled");
});

test("validation: missing settings is fatal; flows map into meta", () => {
  const r = raw();
  r.tables.settings = [];
  assert.equal(validateDataset(r).fatal, true);
  const ok = raw();
  ok.flowHosts = ["applink.feishu.cn"];
  ok.tables.flows = [{ name: "寄样申请", url: "https://applink.feishu.cn/client/x", kind: "审批" }];
  assert.deepEqual(build(ok).vm.meta.flows, { 寄样申请: { url: "https://applink.feishu.cn/client/x", kind: "approval" } });
});
