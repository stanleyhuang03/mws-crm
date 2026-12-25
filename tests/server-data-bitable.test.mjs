import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fixtureTables } from "../server/data/sources/fixture.mjs";
import { cell, validateMapping, readMapping, createBitableSource, BitableConfigError } from "../server/data/sources/bitable.mjs";
import { TABLES, validateDataset } from "../server/data/schema.mjs";
import { assemble } from "../server/data/service.mjs";
import { check } from "../scripts/bitable-check.mjs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const example = await json("../config/bitable-mapping.example.json");
const fixtures = {
  fixtures: await json("../demo/fixtures.json"),
  masterdata: await json("../demo/masterdata.json"),
  directory: await json("../demo/staff-directory.json"),
};

test("coercers: documented Bitable cell shapes", () => {
  assert.equal(cell.text([{ type: "text", text: "汕头" }, { type: "text", text: "丰禾" }]), "汕头丰禾");
  assert.equal(cell.text("选项1"), "选项1");
  assert.equal(cell.text(["选项1"]), "选项1");
  assert.equal(cell.text("17"), "17"); // auto number
  assert.equal(cell.text({ type: 1, value: [{ type: "text", text: "✅ 正常" }] }), "✅ 正常");
  assert.equal(cell.text(undefined), undefined);
  assert.equal(cell.text([]), undefined);
  assert.throws(() => cell.text(["a", "b"]), /应为文本/);
  assert.equal(cell.number(2323.2323), 2323.2323);
  assert.equal(cell.number({ type: 2, value: [0.66] }), 0.66);
  assert.equal(cell.number("12.5"), 12.5);
  assert.throws(() => cell.number("十二"), /应为数字/);
  assert.throws(() => cell.number([1, 2]), /只有一个值/);
  assert.equal(cell.bool(true), true);
  assert.throws(() => cell.bool("是"), /复选框/);
  // 2026-12-14T16:00:00Z is 2026-12-15 00:00 in Asia/Shanghai.
  assert.equal(cell.date(Date.UTC(2026, 11, 14, 16)), "2026-12-15");
  assert.equal(cell.date(Date.UTC(2026, 11, 14, 16), "UTC"), "2026-12-14");
  assert.equal(cell.date("2026-12-15"), "2026-12-15");
  assert.throws(() => cell.date("昨天"), /日期/);
  assert.equal(cell.url({ link: "https://bitable.feishu.cn", text: "官网" }), "https://bitable.feishu.cn");
  assert.equal(cell.person([{ id: "ou_2910013f1e6456f16a0ce75ede950a0a", name: "张三" }]), "ou_2910013f1e6456f16a0ce75ede950a0a");
  assert.throws(() => cell.person([{ id: "ou_a" }, { id: "ou_b" }]), /只有一个值/);
  assert.equal(cell.link({ link_record_ids: ["recnVYsuqV"] }), "recnVYsuqV");
  assert.equal(cell.link([{ record_ids: ["recA"], table_id: "tbl", text: "x", type: "text" }]), "recA");
  assert.throws(() => cell.link({ link_record_ids: ["recA", "recB"] }), /只关联一条/);
  assert.equal(cell.link({ link_record_ids: [] }), undefined);
});

// A mapping of every model table, one column per field (column = field name):
// exercises person/link resolution and record sub-columns on the full model.
function fullMapping() {
  const tables = {};
  for (const [name, t] of Object.entries(TABLES)) {
    const fields = {};
    for (const [field, spec] of Object.entries(t.fields))
      fields[field] = spec.type === "record" ? Object.fromEntries(Object.keys(spec.fields).map((k) => [k, field + "." + k])) : field;
    tables[name] = { tableId: "tbl" + name, fields };
  }
  tables.staff.viewId = "vewACTIVE";
  tables.staff.fields.openId = { column: "openId", from: "person" };
  tables.staff.fields.regionCode = { column: "regionCode", from: "link" };
  tables.customers.fields.ownerCode = { column: "ownerCode", from: "person" };
  tables.samples.fields.customerCode = { column: "customerCode", from: "link" };
  tables.samples.fields.engineerCode = { column: "engineerCode", from: "person" };
  return { appToken: "bascnTEST", flowHosts: ["applink.feishu.cn"], tables };
}
const full = fullMapping();

test("mapping: the example (pilot base) is valid and covers the minimal set", async () => {
  const m = validateMapping(example);
  assert.deepEqual(Object.keys(m.tables).sort(), [
    "customerTasks", "customers", "engagements", "orderLines", "orders", "products", "samples", "staff",
  ]);
  assert.equal(m.tables.staff.fields.openId.from, "person");
  assert.equal(m.tables.staff.join.on.column, "人员 2");
  assert.deepEqual(m.tables.orders.excludeStatuses, ["已取消", "待审核"]);
  assert.equal(m.settings.keyAccountWan, 50);
  assert.equal(Object.keys(validateMapping(full).tables).length, Object.keys(TABLES).length);
  await assert.rejects(readMapping(undefined), BitableConfigError);
  await assert.rejects(readMapping("/nonexistent/mapping.json"), BitableConfigError);
});

