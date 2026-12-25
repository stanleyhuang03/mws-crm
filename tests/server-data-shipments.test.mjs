import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deriveFromShipments, buildShipments, elapsedShare, historyCoverage } from "../server/data/shipments.mjs";
import { fixtureTables } from "../server/data/sources/fixture.mjs";
import { assemble } from "../server/data/service.mjs";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const input = {
  fixtures: await json("../demo/fixtures.json"),
  masterdata: await json("../demo/masterdata.json"),
  directory: await json("../demo/staff-directory.json"),
};

const metric = (customerCode) => ({ customerCode, monthNow: 99, quarterNow: 99, monthPrior: 99, quarterPrior: 99 });
function dataset(asOf, shipments, codes = ["A", "B", "C"]) {
  return {
    asOf,
    dataQuality: { priorYear: false },
    customers: codes.map((code) => ({ code, priorYearNetWan: 999, isNew: false })),
    customerMetrics: codes.map(metric),
    shipments: shipments.map(([customerCode, month, amount, productCode = "M01"]) => ({ customerCode, productCode, month, amount, orders: 1 })),
  };
}
const figures = (d, code) => {
  const m = d.customerMetrics.find((x) => x.customerCode === code);
  const c = d.customers.find((x) => x.code === code);
  return { now: [m.monthNow, m.quarterNow], old: [m.monthPrior, m.quarterPrior], priorYearWan: c.priorYearNetWan, isNew: c.isNew };
};

test("shipments: month, quarter, prior-year periods and prior calendar year", () => {
  const d = deriveFromShipments(dataset("2026-12-15", [
    ["A", "2026-12", 10], ["A", "2026-11", 5], ["A", "2026-10", 3],
    ["A", "2025-12", 7], ["A", "2025-11", 2], ["A", "2025-10", 1], ["A", "2025-09", 100],
    ["A", "2025-01", 4], ["A", "2024-12", 50],
    ["C", "2026-03", 8, "M07"], // catalog-only product still counts as revenue
  ]));
  assert.deepEqual(figures(d, "A"), { now: [10, 18], old: [3.387, 6.387], priorYearWan: 11.4, isNew: false });
  assert.deepEqual(figures(d, "B"), { now: [0, 0], old: [0, 0], priorYearWan: 0, isNew: false }, "no shipments: never bought, so not a new customer");
  assert.deepEqual(figures(d, "C"), { now: [0, 0], old: [0, 0], priorYearWan: 0, isNew: true }, "first bought this year");
  assert.equal(d.dataQuality.priorYear, true);
  assert.deepEqual(
    [d.dataQuality.priorYearQuarter, d.dataQuality.priorCalendarYear, d.dataQuality.historyFrom],
    [true, true, "2024-12"],
  );
  assert.equal(d.dataQuality.baseline, "prorated");
  assert.equal(d.customerMetrics[0].ageDays, undefined, "no order date: age stays absent");
});

test("shipments: year boundary and leap day", () => {
  const jan = deriveFromShipments(dataset("2027-01-05", [
    ["A", "2027-01", 4], ["A", "2026-12", 9], ["A", "2026-01", 3], ["A", "2026-06", 20], ["A", "2025-12", 1],
  ]));
  assert.deepEqual(figures(jan, "A"), { now: [4, 4], old: [0.484, 0.484], priorYearWan: 3.2, isNew: false });
  const leap = deriveFromShipments(dataset("2024-02-29", [
    ["A", "2024-02", 2], ["A", "2024-01", 1], ["A", "2023-02", 5], ["A", "2023-01", 6], ["A", "2023-03", 7], ["A", "2022-12", 1],
  ]));
  assert.deepEqual(figures(leap, "A"), { now: [2, 3], old: [5, 11], priorYearWan: 1.8, isNew: false });
});

