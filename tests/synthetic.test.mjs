// Synthetic dataset (server/data/sources/synthetic.mjs): determinism, schema
// validity, business shape, injected events, and a small end-to-end render.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { generate, datasetHash, createSyntheticSource } from "../server/data/sources/synthetic.mjs";
import { validateDataset } from "../server/data/schema.mjs";
import { createDataService } from "../server/data/service.mjs";
import { assemble } from "../scripts/build.mjs";

const full = generate(); // defaults: seed 7, 1400 customers, 36 months, asOf 2026-12-15
const { tables, manifest } = full;
const asOf = manifest.options.asOf;
const day = (iso) => Date.parse(iso + "T00:00:00Z") / 86_400_000;
const shipmentsOf = (code) => tables.shipments.filter((s) => s.customerCode === code);
const lastOrder = (rows) => rows.reduce((m, s) => (s.lastOrderDate > m ? s.lastOrderDate : m), "");

test("同一种子得到完全相同的数据，不同种子不同", async () => {
  const a = await datasetHash(generate({ seed: 11, customers: 200, months: 24 }).tables);
  const b = await datasetHash(generate({ seed: 11, customers: 200, months: 24 }).tables);
  const c = await datasetHash(generate({ seed: 12, customers: 200, months: 24 }).tables);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("默认规模通过 validateDataset 且零错误", () => {
  const report = validateDataset(full);
  assert.equal(report.fatal, false);
  assert.deepEqual(report.errors, []);
  assert.equal(report.dataset.customers.length, 1400);
  assert.ok(tables.shipments.length > 100_000, "出库聚合行数应在十万级");
  const roles = [0, 1, 2, 3].map((r) => tables.staff.filter((s) => s.role === r).length);
  assert.deepEqual(roles, [50, 5, 2, 1]);
  assert.equal(tables.staff.filter((s) => s.engineer).length, 6);
  assert.ok(tables.staff.every((s) => s.openId === null || s.openId.startsWith("ou_syn_")));
  assert.deepEqual(full.tenantKeys, ["synthetic-tenant"]);
});

test("营收集中度：前 10 名约 30%，前 130 名约 80%", () => {
  const from = `${Number(asOf.slice(0, 4)) - 1}-${asOf.slice(5, 7)}`;
  const t12 = new Map();
  for (const s of tables.shipments) if (s.month > from) t12.set(s.customerCode, (t12.get(s.customerCode) ?? 0) + s.amount);
  const v = [...t12.values()].sort((a, b) => b - a);
  const total = v.reduce((a, b) => a + b, 0);
  const share = (n) => v.slice(0, n).reduce((a, b) => a + b, 0) / total;
  assert.ok(Math.abs(share(10) - 0.3) < 0.05, "top10 " + share(10));
  assert.ok(Math.abs(share(130) - 0.8) < 0.05, "top130 " + share(130));
  // Long tail: the median active customer buys well under 1 % of the top account.
  assert.ok(v[Math.floor(v.length / 2)] < v[0] / 100);
});

test("完整三年出库，春节前旺季", () => {
  const byMonth = new Map();
  for (const s of tables.shipments) byMonth.set(s.month, (byMonth.get(s.month) ?? 0) + s.amount);
  assert.equal(byMonth.size, 36);
  for (const y of [2024, 2025, 2026]) assert.equal([...byMonth.keys()].filter((m) => m.startsWith(y + "-")).length, 12, String(y));
  // 2025 Spring Festival is 01-29: January is the peak of 2025.
  const y25 = [...byMonth].filter(([m]) => m.startsWith("2025-"));
  const avg = y25.reduce((a, [, v]) => a + v, 0) / 12;
  assert.ok(byMonth.get("2025-01") > avg * 1.15);
  assert.equal(Math.max(...y25.map(([, v]) => v)), byMonth.get("2025-01"));
});

test("注入事件都存在于出库数据中", () => {
  const ev = manifest.events;
  // Key account silent for exactly 40 days.
  const stop = shipmentsOf(ev.keyAccountStop.customerCode);
  assert.equal(day(asOf) - day(lastOrder(stop)), 40);
  const stopCustomer = tables.customers.find((c) => c.code === ev.keyAccountStop.customerCode);
  assert.ok(stopCustomer.priorYearNetWan >= 100, "停单客户应为重点客户");
  // Dealer two cycles late: ~30-day cycle, 90 days silent.
  const dealer = tables.customers.find((c) => c.code === ev.dealerLate.customerCode);
  const m = tables.customerMetrics.find((x) => x.customerCode === dealer.code);
  assert.equal(dealer.channel, 1);
  assert.equal(m.ageDays, 90);
  assert.ok(Math.abs(m.intervalDays - 30) <= 3 && m.lateDays >= 2 * m.intervalDays - 6, JSON.stringify(m));
  // Product dropped while the customer keeps buying other products.
  const pd = ev.productDropped;
  const rows = shipmentsOf(pd.customerCode);
  const cut = pd.stoppedAfter.slice(0, 7);
  assert.ok(rows.some((s) => s.productCode === pd.productCode && s.month < cut));
  assert.ok(!rows.some((s) => s.productCode === pd.productCode && s.lastOrderDate > pd.stoppedAfter));
  assert.ok(rows.some((s) => s.productCode !== pd.productCode && s.month === asOf.slice(0, 7)));
  // Dormant: history, but nothing in the last 12 months.
  assert.ok(ev.dormant.length >= 14);
  for (const code of ev.dormant) {
    const r = shipmentsOf(code);
    assert.ok(r.length > 0 && day(asOf) - day(lastOrder(r)) > 365, code);
  }
});

test("没有成本、利润类字段", () => {
  const forbidden = /cost|profit|margin|成本|利润|毛利/i;
  for (const [name, rows] of Object.entries(tables))
    for (const row of rows.slice(0, 50)) for (const key of Object.keys(row)) assert.doesNotMatch(key, forbidden, name + "." + key);
});

test("未设置 CRM_ALLOW_FIXTURE=1 时拒绝模拟数据源", () => {
  assert.throws(() => createSyntheticSource({ env: {} }), /CRM_ALLOW_FIXTURE/);
  assert.throws(() => createSyntheticSource({ env: { CRM_ALLOW_FIXTURE: "true" } }), /CRM_ALLOW_FIXTURE/);
  assert.equal(createSyntheticSource({ env: { CRM_ALLOW_FIXTURE: "1" } }).name, "synthetic");
});

test("80 个客户：数据服务 → 一线业务快照 → 首页渲染无 undefined/NaN", async () => {
  const source = createSyntheticSource({
    env: { CRM_ALLOW_FIXTURE: "1", CRM_SYNTHETIC_SEED: "3", CRM_SYNTHETIC_CUSTOMERS: "80", CRM_SYNTHETIC_MONTHS: "36" },
  });
  const svc = await createDataService({ source, env: {} });
  const { tables: small } = await source.load();
  const code = await assemble();
  for (const role of [0, 1, 2, 3]) {
    const who = small.staff.find((s) => s.role === role && s.openId);
    const principal = await svc.principal({ openId: who.openId, tenantKey: "synthetic-tenant" });
    assert.ok(principal, "principal for role " + role);
    const json = JSON.stringify(await svc.snapshot(principal));
    const root = {
      dataset: { view: "staff" },
      addEventListener() {},
      querySelector: () => null,
      getBoundingClientRect: () => ({ top: 0 }),
      setAttribute() {},
      removeAttribute() {},
    };
    const env = {
      document: { getElementById: () => root },
      URL,
      location: { hash: "", origin: "http://localhost" },
      history: { replaceState() {} },
      fetch: async (url) => {
        assert.equal(url, "/crm/state");
        return { ok: true, status: 200, json: async () => JSON.parse(json) };
      },
    };
    runInNewContext(code.replace("boot().catch", "globalThis.ready=boot().catch"), env);
    await env.ready;
    // 模拟数据没有跟进任务表，首页不再出现空的「今天要办」。
    assert.match(root.innerHTML, [/工作重点/, /区域经营概览/, /产品经营概览/, /研发项目组合/][role]);
    if (role === 0) assert.doesNotMatch(root.innerHTML, /今天要办|待办事项/);
    assert.doesNotMatch(root.innerHTML, /未能加载工作台|undefined|NaN/);
  }
});

test("停单的重点客户被规则识别（若 signals 模块存在）", async (t) => {
  let computeSignals;
  try {
    ({ computeSignals } = await import("../server/data/signals.mjs"));
  } catch {
    return t.skip("server/data/signals.mjs 不存在");
  }
  const { assemble: pipeline } = await import("../server/data/service.mjs");
  const { dataset, vm } = pipeline(full);
  const signals = computeSignals({ dataset, viewmodel: vm, asOf: dataset.asOf, policy: dataset.policy.signals ?? {} });
  const id = vm.sales.findIndex((r) => r.client === tables.customers.find((c) => c.code === manifest.events.keyAccountStop.customerCode).name);
  assert.ok(signals.some((s) => s.kind === "cliff" && s.salesId === id && s.severity === 3));
});