test("mapping: every problem is listed at once", () => {
  const bad = structuredClone(full);
  delete bad.tables.customers;
  delete bad.tables.samples.fields.date;
  bad.tables.regions.tableId = "../x";
  bad.tables.products.fields.costPrice = "价格";
  bad.tables.products.fields.name = { column: "名称", from: "person" };
  bad.tables.unknown = { tableId: "tblX", fields: {} };
  bad.tables.staff.fields.role = { column: "职务", map: [], else: 1, skip: "x" };
  bad.tables.staff.fields.monthlyTarget = { quarterColumns: ["Q1", "Q2"] };
  bad.timezone = "Mars/Base";
  try {
    validateMapping(bad);
    assert.fail("should throw");
  } catch (e) {
    assert.ok(e instanceof BitableConfigError);
    assert.equal(e.config, true);
    for (const text of [
      "缺少数据表映射 customers",
      "samples.fields.date 未映射（必填）",
      "regions.tableId 缺失或格式无效",
      "products.fields.costPrice 不是模型字段",
      "products.fields.name 不能使用人员列",
      "未知数据表 unknown",
      "staff.fields.role.map 应为「选项: 值」对象",
      "staff.fields.role.skip 应为选项数组",
      "staff.fields.monthlyTarget.quarterColumns 应为 4 个列名（第 1 至 4 季度）",
      "timezone 无效",
    ])
      assert.ok(e.problems.includes(text), text);
  }
  const noOrders = structuredClone(example);
  delete noOrders.tables.orderLines;
  delete noOrders.settings;
  noOrders.tables.orders.excludeStatuses = "已取消";
  assert.throws(() => validateMapping(noOrders), (e) => {
    for (const text of ["orders 与 orderLines 须同时映射", "缺少 settings（常量设置）或 settings 数据表映射", "orders.excludeStatuses 只能用于 orders，且为选项数组"])
      assert.ok(e.problems.includes(text), text);
    return true;
  });
  const noUnit = structuredClone(example);
  noUnit.tables.orderLines.fields.amount = "销售金额";
  assert.throws(() => validateMapping(noUnit), /amount 需要 unit/);
});

test("never-read guard: cost, margin and red-line columns are rejected wherever they appear", () => {
  for (const mutate of [
    (m) => (m.tables.products.fields.name = "成本价"),
    (m) => (m.tables.products.fields.name = "红线价"),
    (m) => (m.tables.orderLines.fields.amount = { column: "毛利", unit: "元" }),
    (m) => (m.tables.orders.fields.status = "Gross Margin"),
    (m) => (m.tables.staff.join.fields.monthlyTarget = { quarterColumns: ["Q1目标", "Q2目标", "Q3利润", "Q4目标"], unit: "元" }),
    (m) => (m.tables.customerTasks.latestBy = "样品成本"),
    (m) => (m.tables.staff.join.on.column = "unit cost"),
  ]) {
    const m = structuredClone(example);
    mutate(m);
    assert.throws(() => validateMapping(m), (e) => e.config && e.problems.some((p) => p.includes("禁读列")));
  }
});

// Renders normalized fixture tables as Bitable records, the way the API returns them.
function bitableFromFixtures(mapping) {
  const raw = fixtureTables(structuredClone(fixtures));
  raw.tables.staff.forEach((s) => s.engineer && (s.openId = "ou_demo_" + s.code.toLowerCase()));
  const recId = (table, key) => `rec${table}${key}`;
  const openIdOf = new Map(raw.tables.staff.map((s) => [s.code, s.openId]));
  const byTableId = {};
  for (const [table, t] of Object.entries(mapping.tables)) {
    const key = TABLES[table].key;
    byTableId[t.tableId] = (raw.tables[table] ?? []).map((row, i) => {
      const fields = {};
      for (const [field, { column, from, record }] of Object.entries(t.fields)) {
        const v = row[field];
        if (v === undefined || v === null || v === "" || v === false) continue; // empty cells are omitted
        const spec = TABLES[table].fields[field];
        if (record) {
          for (const [k, col] of Object.entries(record)) if (v[k] !== undefined && v[k] !== false) fields[col] = v[k];
          continue;
        }
        if (spec.type === "list") {
          // Code lists as multi-select, number lists as comma text.
          fields[column] = spec.of === "number" ? [{ type: "text", text: v.join(",") }] : [...v];
          continue;
        }
        if (spec.type === "month") {
          fields[column] = [{ type: "text", text: v }];
          continue;
        }
        if (from === "person") fields[column] = [{ id: field === "openId" ? v : openIdOf.get(v), name: "某人" }];
        else if (from === "link") fields[column] = { link_record_ids: [recId(field === "assignee" ? "staff" : spec.table, v)] };
        else if (spec.type === "date") fields[column] = Date.UTC(...v.split("-").map((n, j) => +n - (j === 1))) - 8 * 3600_000;
        else if (spec.type === "enum") fields[column] = spec.labels[spec.values.indexOf(v)];
        else if (spec.type === "url") fields[column] = { link: v, text: "链接" };
        else if (typeof v === "string") fields[column] = [{ type: "text", text: v }];
        else if (field === "price") fields[column] = { type: 2, value: [v] }; // formula column
        else fields[column] = v;
      }
      return { record_id: recId(table, typeof key === "string" ? row[key] : i), fields };
    });
  }
  return { raw, byTableId };
}