test("shipments: no shipment older than 12 months means no baseline", () => {
  const d = deriveFromShipments(dataset("2026-12-15", [["A", "2026-01", 5], ["A", "2026-12", 3], ["B", "2026-12", 2]]));
  assert.equal(d.dataQuality.priorYear, false);
  // Nothing is known about last year: no amount (not 0) and nobody is "new".
  assert.deepEqual(figures(d, "A"), { now: [3, 3], old: [0, 0], priorYearWan: undefined, isNew: false });
  assert.deepEqual(figures(d, "B").old, [0, 0]);
  assert.deepEqual(
    [d.dataQuality.priorYearQuarter, d.dataQuality.priorCalendarYear, d.dataQuality.historyFrom],
    [false, false, "2026-01"],
  );
  const edge = deriveFromShipments(dataset("2026-12-15", [["A", "2025-12", 3]]));
  assert.equal(edge.dataQuality.priorYear, true, "exactly 12 months back is a baseline");
});

// Regression: one shipment at or before the baseline month used to switch the
// baseline on for the month, the quarter and the prior calendar year at once.
// With history from 2025-11 the quarter was compared with two of its three
// prior-year months, and "last year's net amount" held two months.
test("shipments: a baseline counts only when history covers the whole comparison period", () => {
  const rows = (from) =>
    ["2025-01", "2025-06", "2025-09", "2025-10", "2025-11", "2025-12", "2026-10", "2026-11", "2026-12"]
      .filter((m) => m >= from).map((m) => ["A", m, 31]);
  const at = (from) => {
    const d = deriveFromShipments(dataset("2026-12-15", rows(from)));
    return { q: d.dataQuality, ...figures(d, "A") };
  };
  const full = at("2025-01");
  assert.deepEqual(full.old, [15, 77], "31 × 15/31, and Oct + Nov + 15/31 of Dec");
  assert.equal(full.priorYearWan, 18.6);
  assert.deepEqual([full.q.priorYear, full.q.priorYearQuarter, full.q.priorCalendarYear], [true, true, true]);

  // History begins in the quarter's first month last year: month and quarter hold, the year does not.
  const fromOctober = at("2025-10");
  assert.deepEqual(fromOctober.old, [15, 77]);
  assert.equal(fromOctober.priorYearWan, undefined, "three months are not last year's net amount");
  assert.equal(fromOctober.isNew, false);
  assert.deepEqual([fromOctober.q.priorYear, fromOctober.q.priorYearQuarter, fromOctober.q.priorCalendarYear], [true, true, false]);

  // History begins part-way through last year's quarter: the old code gave [15, 46] here.
  for (const from of ["2025-11", "2025-12"]) {
    const cut = at(from);
    assert.deepEqual(cut.old, [15, 0], from + ": the month baseline is whole, the quarter baseline is not");
    assert.deepEqual([cut.q.priorYear, cut.q.priorYearQuarter, cut.q.priorCalendarYear], [true, false, false], from);
    assert.equal(cut.q.historyFrom, from);
    assert.equal(cut.priorYearWan, undefined);
  }

  // About five months of history (the pilot): nothing to compare with.
  const pilot = at("2026-08");
  assert.deepEqual(pilot.old, [0, 0]);
  assert.deepEqual([pilot.q.priorYear, pilot.q.priorYearQuarter, pilot.q.priorCalendarYear], [false, false, false]);
  assert.equal(pilot.isNew, false, "short history must not turn every customer into a new customer");
});

