// Synthetic dataset (server/data/sources/synthetic.mjs): determinism, schema
// validity, business shape, injected events, and a small end-to-end render.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { generate, datasetHash, createSyntheticSource } from "../server/data/sources/synthetic.mjs";
import { validateDataset } from "../server/data/schema.mjs";
import { buildViewModel } from "../server/data/viewmodel.mjs";
import { computeSignals } from "../server/data/signals.mjs";
import { createDataService } from "../server/data/service.mjs";
import { assemble } from "../scripts/build.mjs";

// The slowest step of the suite: keep every full-size test in this file so it runs once.
const full = generate(); // defaults: seed 7, 1400 customers, 36 months, asOf 2026-12-15
const { tables, manifest } = full;
const report = validateDataset(full);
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
    assert.match(root.innerHTML, [/工作重点/, /区域经营概览/, /产品经营概览/, /研发项目组合/][role]);
    // 模拟数据没有项目跟进任务表，但有客户级的下一步（customerTasks），待办页能列出它，所以「今天要办」照常出现。
    if (role === 0) assert.match(root.innerHTML, /今天要办/);
    assert.doesNotMatch(root.innerHTML, /未能加载工作台|undefined|NaN/);
  }
});

// Signal rules on the full-size dataset.
const { dataset } = report;
const signals = computeSignals({
  dataset, viewmodel: buildViewModel(dataset), asOf: dataset.asOf, policy: { keyAccountWan: dataset.policy.keyAccountWan },
});
const codes = dataset.customers.map((c) => c.code).sort();
const about = (event) => signals.filter((s) => s.salesId === codes.indexOf(manifest.events[event].customerCode));

test("synthetic seed 7: cliff list is short and credible, the stopped key account is caught", () => {
  const cliffs = signals.filter((s) => s.kind === "cliff");
  const share = cliffs.length / dataset.customers.length;
  assert.ok(share >= 0.005 && share <= 0.035, `cliff share ${(share * 100).toFixed(1)}%`);
  for (const s of signals) {
    const m = /惯常 (\d+) 天/.exec(s.reason);
    if (m) assert.ok(+m[1] >= 3, s.reason);
  }
  const stop = about("keyAccountStop").find((s) => s.kind === "cliff");
  assert.ok(stop, "key account silent for 40 days");
  assert.equal(stop.severity, 3);
  assert.match(stop.reason, /已 40 天未出库/);
});

test("synthetic seed 7: a dealer far beyond its rhythm but outside the key set still gets a card", () => {
  const card = about("dealerLate");
  assert.equal(card.length, 1);
  assert.equal(card[0].kind, "replenish");
  assert.equal(card[0].severity, 3);
  assert.match(card[0].reason, /已 90 天未出库，超过到期线（1\.5 倍）\d+ 天，已严重超期/);
});

test("synthetic seed 7: a steady ~40% decline over two quarters is caught", () => {
  const card = about("decline").find((s) => s.kind === "cliff");
  assert.ok(card);
  assert.match(card.reason, /近两个季度出库 [\d.]+、[\d.]+ 万元，较再前一季度 [\d.]+ 万元 −\d+%、−\d+%/);
});
