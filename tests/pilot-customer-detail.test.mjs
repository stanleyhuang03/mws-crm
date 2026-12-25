// 客户详情的默认主体：只用出库（或订单）月汇总。全部为虚构数据。
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOrderBooks } from "../server/data/orderbook.mjs";
import { SHAPES } from "../server/data/viewmodel.mjs";
import { computeSignals } from "../server/data/signals.mjs";
import { pilotService, renderStaff } from "./support/pilot-shape.mjs";

const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/\s+/g, " ");
const ship = (customerCode, productCode, month, amount, lastOrderDate, orders = 1) =>
  ({ customerCode, productCode, month, amount, orders, lastOrderDate });
const base = {
  asOf: "2026-12-25",
  policy: {},
  products: [{ code: "P1", name: "甲料" }, { code: "P2", name: "乙料" }, { code: "P3", name: "丙料" }],
  customers: [{ code: "C1" }, { code: "C2" }, { code: "C3" }],
};

test("出库簿：最近一次、近 6 个月按产品、常月、停购，都是源数据的日期、合计和中位数", () => {
  const shipments = [
    // C1：甲料每月买；乙料 5、6、7 月买过后停了；丙料只在 2 月买过一次（一次性，不算停购）
    ...["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]
      .map((m, i) => ship("C1", "P1", m, 10 + i, m + "-15")),
    ship("C1", "P1", "2026-12", 8, "2026-12-20"),
    ship("C1", "P2", "2026-05", 4, "2026-05-10"),
    ship("C1", "P2", "2026-06", 6, "2026-06-10"),
    ship("C1", "P2", "2026-07", 5, "2026-07-10"),
    ship("C1", "P3", "2026-02", 9, "2026-02-03"),
    ship("C2", "P1", "2026-11", 3, "2026-11-30"),
    ship("C1", "P1", "2027-01", 99, "2027-01-02"), // 晚于数据日期：忽略
  ];
  const books = buildOrderBooks({ ...base, shipments });
  const b = books.get("C1");
  assert.deepEqual(b.months, ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
  assert.equal(b.lastDate, "2026-12-20");
  assert.deepEqual(b.rows, [
    { name: "甲料", amounts: [16, 17, 18, 19, 20, 8] },
    { name: "乙料", amounts: [5, 0, 0, 0, 0, 0] },
  ]);
  assert.deepEqual(b.totals, [21, 17, 18, 19, 20, 8]);
  // 常月：2026-01 至 11 月共 11 个完整月（2025-12 之前没有数据），月合计的中位数。
  assert.deepEqual(b.usual, { amount: 18, months: 11 });
  assert.deepEqual(b.stopped, [{ name: "乙料", lastMonth: "2026-07", months: 3, amount: 5 }]);
  assert.ok(Number.isInteger(b.rhythmDays) && b.rhythmOrders === 12);
  // 整户都停了（近 3 个月没有任何出库）：不逐个产品列停购。
  const quiet = buildOrderBooks({ ...base, shipments: shipments.filter((s) => s.month <= "2026-09") }).get("C1");
  assert.equal(quiet.stopped, undefined);
  assert.equal(quiet.lastDate, "2026-09-15");
  // 只有一个完整月的客户不给常月，也不给节奏。
  const c2 = books.get("C2");
  assert.equal(c2.usual, undefined);
  assert.equal(c2.rhythmDays, undefined);
  assert.deepEqual(c2.rows, [{ name: "甲料", amounts: [0, 0, 0, 0, 3, 0] }]);
  // 数据范围内没有出库的客户：有月份、没有产品行。
  assert.deepEqual(books.get("C3"), { months: b.months, rows: [], totals: [0, 0, 0, 0, 0, 0] });
});

test("出库簿：账套只有 3 个月时只列 3 个月，更早的月份是未知而不是零", () => {
  const shipments = [
    ship("C1", "P1", "2026-10", 5, "2026-10-08"), ship("C1", "P1", "2026-11", 7, "2026-11-08"),
    ship("C1", "P1", "2026-12", 2, "2026-12-08"),
  ];
  const b = buildOrderBooks({ ...base, shipments }).get("C1");
  assert.deepEqual(b.months, ["2026-10", "2026-11", "2026-12"]);
  assert.equal(b.usual, undefined); // 两个完整月不足以称「常月」
  assert.equal(buildOrderBooks({ ...base, shipments: [] }).size, 0);
  assert.equal(buildOrderBooks({ ...base, shipments: null }).size, 0);
});

test("出库簿：超过 6 个产品时其余合并为一行，合计不丢", () => {
  const products = Array.from({ length: 9 }, (_, i) => ({ code: "Q" + i, name: "品" + i }));
  const shipments = products.map((p, i) => ship("C1", p.code, "2026-12", 9 - i, "2026-12-01"));
  const b = buildOrderBooks({ ...base, products, shipments }).get("C1");
  assert.equal(b.rows.length, 6);
  assert.deepEqual(b.rest, { count: 3, amounts: [3 + 2 + 1] });
  assert.deepEqual(b.totals, [45]);
});

test("白名单：orderBook 逐层列名，不含成本、利润、毛利、价格和数量", () => {
  const names = [];
  (function walk(s) {
    names.push(...s.fields);
    Object.values(s.nested).forEach(walk);
  })(SHAPES.sales.nested.orderBook);
  assert.deepEqual(names.sort(), [
    "amount", "amount", "amounts", "amounts", "count", "lastDate", "lastMonth", "months", "months", "months",
    "name", "name", "rest", "rhythmDays", "rhythmOrders", "rows", "stopped", "totals", "usual",
  ]);
  for (const n of names) assert.doesNotMatch(n, /cost|profit|margin|price|成本|利润|毛利/i);
});

const pilot = await pilotService();

test("范围：出库簿随客户行裁剪，业务员只拿到本人客户的", async () => {
  const lead = await pilot.service.snapshot(await pilot.principalOf(2));
  const rep = await pilot.service.snapshot(await pilot.principalOf(0));
  const rd = await pilot.service.snapshot(await pilot.principalOf(3));
  assert.ok(lead.sales.every((r) => r.orderBook));
  assert.ok(rep.sales.length > 0 && rep.sales.length < lead.sales.length);
  assert.ok(rep.sales.every((r) => r.p === rep.person && r.orderBook));
  assert.equal(rd.sales.length, 0);
  const keys = new Set();
  JSON.stringify(rep.sales, (k, v) => (keys.add(k), v));
  for (const k of keys) assert.doesNotMatch(k, /cost|profit|margin|成本|利润|毛利/i);
  // 最近一次与客户行的 age 同源。
  for (const r of rep.sales.filter((x) => x.orderBook.lastDate))
    assert.equal(r.age, Math.round((Date.parse(rep.meta.asOf) - Date.parse(r.orderBook.lastDate)) / 86400000));
});

test("节奏与首页提示同一口径：详情页的惯常天数等于提示里的「惯常 N 天」", async () => {
  const lead = await pilot.service.snapshot(await pilot.principalOf(2));
  const cited = lead.signals.map((s) => [s.salesId, /惯常 (\d+) 天/.exec(s.reason)?.[1]]).filter(([, d]) => d);
  assert.ok(cited.length > 0);
  for (const [id, days] of cited) assert.equal(lead.sales.find((r) => r.id === id).orderBook.rhythmDays, Number(days));
  assert.equal(typeof computeSignals, "function");
});

test("界面：业务员打开客户详情，看到最近一次、节奏、本月与常月、按产品的月表，并标明来源和日期", async () => {
  const snap = await pilot.service.snapshot(await pilot.principalOf(0));
  const { app, html } = await renderStaff(snap);
  const r = snap.sales.filter((x) => x.orderBook.rows.length && x.orderBook.usual && x.orderBook.rhythmDays)
    .sort((a, b) => b.orderBook.rows.length - a.orderBook.rows.length)[0];
  app.openPage("plans", r.ch === 1 ? 1 : 2, r.id);
  const page = text(html());
  assert.ok(page.includes(r.client));
  assert.match(page, /最近下单 \d+ 月 \d+ 日 (距今 \d+ 天|今天)/);
  assert.match(page, new RegExp("惯常节奏 约 " + r.orderBook.rhythmDays + " 天一单 推算"));
  assert.match(page, /本月至今 [\d.]+ 万 常月 [\d.]+ 万/);
  assert.match(page, /时间进度 [\d.]+%/);
  assert.match(page, new RegExp("近 " + r.orderBook.months.length + " 个月订单 · 按产品"));
  assert.ok(page.includes("万元 · 金蝶销售订单 · 截至 " + snap.meta.asOf));
  assert.ok(page.includes(r.orderBook.rows[0].name));
  assert.match(page, /数据自 \d+ 年 \d+ 月起，更早的月份没有记录/);
  assert.doesNotMatch(page, /undefined|NaN|无基期|请补充|请填写/);
});

test("界面：净出库口径改用出库的说法；没有出库的客户只有一句话", async () => {
  const snap = await pilot.service.snapshot(await pilot.principalOf(2));
  const quiet = snap.sales.find((r) => !r.orderBook.rows.length);
  const busy = snap.sales.find((r) => r.orderBook.rows.length > 1);
  const net = await renderStaff({ ...snap, meta: { ...snap.meta, amountBasis: "net-shipments" } });
  net.app.detail(busy);
  const page = text(net.html());
  assert.match(page, /近 \d 个月出库 · 按产品/);
  assert.ok(page.includes("金蝶出库 · 截至 " + snap.meta.asOf));
  assert.doesNotMatch(page, /金蝶销售订单|个月订单/);
  if (quiet) {
    net.app.detail(quiet);
    assert.match(text(net.html()), /近 \d 个月没有出库记录/);
  }
});

test("界面：买过后停购的产品单独列出，不推断原因", async () => {
  const world = await pilotService({ months: 12 });
  const snap = await world.service.snapshot(await world.principalOf(2));
  const r = snap.sales.find((x) => x.orderBook.stopped?.length);
  assert.ok(r, "模拟数据里应有停购产品");
  assert.equal(r.orderBook.months.length, 6);
  const { app, html } = await renderStaff(snap);
  app.detail(r);
  const page = text(html());
  assert.match(page, /买过后停购/);
  assert.ok(page.includes(r.orderBook.stopped[0].name));
  assert.match(page, /最后一次 (\d+ 年 )?\d+ 月 · 此前买过 \d+ 个月，月均 [\d.]+ 万/);
  assert.match(page, /系统不推断原因/);
  assert.doesNotMatch(page, /数据自 \d+ 年/);
});

test("没有出库汇总的数据集（演示）：没有 orderBook，客户详情保持原样", async () => {
  const { createFixtureSource } = await import("../server/data/sources/fixture.mjs");
  const { assemble } = await import("../server/data/service.mjs");
  const vm = assemble(await createFixtureSource({ env: { CRM_ALLOW_FIXTURE: "1" } }).load()).vm;
  assert.ok(vm.sales.every((r) => !("orderBook" in r)));
});