function fakeFeishu(byTableId, { pageSize = 7, fail = {} } = {}) {
  const calls = [];
  let pages = 0;
  return {
    calls,
    pages: () => pages,
    async *bitableRecords(appToken, tableId, opts) {
      calls.push({ appToken, tableId, ...opts });
      if (fail[tableId]) throw fail[tableId];
      const rows = byTableId[tableId] ?? [];
      for (let i = 0; i < rows.length; i += pageSize) {
        pages++;
        await new Promise((r) => setImmediate(r));
        for (const row of rows.slice(i, i + pageSize))
          yield {
            record_id: row.record_id,
            fields: Object.fromEntries(Object.entries(row.fields).filter(([k]) => opts.fieldNames.includes(k))),
          };
      }
    },
  };
}

test("bitable source: round trip through Bitable cell shapes reproduces the fixture view-model", async () => {
  const mapping = validateMapping(full);
  // The fixtures carry supplied order figures, not shipments.
  delete mapping.tables.shipments;
  const { raw, byTableId } = bitableFromFixtures(mapping);
  const feishu = fakeFeishu(byTableId);
  const loaded = await createBitableSource({ feishu, mapping }).load();
  assert.deepEqual(loaded.errors, []);
  assert.ok(feishu.pages() > 100, "all pages consumed");
  assert.equal(feishu.calls.length, Object.keys(mapping.tables).length);
  const staffCall = feishu.calls.find((c) => c.tableId === mapping.tables.staff.tableId);
  assert.equal(staffCall.viewId, "vewACTIVE");
  assert.ok(staffCall.fieldNames.includes("openId"));
  const settingsCall = feishu.calls.find((c) => c.tableId === mapping.tables.settings.tableId);
  assert.ok(settingsCall.fieldNames.includes("features.keyContacts"), "record sub-columns requested");
  const fromBitable = assemble({ ...loaded, tenantKeys: ["t"] });
  assert.deepEqual(fromBitable.report.errors, []);
  const expected = assemble({ ...raw, flowHosts: mapping.flowHosts }).vm;
  const actual = fromBitable.vm;
  for (const key of ["meta", "sales", "portfolio", "samples", "trends", "staffRegion"]) assert.deepStrictEqual(actual[key], expected[key], key);
  assert.deepStrictEqual([...actual.catalogByCustomer], [...expected.catalogByCustomer]);
  assert.equal(actual.meta.features.keyContacts, true);
});

test("bitable source: shipments come from an aggregate table with month and composite keys", async () => {
  const mapping = validateMapping(full);
  const { byTableId } = bitableFromFixtures(mapping);
  const cols = mapping.tables.shipments.fields;
  byTableId[mapping.tables.shipments.tableId] = [
    { record_id: "recS1", fields: { [cols.customerCode.column]: [{ type: "text", text: "K0000" }], [cols.productCode.column]: [{ type: "text", text: "M01" }], [cols.month.column]: Date.UTC(2025, 11, 31, 16), [cols.amount.column]: 12.5, [cols.orders.column]: 2 } },
    { record_id: "recS2", fields: { [cols.customerCode.column]: [{ type: "text", text: "K0000" }], [cols.productCode.column]: [{ type: "text", text: "M01" }], [cols.month.column]: "2026-01", [cols.amount.column]: 1, [cols.orders.column]: 1 } },
  ];
  const loaded = await createBitableSource({ feishu: fakeFeishu(byTableId), mapping }).load();
  assert.deepEqual(loaded.tables.shipments.map((x) => x.month), ["2026-01", "2026-01"]);
  const { report } = assemble({ ...loaded, tenantKeys: [] });
  assert.deepEqual(report.errors.map((e) => [e.table, e.key, e.reason]), [
    ["shipments", "K0000/M01/2026-01", "编码重复"],
    ["shipments", "K0000/M01/2026-01", "编码重复"],
  ]);
});

test("bitable source: bad cells and unknown people exclude the row with a precise error", async () => {
  const mapping = validateMapping(full);
  const { byTableId } = bitableFromFixtures(mapping);
  const customers = byTableId[mapping.tables.customers.tableId];
  customers[0].fields.priorYearNetWan = "很多";
  const samples = byTableId[mapping.tables.samples.tableId];
  samples[0].fields.customerCode = { link_record_ids: ["recNOPE"] };
  samples[1].fields.engineerCode = [{ id: "ou_stranger", name: "陌生人" }];
  const loaded = await createBitableSource({ feishu: fakeFeishu(byTableId), mapping }).load();
  assert.deepEqual(
    loaded.errors.map(({ table, field, reason }) => [table, field, reason]),
    [
      ["customers", "priorYearNetWan", "应为数字"],
      ["samples", "customerCode", "关联记录不存在或已跳过"],
      ["samples", "engineerCode", "人员不在员工目录"],
    ],
  );
  assert.equal(loaded.errors[0].key, "K0000");
  assert.deepEqual(loaded.excluded, { customers: 1, samples: 2 });
  const report = validateDataset({ ...loaded, tenantKeys: [] });
  assert.equal(report.counts.customers.excluded, 1);
  assert.equal(report.counts.customers.loaded, 80);
  // Rows linked to the excluded customer are excluded by validation, not re-attached.
  const cascade = report.errors.filter((e) => e.key === "K0000" && e.reason === "客户不存在或已排除");
  assert.ok(cascade.some((e) => e.table === "customerMetrics"));
  assert.equal(report.dataset.customers.some((c) => c.code === "K0000"), false);
});