// Regression: a book that starts in August must not change its story overnight
// on 1 January. The old rule made everyone new on 31 Dec and nobody new on
// 1 Jan, and "last year" became the five months that happen to exist.
test("shipments: the turn of the year does not create a prior year out of a partial one", () => {
  const book = [["A", "2026-08", 300], ["A", "2026-11", 300], ["A", "2026-12", 500], ["B", "2026-12", 40]];
  const at = (asOf, extra = []) => {
    const d = deriveFromShipments(dataset(asOf, [...book, ...extra]));
    return { q: d.dataQuality, a: figures(d, "A"), b: figures(d, "B") };
  };
  const before = at("2026-12-31");
  const after = at("2027-01-01", [["A", "2027-01", 10]]);
  for (const x of [before, after]) {
    assert.deepEqual([x.q.priorYear, x.q.priorYearQuarter, x.q.priorCalendarYear, x.q.historyFrom], [false, false, false, "2026-08"]);
    assert.deepEqual([x.a.priorYearWan, x.a.isNew, x.b.priorYearWan, x.b.isNew], [undefined, false, undefined, false]);
    assert.deepEqual(x.a.old, [0, 0]);
  }
  // 2026 becomes a whole "last year" only for a book that starts by January 2026.
  const whole = at("2027-01-01", [["A", "2026-01", 60], ["A", "2027-01", 10]]);
  assert.equal(whole.q.priorCalendarYear, true);
  assert.equal(whole.a.priorYearWan, 116);
  assert.equal(whole.b.isNew, false, "B first bought in 2026: not new in 2027");
});

test("shipments: coverage flags at period boundaries", () => {
  const ix = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
  // First month of a quarter: month and quarter need the same month.
  assert.deepEqual(historyCoverage(ix("2025-10"), "2026-10-20"), { month: true, quarter: true, year: false });
  // January: last year's January covers the month, the quarter and the calendar year.
  assert.deepEqual(historyCoverage(ix("2026-01"), "2027-01-05"), { month: true, quarter: true, year: true });
  assert.deepEqual(historyCoverage(ix("2026-02"), "2027-03-31"), { month: true, quarter: false, year: false });
  assert.deepEqual(historyCoverage(Infinity, "2026-12-15"), { month: false, quarter: false, year: false });
});

test("shipments: a supplied prior-year amount is not kept when history cannot support it", () => {
  const d = deriveFromShipments(dataset("2026-12-15", [["A", "2026-08", 5], ["A", "2026-12", 3]]));
  assert.equal(Object.hasOwn(d.customers[0], "priorYearNetWan"), false, "the synced 999 must not survive");
  assert.equal(Object.hasOwn(d.dataQuality, "historyFrom"), true);
  const empty = deriveFromShipments(dataset("2026-12-15", []));
  assert.equal(Object.hasOwn(empty.dataQuality, "historyFrom"), false, "no shipments: no start month");
});

test("shipments: absent table leaves supplied figures alone", () => {
  const d = { ...dataset("2026-12-15", []), shipments: null };
  assert.equal(deriveFromShipments(d), d);
});

test("shipments: end to end through validation and the view-model", () => {
  const raw = fixtureTables(structuredClone(input));
  raw.tables.shipments = [
    { customerCode: "K0000", productCode: "M01", month: "2026-12", amount: 30, orders: 2, lastOrderDate: "2026-12-10" },
    { customerCode: "K0000", productCode: "M02", month: "2025-12", amount: 20, orders: 1 },
    { customerCode: "K0000", productCode: "M02", month: "2025-01", amount: 5, orders: 1 }, // history covers all of last year
    { customerCode: "K0001", productCode: "M01", month: "2027-01", amount: 1, orders: 1 }, // after asOf
    { customerCode: "K0001", productCode: "M99", month: "2026-01", amount: 1, orders: 1 },
  ];
  const { report, vm } = assemble(raw);
  assert.deepEqual(report.errors.map((e) => [e.table, e.field, e.reason]), [
    ["shipments", "month", "月份晚于数据日期"],
    ["shipments", "productCode", "产品不存在"],
  ]);
  assert.deepEqual(vm.sales[0].now, [30, 30]);
  assert.deepEqual(vm.sales[0].old, [9.677, 9.677], "20 × 15/31");
  assert.equal(vm.meta.dataQuality.baseline, "prorated");
  assert.equal(vm.sales[0].priorYearWan, 2.5);
  assert.deepEqual(
    [vm.meta.dataQuality.priorYearQuarter, vm.meta.dataQuality.priorCalendarYear, vm.meta.dataQuality.historyFrom],
    [true, true, "2025-01"],
  );
  assert.deepEqual(vm.sales[1].now, [0, 0]);
  assert.equal(vm.meta.dataQuality.priorYear, true);
});

