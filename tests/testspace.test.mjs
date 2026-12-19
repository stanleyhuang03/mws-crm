import test from "node:test";
import assert from "node:assert/strict";
import raw from "../demo/fixtures.json" with { type: "json" };
import masterdata from "../demo/masterdata.json" with { type: "json" };
import directory from "../demo/staff-directory.json" with { type: "json" };
import { testFixtures as makeTestData } from "../demo/testspace.mjs";
import { demoData, snapshot } from "../scripts/build.mjs";
import { createCatalog } from "../demo/catalog.mjs";
import { fixtureTables } from "../server/data/sources/fixture.mjs";
import { validateDataset } from "../server/data/schema.mjs";
import { buildViewModel } from "../server/data/viewmodel.mjs";

test("测试空间保持相同结构和编号，客户、项目、样品不共用对象", () => {
  const original = structuredClone(raw);
  const copy = makeTestData(raw);
  assert.deepEqual(raw, original);
  assert.deepEqual(copy, makeTestData(raw));
  assert.deepEqual(Object.keys(copy), Object.keys(raw));
  for (const key of ["sales", "portfolio", "samples"]) {
    assert.equal(copy[key].length, raw[key].length);
    copy[key].forEach((row, i) => {
      const base = raw[key][i];
      assert.deepEqual(Object.keys(row), Object.keys(base));
      assert.equal(row.id, base.id);
      assert.notEqual(row.client, base.client);
      assert.match(row.client, /（测试）$/);
      assert.notEqual(row.history, base.history);
    });
  }
  copy.sales[0].now[0] = 0;
  assert.deepEqual(raw, original);
});

test("测试空间通过员工源校验和相同岗位视图，原始样本不受影响", async () => {
  const fixtures = makeTestData(raw);
  const report = validateDataset(
    fixtureTables({ fixtures, masterdata, directory }),
  );
  assert.ok(!report.fatal);
  assert.deepEqual(report.errors, []);
  const model = buildViewModel(report.dataset);
  const [base, training] = await Promise.all([
    demoData(raw),
    demoData(fixtures),
  ]);
  assert.deepEqual(
    model.sales.map((r) => r.client),
    training.sales.map((r) => r.client),
  );
  for (const role of [0, 1, 2, 3]) {
    const real = snapshot(base, role);
    const sample = snapshot(training, role);
    assert.deepEqual(Object.keys(sample), Object.keys(real));
    for (const kind of ["sales", "samples", "portfolio"]) {
      assert.deepEqual(
        sample[kind].map((r) => r.id),
        real[kind].map((r) => r.id),
      );
      assert.ok(sample[kind].every((r) => r.client.endsWith("（测试）")));
    }
  }
  const first = snapshot(training, 0);
  const row = (id) => first.portfolio.find((r) => r.id === id);
  assert.equal(
    first.sales.reduce((sum, r) => sum + r.now[0], 0),
    671,
  );
  assert.equal(row(500).tasks[0].title, "库存积压");
  assert.equal(row(501).tasks[0].title, "核实动销");
  assert.equal(row(509).tasks[0].title, "报价复核");
  const matrix = createCatalog(training).get(4);
  assert.equal(matrix.customer, "汕头云岭食品（测试）");
  assert.deepEqual(
    matrix.rows.slice(0, 2).map((r) => r.name),
    ["卤味鸡肉丸", "便携卤牛肉"],
  );
  assert.equal(createCatalog(base).get(4).customer, "汕头瑞味食品");
  assert.deepEqual(
    snapshot(base, 0).sales.map((x) => x.now),
    raw.sales.filter((x) => x.p === 0).map((x) => x.now),
  );
});