test("bitable source: wrong table ids or column names fail as configuration, listing all tables", async () => {
  const mapping = validateMapping(full);
  const { byTableId } = bitableFromFixtures(mapping);
  const err = (code) => Object.assign(Error("feishu"), { code });
  const feishu = fakeFeishu(byTableId, {
    fail: { [mapping.tables.customers.tableId]: err(1254045), [mapping.tables.samples.tableId]: err(1254041) },
  });
  await assert.rejects(createBitableSource({ feishu, mapping }).load(), (e) => {
    assert.ok(e instanceof BitableConfigError);
    assert.equal(e.problems.length, 2);
    assert.match(e.problems.join(), /customers.*1254045/);
    assert.match(e.problems.join(), /samples.*1254041/);
    return true;
  });
  const transient = fakeFeishu(byTableId, { fail: { [mapping.tables.regions.tableId]: Object.assign(Error("timeout"), { status: 504 }) } });
  await assert.rejects(createBitableSource({ feishu: transient, mapping }).load(), (e) => !e.config && e.status === 504);
});

// ---- Pilot base: the example mapping against records shaped like the real tables (fictional values).
const ms = (date) => Date.UTC(...date.split("-").map((n, j) => +n - (j === 1))) - 8 * 3600_000; // midnight Asia/Shanghai
const txt = (t) => [{ type: "text", text: t }];
const who = (id) => [{ id, name: "某人" }];
const link = (id) => ({ link_record_ids: [id] });
const lookup = (v) => ({ type: 3, value: [v] });

function pilotBase() {
  const m = example.tables;
  const staff = (id, code, title) => ({ record_id: "recST" + code, fields: { 编码: txt(code), 员工名称: txt("员工" + code), 人员: who(id), "人员.职务": lookup(title) } });
  const rep = (id, region, status = "在职") => ({
    record_id: "recSR" + id,
    fields: { "人员 2": who(id), 所属区域: region, 在职状态: status, Q1目标: 300000, Q2目标: 300000, Q3目标: 450000, Q4目标: 600000 },
  });
  const customer = (n, category, owner) => ({
    record_id: "recC" + n,
    fields: { 金蝶客户编码: txt("01.000" + n), 客户名称: txt("虚构客户" + n), 客户类别: category, 业务员姓名: who(owner), 成本备注: "不应被请求" },
  });
  const order = (id, date, customer, status) => ({ record_id: "recO" + id, fields: { 订单内码: id, 订单日期: txt(date), 金蝶客户编码: txt(customer), 订单状态: status, 毛利: 1 } });
  const line = (n, order, product, amount) => ({ record_id: "recL" + n, fields: { 订单内码: order, 产品编码: txt(product), 销售金额: amount } });
  return {
    [m.staff.tableId]: [
      staff("ou_a", "S001", "业务员"), staff("ou_b", "S002", "业务员"), staff("ou_c", "M001", "大区经理"),
      staff("ou_d", "D001", "营销总监"), staff("ou_e", "R001", "研发助理"), staff("ou_f", "G001", "跟单员"),
      staff("ou_g", "S003", "业务员"), // not in 销售人员管理: no region
    ],
    [m.staff.join.tableId]: [rep("ou_a", "华东"), rep("ou_b", "华南"), rep("ou_c", "华东"), rep("ou_x", "华北")],
    [m.customers.tableId]: [
      customer(1, "甜味-工业", "ou_a"), customer(2, "甜味-经销商", "ou_b"), customer(3, "其他", "ou_a"),
      customer(4, "新类别", "ou_a"), customer(5, "咸味-餐饮", "ou_c"),
    ],
    [m.products.tableId]: [
      { record_id: "recP01", fields: { 产品编码: txt("P01"), 产品名称: txt("虚构产品一"), 成本价: 1 } },
      { record_id: "recP02", fields: { 产品编码: txt("P02"), 产品名称: txt("虚构产品二") } },
    ],
    [m.orders.tableId]: [
      order("1001", "2026/12/3", "01.0001", "已审核"), order("1002", "2025-12-10", "01.0001", "已发货"),
      order("1003", "2026-12-05", "01.0002", "已取消"), order("1004", "2026-13-01", "01.0002", "已审核"),
      order("1005", "2026-12-01 09:30", "01.0005", "已签收"),
    ],
    [m.orderLines.tableId]: [
      line(1, "1001", "P01", 12000), line(2, "1001", "P02", 3000), line(3, "1002", "P01", 20000),
      line(4, "1003", "P01", 99999), line(5, "1004", "P01", 1), line(6, "9999", "P01", 1), line(7, "1005", "P02", 5000),
    ],
    [m.engagements.tableId]: [
      { record_id: "recE1", fields: { 关联客户: link("recC1"), 阶段: "报价", 阶段变更日期: ms("2026-11-15"), 销售负责人: who("ou_a") } },
      { record_id: "recE2", fields: { 关联客户: link("recC3"), 阶段: "需求确认" } },
      { record_id: "recE3", fields: { 关联客户: link("recC1"), 阶段: "失单" } },
      { record_id: "recE4", fields: { 关联客户: link("recC2"), 阶段: "需求确认", 下一步日期: ms("2026-12-20") } },
    ],
    [m.samples.tableId]: [
      { record_id: "recY1", fields: { 样品编号: "1", 关联客户: link("recC1"), 关联产品: link("recP01"), 申请人: who("ou_e"), 申请日期: ms("2026-10-08"), 样品状态: "已寄送", 客户反馈: "未反馈", 样品成本: 9 } },
      { record_id: "recY2", fields: { 样品编号: "2", 关联客户: link("recC1"), 申请人: who("ou_e"), 申请日期: ms("2025-01-08"), 样品状态: "已关闭", 是否转化为订单: true } },
    ],
    [m.customerTasks.tableId]: [
      { record_id: "recV1", fields: { 关联客户名称: link("recC1"), 下一步动作: txt("确认试样结果"), 下次跟进日期: ms("2026-12-20"), 拜访人: who("ou_a"), 提交时间: ms("2026-12-01") } },
      { record_id: "recV2", fields: { 关联客户名称: link("recC1"), 下一步动作: txt("约定报价"), 下次跟进日期: ms("2026-12-22"), 拜访人: who("ou_a"), 提交时间: ms("2026-12-10") } },
      { record_id: "recV3", fields: { 关联客户名称: link("recC2"), 下一步动作: txt("回访"), 拜访人: who("ou_b"), 提交时间: ms("2026-12-02") } },
    ],
  };
}