test("shipments: ~150k rows for 1,400 customers derive in linear time", () => {
  const codes = Array.from({ length: 1400 }, (_, i) => "K" + String(i).padStart(5, "0"));
  const rows = [];
  for (const code of codes)
    for (let m = 0; m < 36; m++)
      for (const p of ["M01", "M02", "M03"]) {
        const y = 2024 + Math.floor(m / 12);
        rows.push([code, `${y}-${String((m % 12) + 1).padStart(2, "0")}`, 1, p]);
      }
  assert.ok(rows.length >= 150_000);
  const d = dataset("2026-12-15", rows, codes);
  const t = performance.now();
  const out = deriveFromShipments(d);
  const ms = performance.now() - t;
  assert.deepEqual(figures(out, codes[0]), { now: [3, 9], old: [1.452, 7.452], priorYearWan: 3.6, isNew: false });
  assert.ok(ms < 1000, `took ${ms.toFixed(0)} ms`);
});

test("shipments: the prior-year baseline is prorated to the elapsed share of the month (折算口径)", () => {
  assert.equal(elapsedShare("2026-12-15"), 15 / 31);
  assert.equal(elapsedShare("2026-12-31"), 1, "last day: full month");
  assert.equal(elapsedShare("2024-02-29"), 1, "leap day vs 28 Feb: full month");
  assert.equal(elapsedShare("2025-02-28"), 1, "28 Feb after a leap year: full month");
  assert.equal(elapsedShare("2024-02-28"), 1, "28 of 28 prior-year days elapsed");
  assert.equal(elapsedShare("2025-03-10"), 10 / 31);
  // Mid-quarter: October and November of the prior year count whole, December by 15/31.
  const d = deriveFromShipments(dataset("2026-12-15", [["A", "2025-10", 31], ["A", "2025-11", 30], ["A", "2025-12", 62]]));
  assert.deepEqual(figures(d, "A").old, [30, 91]);
  const end = deriveFromShipments(dataset("2026-12-31", [["A", "2025-10", 31], ["A", "2025-12", 62]]));
  assert.deepEqual(figures(end, "A").old, [62, 93]);
});

test("shipments: metrics are synthesized per customer, with order age and main product", () => {
  const d = {
    ...dataset("2026-12-15", []),
    customerMetrics: [],
    products: [{ code: "M01", reported: true }, { code: "M02", reported: true }, { code: "M07", reported: false }],
    customers: [{ code: "A", productCode: undefined }, { code: "B", productCode: "M01" }, { code: "C" }],
    shipments: [
      { customerCode: "A", productCode: "M01", month: "2026-02", amount: 5, orders: 1, lastOrderDate: "2026-02-03" },
      { customerCode: "A", productCode: "M02", month: "2026-11", amount: 8, orders: 2, lastOrderDate: "2026-11-20" },
      { customerCode: "A", productCode: "M07", month: "2026-12", amount: 50, orders: 1, lastOrderDate: "2026-12-05" },
      { customerCode: "A", productCode: "M01", month: "2025-11", amount: 99, orders: 1 },
      { customerCode: "B", productCode: "M02", month: "2026-12", amount: 1, orders: 1 },
    ],
  };
  const out = deriveFromShipments(d);
  assert.deepEqual(out.customerMetrics.map((m) => m.customerCode), ["A", "B", "C"]);
  const [a, b, c] = out.customerMetrics;
  assert.equal(a.ageDays, 10, "days since the latest order");
  assert.equal(b.ageDays, undefined, "no order date: absent, not guessed");
  assert.deepEqual([c.monthNow, c.quarterNow, c.monthPrior, c.quarterPrior], [0, 0, 0, 0]);
  assert.equal(out.customers[0].productCode, "M02", "top reported product of the last 12 months");
  assert.equal(out.customers[1].productCode, "M01", "a supplied product is kept");
  assert.equal("productCode" in out.customers[2], false);
});

