import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fixtureTables } from "../server/data/sources/fixture.mjs";
import { cell, validateMapping, readMapping, createBitableSource, BitableConfigError } from "../server/data/sources/bitable.mjs";
import { TABLES, validateDataset } from "../server/data/schema.mjs";
import { assemble } from "../server/data/service.mjs";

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

test("mapping: the example is complete and valid", async () => {
  const m = validateMapping(example);
  assert.equal(Object.keys(m.tables).length, Object.keys(TABLES).length);
  assert.equal(m.tables.staff.fields.openId.from, "person");
  await assert.rejects(readMapping(undefined), BitableConfigError);
  await assert.rejects(readMapping("/nonexistent/mapping.json"), BitableConfigError);
});

test("mapping: every problem is listed at once", () => {
  const bad = structuredClone(example);
  delete bad.tables.customers;
  delete bad.tables.samples.fields.date;
  bad.tables.regions.tableId = "../x";
  bad.tables.products.fields.costPrice = "成本价";
  bad.tables.products.fields.name = { column: "名称", from: "person" };
  bad.tables.unknown = { tableId: "tblX", fields: {} };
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
      "timezone 无效",
    ])
      assert.ok(e.problems.includes(text), text);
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
  const mapping = validateMapping(example);
  // The fixtures carry supplied order figures, not shipments.
  delete mapping.tables.shipments;
  const { raw, byTableId } = bitableFromFixtures(mapping);
  const feishu = fakeFeishu(byTableId);
  const loaded = await createBitableSource({ feishu, mapping }).load();
  assert.deepEqual(loaded.errors, []);
  assert.ok(feishu.pages() > 100, "all pages consumed");
  assert.equal(feishu.calls.length, Object.keys(mapping.tables).length);
  const staffCall = feishu.calls.find((c) => c.tableId === mapping.tables.staff.tableId);
  assert.equal(staffCall.viewId, "vewEXAMPLEACTIVE");
  assert.ok(staffCall.fieldNames.includes("飞书账号"));
  const settingsCall = feishu.calls.find((c) => c.tableId === mapping.tables.settings.tableId);
  assert.ok(settingsCall.fieldNames.includes("开放关键联系人"), "record sub-columns requested");
  const fromBitable = assemble({ ...loaded, tenantKeys: ["t"] });
  assert.deepEqual(fromBitable.report.errors, []);
  const expected = assemble({ ...raw, flowHosts: mapping.flowHosts }).vm;
  const actual = fromBitable.vm;
  for (const key of ["meta", "sales", "portfolio", "samples", "trends", "staffRegion"]) assert.deepStrictEqual(actual[key], expected[key], key);
  assert.deepStrictEqual([...actual.catalogByCustomer], [...expected.catalogByCustomer]);
  assert.equal(actual.meta.features.keyContacts, true);
});

test("bitable source: shipments come from an aggregate table with month and composite keys", async () => {
  const mapping = validateMapping(example);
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
  const mapping = validateMapping(example);
  const { byTableId } = bitableFromFixtures(mapping);
  const customers = byTableId[mapping.tables.customers.tableId];
  customers[0].fields["上年净采购额（万元）"] = "很多";
  const tasks = byTableId[mapping.tables.customerTasks.tableId];
  tasks[1].fields["负责人"] = [{ id: "ou_stranger", name: "陌生人" }];
  const samples = byTableId[mapping.tables.samples.tableId];
  samples[0].fields["客户"] = { link_record_ids: ["recNOPE"] };
  const loaded = await createBitableSource({ feishu: fakeFeishu(byTableId), mapping }).load();
  assert.deepEqual(
    loaded.errors.map(({ table, field, reason }) => [table, field, reason]),
    [
      ["customers", "priorYearNetWan", "应为数字"],
      ["customerTasks", "assignee", "人员不在员工目录"],
      ["samples", "customerCode", "关联记录不存在"],
    ],
  );
  assert.equal(loaded.errors[0].key, "K0000");
  assert.deepEqual(loaded.excluded, { customers: 1, customerTasks: 1, samples: 1 });
  const report = validateDataset({ ...loaded, tenantKeys: [] });
  assert.equal(report.counts.customers.excluded, 1);
  assert.equal(report.counts.customers.loaded, 80);
  // Rows linked to the excluded customer are excluded by validation, not re-attached.
  const cascade = report.errors.filter((e) => e.key === "K0000" && e.reason === "客户不存在或已排除");
  assert.ok(cascade.some((e) => e.table === "customerMetrics"));
  assert.equal(report.dataset.customers.some((c) => c.code === "K0000"), false);
});

test("bitable source: wrong table ids or column names fail as configuration, listing all tables", async () => {
  const mapping = validateMapping(example);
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