test("bitable source: a settings table's date, not today, picks the target quarter and the sample window", async () => {
  const withTable = structuredClone(example);
  delete withTable.settings;
  withTable.tables.settings = { tableId: "tblEXAMPLESETTINGS", fields: { asOf: "数据日期", keyAccountWan: "重点客户门槛" } };
  const mapping = validateMapping(withTable);
  const base = pilotBase();
  base.tblEXAMPLESETTINGS = [{ record_id: "recSET", fields: { 数据日期: ms("2026-09-30"), 重点客户门槛: 50 } }];
  base[example.tables.samples.tableId][0].fields.申请日期 = ms("2026-05-10"); // inside May to September
  const clock = () => Date.UTC(2026, 11, 14, 17); // 2026-12-15 in Asia/Shanghai
  const load = (asOf) => createBitableSource({ feishu: fakeFeishu(base), mapping, clock, asOf }).load();

  const loaded = await load();
  assert.equal(loaded.tables.settings[0].asOf, "2026-09-30");
  assert.equal(loaded.tables.staff.find((s) => s.code === "S001").monthlyTarget, 150, "Q3 450000 元 / 3, not Q4");
  assert.deepEqual(loaded.tables.samples.map((s) => s.group), [0], "first month of the window");

  // The target year follows the data date too: read on 1 January 2027, the
  // 2026 targets still belong to a data date in 2026.
  const later = await createBitableSource({ feishu: fakeFeishu(base), mapping, clock: () => Date.UTC(2027, 0, 1, 2) }).load();
  assert.equal(later.tables.staff.find((s) => s.code === "S001").monthlyTarget, 150);

  const fixed = await load("2026-12-15"); // CRM_AS_OF still wins
  assert.equal(fixed.tables.staff.find((s) => s.code === "S001").monthlyTarget, 200);
  assert.deepEqual(fixed.tables.samples, []);
});