const order = (id, date, customerCode, status = "已审核") => ({ id, date, customerCode, status });
const line = (orderId, productCode, amount) => ({ orderId, productCode, amount });

test("orders → shipments: join on 订单内码, group by customer × product × month, convert to 千元", () => {
  const { rows, errors, stats } = buildShipments(
    [
      order("1", "2026-12-03", "K1"), order("2", "2026-12-20", "K1"), order("3", "2026-11-30", "K1"),
      order("4", "2026-12-04", "K1", "已取消"), order("5", "2026-12-04", "K2", "待审核"),
      order("6", "2026-12-04", "K2"), order("6", "2026-12-05", "K2"), order("7", "2026-12-06", "K3", undefined),
    ],
    [
      line("1", "P1", 1000), line("1", "P1", 500), line("2", "P1", 2500), line("1", "P2", 100),
      line("3", "P1", 4000), line("4", "P1", 9e9), line("5", "P1", 9e9), line("6", "P1", 1), line("8", "P1", 1),
      line("7", "P1", 2000), line("7", "", 1), line("7", "P1", Number.NaN),
    ],
  );
  assert.deepEqual(rows, [
    { customerCode: "K1", productCode: "P1", month: "2026-11", lastOrderDate: "2026-11-30", amount: 4, orders: 1 },
    { customerCode: "K1", productCode: "P1", month: "2026-12", lastOrderDate: "2026-12-20", amount: 4, orders: 2 },
    { customerCode: "K1", productCode: "P2", month: "2026-12", lastOrderDate: "2026-12-03", amount: 0.1, orders: 1 },
    { customerCode: "K3", productCode: "P1", month: "2026-12", lastOrderDate: "2026-12-06", amount: 2, orders: 1 },
  ]);
  assert.deepEqual(errors.map((e) => [e.table, e.field, e.reason]), [
    ["orders", "id", "订单内码重复"],
    ["orders", "id", "订单内码重复"],
    ["orderLines", "orderId", "订单不存在或已排除"],
    ["orderLines", "orderId", "订单不存在或已排除"],
    ["orderLines", "productCode", "必填"],
    ["orderLines", "amount", "应为数字"],
  ]);
  assert.deepEqual(stats, { orders: 8, ordersUsed: 4, ordersSkipped: 2, lines: 12, linesUsed: 6, linesExcluded: 4 });
  assert.equal(buildShipments([order("1", "2026-12-01", "K")], [line("1", "P", 2)], { unit: "万元" }).rows[0].amount, 20);
  assert.equal(buildShipments([order("1", "2026-12-01", "K", "已取消")], [line("1", "P", 2)], { excludeStatuses: [] }).rows[0].orders, 1);
  assert.throws(() => buildShipments([], [], { unit: "美元" }), /unit/);
});

test("orders → shipments: 3 years of order lines aggregate in linear time", () => {
  const orders = [];
  const lines = [];
  for (let i = 0; i < 24_000; i++) {
    const m = i % 36;
    const date = `${2024 + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`;
    orders.push(order(String(i), date, "K" + (i % 1400), i % 50 === 0 ? "已取消" : "已审核"));
    for (let k = 0; k < 3; k++) lines.push(line(String(i), "P" + ((i + k) % 40), 1000));
  }
  const t = performance.now();
  const { rows, errors, stats } = buildShipments(orders, lines);
  const ms = performance.now() - t;
  assert.equal(errors.length, 0);
  assert.equal(stats.linesUsed, 72_000 - 3 * 480);
  assert.equal(Math.round(rows.reduce((s, r) => s + r.amount, 0)), stats.linesUsed);
  assert.ok(ms < 1500, `took ${ms.toFixed(0)} ms`);
});
