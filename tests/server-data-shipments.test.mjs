import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deriveFromShipments } from "../server/data/shipments.mjs";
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
  assert.deepEqual(figures(d, "A"), { now: [10, 18], old: [7, 10], priorYearWan: 11.4, isNew: false });
  assert.deepEqual(figures(d, "B"), { now: [0, 0], old: [0, 0], priorYearWan: 0, isNew: true }, "no shipments");
  assert.deepEqual(figures(d, "C"), { now: [0, 0], old: [0, 0], priorYearWan: 0, isNew: true }, "first bought this year");
  assert.equal(d.dataQuality.priorYear, true);
  assert.equal(d.customerMetrics[0].ageDays, undefined, "other metrics untouched");
});

test("shipments: year boundary and leap day", () => {
  const jan = deriveFromShipments(dataset("2027-01-05", [
    ["A", "2027-01", 4], ["A", "2026-12", 9], ["A", "2026-01", 3], ["A", "2026-06", 20], ["A", "2025-12", 1],
  ]));
  assert.deepEqual(figures(jan, "A"), { now: [4, 4], old: [3, 3], priorYearWan: 3.2, isNew: false });
  const leap = deriveFromShipments(dataset("2024-02-29", [
    ["A", "2024-02", 2], ["A", "2024-01", 1], ["A", "2023-02", 5], ["A", "2023-01", 6], ["A", "2023-03", 7], ["A", "2022-12", 1],
  ]));
  assert.deepEqual(figures(leap, "A"), { now: [2, 3], old: [5, 11], priorYearWan: 1.8, isNew: false });
});

test("shipments: no shipment older than 12 months means no baseline", () => {
  const d = deriveFromShipments(dataset("2026-12-15", [["A", "2026-01", 5], ["A", "2026-12", 3], ["B", "2026-12", 2]]));
  assert.equal(d.dataQuality.priorYear, false);
  assert.deepEqual(figures(d, "A"), { now: [3, 3], old: [0, 0], priorYearWan: 0, isNew: true });
  assert.deepEqual(figures(d, "B").old, [0, 0]);
  const edge = deriveFromShipments(dataset("2026-12-15", [["A", "2025-12", 3]]));
  assert.equal(edge.dataQuality.priorYear, true, "exactly 12 months back is a baseline");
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
    { customerCode: "K0001", productCode: "M01", month: "2027-01", amount: 1, orders: 1 }, // after asOf
    { customerCode: "K0001", productCode: "M99", month: "2026-01", amount: 1, orders: 1 },
  ];
  const { report, vm } = assemble(raw);
  assert.deepEqual(report.errors.map((e) => [e.table, e.field, e.reason]), [
    ["shipments", "month", "月份晚于数据日期"],
    ["shipments", "productCode", "产品不存在"],
  ]);
  assert.deepEqual(vm.sales[0].now, [30, 30]);
  assert.deepEqual(vm.sales[0].old, [20, 20]);
  assert.equal(vm.sales[0].priorYearWan, 2);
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
  assert.deepEqual(figures(out, codes[0]), { now: [3, 9], old: [3, 9], priorYearWan: 3.6, isNew: false });
  assert.ok(ms < 1000, `took ${ms.toFixed(0)} ms`);
});