// The Q1..Q4 target columns carry no year. On 1 January the sheet still holds
// last year's numbers; they must not be shown as this year's target.
test("bitable source: a quarter target counts only for the year the mapping states", async () => {
  const targets = async (edit, clock, base = pilotBase()) => {
    const m = structuredClone(example);
    edit(m.tables.staff.join.fields.monthlyTarget, base[example.tables.staff.join.tableId]);
    const loaded = await createBitableSource({ feishu: fakeFeishu(base), mapping: validateMapping(m), clock }).load();
    const { vm } = assemble(loaded);
    return { s001: loaded.tables.staff.find((s) => s.code === "S001").monthlyTarget, meta: vm.meta.monthlyTargets, skipped: loaded.skipped.staff };
  };
  const december = () => Date.UTC(2026, 11, 14, 17);
  const january = () => Date.UTC(2027, 0, 1, 2); // 2027-01-01 in Asia/Shanghai
  const note = "季度目标未标明年度或不是数据日期所在年度，目标按暂无处理（行保留）";

  assert.equal((await targets(() => {}, december)).s001, 200, "year 2026 in the mapping, data date in 2026");
  // New year, sheet not yet refilled: last year's Q1 (300000 元) is not this year's target.
  const stale = await targets(() => {}, january);
  assert.equal(stale.s001, undefined);
  assert.deepEqual(stale.meta, [0, 0, 0], "no target reaches the browser: 目标达成 reads 暂无");
  assert.equal(stale.skipped[note], 4, "one per row of 销售人员管理 that holds a target");
  // Mapping updated for the new year.
  assert.equal((await targets((f) => (f.year = 2027), january)).s001, 100, "Q1 300000 元 / 3");
  // A mapping that does not say the year: unknown, never assumed current.
  const silent = await targets((f) => delete f.year, december);
  assert.equal(silent.s001, undefined);
  assert.equal(silent.skipped[note], 4);
  // Year kept per row in the sheet.
  const perRow = (f, rows) => {
    delete f.year;
    f.yearColumn = "目标年度";
    rows.forEach((r, i) => (r.fields.目标年度 = i === 0 ? 2026 : txt("2025")));
  };
  const rows = await targets(perRow, december);
  assert.equal(rows.s001, 200);
  assert.equal(rows.skipped[note], 3, "the other rows hold 2025 targets");

  for (const [bad, reason] of [
    [{ year: "2026" }, "staff.join.fields.monthlyTarget.year 应为四位年份"],
    [{ year: 2026, yearColumn: "目标年度" }, "staff.join.fields.monthlyTarget 的 year 和 yearColumn 只能填一个"],
    [{ yearColumn: "毛利年度" }, null],
  ]) {
    const m = structuredClone(example);
    const f = m.tables.staff.join.fields.monthlyTarget;
    delete f.year;
    Object.assign(f, bad);
    assert.throws(() => validateMapping(m), (e) => reason === null || e.message.includes(reason), JSON.stringify(bad));
  }
});

test("bitable source: the pilot base connects through the example mapping alone", async () => {
  const mapping = validateMapping(example);
  const feishu = fakeFeishu(pilotBase());
  const clock = () => Date.UTC(2026, 11, 14, 17); // 2026-12-15 01:00 in Asia/Shanghai
  const loaded = await createBitableSource({ feishu, mapping, clock }).load();

  // Every request names its columns; none is a denied column.
  assert.equal(feishu.calls.length, 9, "8 tables + the 销售人员管理 join");
  for (const c of feishu.calls) {
    assert.ok(Array.isArray(c.fieldNames) && c.fieldNames.length > 0);
    assert.ok(!c.fieldNames.some((n) => /成本|毛利|利润|红线/.test(n)), c.tableId);
  }

  assert.deepEqual(loaded.tables.settings[0].asOf, "2026-12-15");
  assert.deepEqual(loaded.tables.regions, [{ code: "华东", name: "华东" }, { code: "华南", name: "华南" }]);
  const staff = Object.fromEntries(loaded.tables.staff.map((s) => [s.code, s]));
  assert.deepEqual([staff.S001.role, staff.M001.role, staff.D001.role, staff.R001.role, staff.G001.role], [0, 1, 2, null, null]);
  assert.equal(staff.R001.engineer, true);
  assert.equal(staff.S001.regionCode, "华东");
  assert.equal(staff.S001.monthlyTarget, 200, "Q4 600000 元 / 3 = 200 千元");
  assert.equal(staff.S003.regionCode, undefined);

  assert.deepEqual(loaded.skipped, {
    customers: { "channel 选项按映射跳过": 1 },
    engagements: { "关联记录已按映射跳过": 1, "stage 选项按映射跳过": 1 },
    samples: { "早于寄样分析窗口（近 5 个月）或晚于数据日期": 1 },
    // recV3 has no next date: nothing pending for that customer, not a bad row.
    customerTasks: { "同一主键保留最新一条": 1, "最新一条未填下次跟进日期（视为没有待办）": 1 },
  });
  assert.equal(loaded.excluded.orders, 1, "bad date");
  assert.deepEqual(loaded.stats.orders, { orders: 4, ordersUsed: 3, ordersSkipped: 1, lines: 7, linesUsed: 4, linesExcluded: 2 });
  assert.deepEqual(loaded.tables.shipments, [
    { customerCode: "01.0001", productCode: "P01", month: "2025-12", lastOrderDate: "2025-12-10", amount: 20, orders: 1 },
    { customerCode: "01.0001", productCode: "P01", month: "2026-12", lastOrderDate: "2026-12-03", amount: 12, orders: 1 },
    { customerCode: "01.0001", productCode: "P02", month: "2026-12", lastOrderDate: "2026-12-03", amount: 3, orders: 1 },
    { customerCode: "01.0005", productCode: "P02", month: "2026-12", lastOrderDate: "2026-12-01", amount: 5, orders: 1 },
  ]);

  const { report, vm } = assemble({ ...loaded, tenantKeys: ["t"] });
  assert.deepEqual(report.errors.map((e) => [e.table, e.field, e.reason]).sort(), [
    ["customers", "channel", "选项未映射"],
    ["orderLines", "orderId", "订单不存在或已排除"],
    ["orderLines", "orderId", "订单不存在或已排除"],
    ["orders", "date", "日期无效"],
    ["staff", "regionCode", "一线业务和大区经理必须有区域"],
  ]);
  assert.ok(report.errors.every((e) => !JSON.stringify(e).includes("虚构")), "no cell values in errors");
  assert.deepEqual(vm.meta.staff, ["员工M001", "员工S001", "员工S002"], "a manager who owns accounts is listed");
  assert.deepEqual(vm.meta.regions, ["华东", "华南"]);
  assert.deepEqual(vm.meta.products, ["虚构产品一", "虚构产品二"]);
  assert.equal(vm.meta.dataQuality.baseline, "prorated");
  const byName = Object.fromEntries(vm.sales.map((r) => [r.client, r]));
  assert.deepEqual(Object.keys(byName), ["虚构客户1", "虚构客户2", "虚构客户5"]);
  const c1 = byName["虚构客户1"];
  // Orders start in 2025-12: the month has a baseline (20 × 15/31); the quarter
  // (2025-10 to 12) and the prior calendar year are not covered.
  assert.deepEqual([c1.now, c1.old, c1.ch, c1.age], [[15, 15], [9.677, 0], 2, 12]);
  assert.deepEqual(vm.meta.dataQuality, {
    priorYear: true, priorYearQuarter: false, priorCalendarYear: false, historyFrom: "2025-12", baseline: "prorated",
  });
  assert.equal(Object.hasOwn(c1, "priorYearWan"), false);
  assert.equal(vm.sales.some((r) => r.isNew), false);
  assert.equal(vm.meta.products[c1.product], "虚构产品一", "main product = top product of the last 12 months");
  assert.equal(c1.next, "约定报价", "latest visit wins");
  assert.equal(byName["虚构客户2"].ch, 1);
  assert.equal(byName["虚构客户5"].p, 0, "owned by M001");
  assert.equal(vm.portfolio.length, 2);
  const [e1, e4] = vm.portfolio;
  assert.deepEqual([e1.type, e1.stage, e1.age, e1.owner], [3, 3, 30, "员工S001"]);
  assert.deepEqual([e4.type, e4.stage, e4.owner, e4.client], [1, 0, "员工S002", "虚构客户2"]);
  assert.equal(vm.samples.length, 1);
  assert.equal(vm.samples[0].owner, undefined, "未核准承接字段时保留样品，不使用申请人");
  assert.ok(!feishu.calls.find(c => c.tableId === example.tables.samples.tableId).fieldNames.includes("申请人"));
  assert.deepEqual([vm.samples[0].group, vm.samples[0].done, vm.samples[0].won], [2, false, false]);
});

test("bitable source: an event elsewhere reuses the order aggregate; an order event, or no event list, reads it again", async () => {
  const m = example.tables;
  const base = pilotBase();
  const feishu = fakeFeishu(base);
  const source = createBitableSource({ feishu, mapping: validateMapping(example), asOf: "2026-12-15" });
  const read = async (options) => {
    feishu.calls.length = 0;
    const loaded = await source.load(options);
    const ids = new Set(feishu.calls.map((c) => c.tableId));
    return { loaded, orders: ids.has(m.orders.tableId) && ids.has(m.orderLines.tableId), calls: feishu.calls.length };
  };
  const visits = { type: "bitable", tableId: m.customerTasks.tableId };

  assert.deepEqual([(await read({ changes: [visits] })).orders, (await read()).orders], [true, true], "nothing to reuse yet; then a complete read");

  base[m.customerTasks.tableId][1].fields.下一步动作 = txt("改约周五");
  const part = await read({ changes: [visits, { type: "approval" }, { type: "user.updated" }] });
  assert.deepEqual([part.orders, part.calls, part.loaded.reused], [false, 7, true]);
  // Same result as a source that reads everything.
  const whole = await createBitableSource({ feishu: fakeFeishu(base), mapping: validateMapping(example), asOf: "2026-12-15" }).load();
  const plain = (l) => ({ ...l, reused: null, errors: l.errors.map((e) => JSON.stringify(e)).sort() });
  assert.deepEqual(plain(part.loaded), plain(whole));
  assert.deepEqual(assemble({ ...part.loaded, tenantKeys: ["t"] }).vm, assemble({ ...whole, tenantKeys: ["t"] }).vm);
  assert.equal(part.loaded.tables.customerTasks.find((x) => x.customerCode === "01.0001").next, "改约周五");

  base[m.orderLines.tableId][0].fields.销售金额 = 15000;
  for (const e of [{ type: "bitable", tableId: m.orderLines.tableId }, { type: "flow", tableId: m.orders.tableId }, { type: "bitable", tableId: "" }, { type: "unknown" }]) {
    const all = await read({ changes: [visits, e] });
    assert.deepEqual([all.orders, all.loaded.reused, all.loaded.tables.shipments[1].amount], [true, false, 15], JSON.stringify(e));
  }

  // A failed read keeps the last complete aggregate usable, not a partial one.
  const err = Object.assign(Error("timeout"), { status: 504 });
  const flaky = fakeFeishu(base, { fail: {} });
  let fail = false;
  const src = createBitableSource({
    mapping: validateMapping(example), asOf: "2026-12-15",
    feishu: { bitableRecords: (a, id, o) => { if (fail && id === m.staff.tableId) throw err; return flaky.bitableRecords(a, id, o); } },
  });
  await src.load();
  fail = true;
  await assert.rejects(src.load(), { status: 504 });
  fail = false;
  assert.equal((await src.load({ changes: [visits] })).tables.shipments[1].amount, 15);
});

test("samples: ignore the old requester mapping and resolve only a verified assignee column", async () => {
  const config = structuredClone(example);
  const fields = config.tables.samples.fields;
  fields.engineerCode = { column: "申请人", from: "person" };
  assert.equal(validateMapping(config).tables.samples.fields.engineerCode, undefined);
  fields.engineerCode.column = "实际承接人";
  const mapping = validateMapping(config);
  const rows = pilotBase();
  const sample = rows[config.tables.samples.tableId][0].fields;
  sample.申请人 = who("ou_a");
  const read = async () => {
    const feishu = fakeFeishu(rows);
    const loaded = await createBitableSource({ feishu, mapping, asOf: "2026-12-15" }).load();
    const { vm } = assemble({ ...loaded, tenantKeys: ["t"] });
    assert.equal(vm.samples.length, 1);
    return vm.samples[0].owner;
  };
  sample.实际承接人 = [];
  assert.equal(await read(), undefined);
  sample.实际承接人 = who("ou_e");
  assert.equal(await read(), "员工R001");
});

test("bitable source: text dates parse strictly", () => {
  assert.equal(cell.date("2026/12/3"), "2026-12-03");
  assert.equal(cell.date(txt("2026-1-5")), "2026-01-05");
  assert.equal(cell.date("2026-12-03 14:30"), "2026-12-03");
  assert.equal(cell.date("2024/2/29 08:00:00"), "2024-02-29");
  for (const bad of ["2026-02-30", "2025/2/29", "2026.12.03", "12/03/2026", "2026-12-03 25:00", "2026年12月3日", "20261203"])
    assert.throws(() => cell.date(bad), /日期无效/, bad);
});

test("bitable-check: dumped pages run through the pipeline and print counts only", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bitable-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [tableId, records] of Object.entries(pilotBase())) {
    const pages = [];
    for (let i = 0; i < records.length; i += 2)
      pages.push({ code: 0, msg: "success", data: { items: records.slice(i, i + 2), has_more: i + 2 < records.length } });
    await writeFile(join(dir, tableId + ".json"), JSON.stringify(pages));
  }
  const mappingPath = fileURLToPath(new URL("../config/bitable-mapping.example.json", import.meta.url));
  const strict = await check({ mappingPath, dumpDir: dir, asOf: "2026-12-15" });
  const out = strict.lines.join("\n");
  assert.equal(strict.ok, false, "1 of 4 customers excluded is over the 20% refusal ratio");
  assert.match(out, /customers 排除比例 25\.0%/);
  assert.match(out, /customers: 4 \/ 3 \/ 1/);
  assert.match(out, /customers · channel · 选项未映射: 1/);
  assert.match(out, /订单汇总：订单 4（使用 3，按状态跳过 1），明细 7（使用 4，排除 2）/);
  assert.match(out, /客户按渠道：工业终端 1，经销商 1，餐饮终端 1/);
  assert.match(out, /出库月汇总 4 行，覆盖 2 个月（2025-12 至 2026-12）/);
  assert.match(out, /最大一线业务快照：\d+\.\d KB/);
  for (const secret of ["虚构", "员工", "ou_", "01.000", "确认试样结果"]) assert.ok(!out.includes(secret), secret);
  const lenient = await check({ mappingPath, dumpDir: dir, asOf: "2026-12-15", maxReject: 0.5 });
  assert.equal(lenient.ok, true, lenient.lines.join("\n"));

  const script = fileURLToPath(new URL("../scripts/bitable-check.mjs", import.meta.url));
  await assert.rejects(promisify(execFile)(process.execPath, [script, "--mapping", mappingPath, "--dump", join(dir, "missing")]), (e) => {
    assert.equal(e.code, 1);
    assert.match(e.stdout, /读取失败/);
    return true;
  });
});

test("bitable-check: no valid settings record is reported as such, not as a crash", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bitable-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const withTable = structuredClone(example);
  delete withTable.settings;
  withTable.tables.settings = { tableId: "tblEXAMPLESETTINGS", fields: { asOf: "数据日期", keyAccountWan: "重点客户门槛" } };
  const base = { ...pilotBase(), tblEXAMPLESETTINGS: [{ record_id: "recSET", fields: { 数据日期: txt("昨天"), 重点客户门槛: 50 } }] };
  for (const [tableId, items] of Object.entries(base)) await writeFile(join(dir, tableId + ".json"), JSON.stringify({ items }));
  const mappingPath = join(dir, "mapping.json");
  await writeFile(mappingPath, JSON.stringify(withTable));

  const loaded = await createBitableSource({ feishu: fakeFeishu(base), mapping: validateMapping(withTable) }).load();
  const { report, vm } = assemble({ ...loaded, tenantKeys: ["t"] });
  assert.deepEqual([report.fatal, vm], [true, null]);

  const { ok, lines } = await check({ mappingPath, dumpDir: dir });
  assert.equal(ok, false);
  assert.match(lines.join("\n"), /settings · asOf · 日期无效: 1[^]*失败：缺少有效设置记录\n结论：不能接入$/);
});
