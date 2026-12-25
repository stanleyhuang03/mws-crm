import test from "node:test";
import assert from "node:assert/strict";
import {
  computeSignals, signalContext, cliff, replenish, sampleStall, rdReply,
  cadence, decline, quarterDecline, dayNumber, daysInMonth, monthIndex, weightedMedian, indexShipments, resolvePolicy,
} from "../server/data/signals.mjs";

// ---------------------------------------------------------------- helpers
const ISO = (day) => new Date(day * 86_400_000).toISOString().slice(0, 10);
const addDays = (iso, n) => ISO(dayNumber(iso) + n);
/** Every `step` days from `start` (inclusive) up to `end` (inclusive). */
const every = (start, step, end) => {
  const out = [];
  for (let d = dayNumber(start); d <= dayNumber(end); d += step) out.push(ISO(d));
  return out;
};
/** Individual shipment documents -> monthly Shipment aggregates (the 金蝶 sync shape). */
function monthly(customerCode, docs) {
  const rows = new Map();
  for (const { date, amount, product = "P1" } of docs) {
    const k = date.slice(0, 7) + "|" + product;
    const r = rows.get(k) ?? { customerCode, productCode: product, month: date.slice(0, 7), amount: 0, orders: 0, lastOrderDate: date };
    r.amount += amount;
    r.orders += 1;
    if (date > r.lastOrderDate) r.lastOrderDate = date;
    rows.set(k, r);
  }
  return [...rows.values()];
}
const docs = (dates, amount, product) => dates.map((date) => ({ date, amount, product }));
/** One row per month with a single order on `day`, amounts given per month "YYYY-MM". */
const months = (customerCode, amounts, day = 28, product = "P1") =>
  Object.entries(amounts).map(([month, amount]) => ({
    customerCode, productCode: product, month, amount, orders: 1, lastOrderDate: `${month}-${String(day).padStart(2, "0")}`,
  }));

const STAFF = [
  { code: "S1", name: "张三", role: 0, engineer: false },
  { code: "E1", name: "研发甲", role: null, engineer: true },
];
/** Minimal dataset + matching view-model (rows ordered by code, as buildViewModel does). */
function world({ customers, shipments = [], engagements = [], samples = [], visits = [], asOf, policy }) {
  const byCode = (a, b) => (a.code < b.code ? -1 : 1);
  const cs = customers.map((c) => ({ channel: 2, ownerCode: "S1", ...c }));
  // dataThrough = asOf: these worlds are tiny, the data is current unless a test says otherwise.
  const dataset = { asOf, dataThrough: asOf, staff: STAFF, customers: cs, shipments, engagements, samples, visits };
  const viewmodel = {
    meta: { asOf },
    sales: [...cs].sort(byCode).map((c, id) => ({ id, client: c.name, ch: c.channel })),
    portfolio: [...engagements].sort(byCode).map((e, i) => ({ id: 500 + i, type: e.type, stage: e.stage })),
    samples: [...samples].sort(byCode).map((s, i) => ({ id: 100 + i, rd: true })),
  };
  return { dataset, viewmodel, asOf, policy: policy ?? { keyAccountWan: 100, signals: {} } };
}
const NO_DECLINE = { keyAccountWan: 100, signals: { declinePct: 100 } }; // a change can never be < −100%
const kinds = (signals) => signals.map((s) => s.kind + ":" + s.salesId);

// Key account K (≈ 120 万元 per calendar year) ordering every 30 days through `last`.
const keyAccount = (last, extra = {}) => ({
  name: "大客户", code: "K", ...extra,
  docs: docs(every(addDays(last, -30 * 24), 30, last), 100),
});
function keyWorld(last, asOf, opts = {}) {
  const k = keyAccount(last, opts.customer);
  return world({ customers: [k], shipments: monthly("K", k.docs), asOf, policy: opts.policy ?? NO_DECLINE });
}

// ---------------------------------------------------------------- date math
test("date math: leap years, month lengths, year boundary", () => {
  assert.equal(daysInMonth(2028, 2), 29);
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2000, 2), 29);
  assert.equal(daysInMonth(2100, 2), 28);
  assert.equal(dayNumber("2028-03-01") - dayNumber("2028-02-28"), 2);
  assert.equal(dayNumber("2027-01-03") - dayNumber("2026-12-20"), 14);
  assert.equal(dayNumber("2026-02-29"), null);
  assert.equal(dayNumber("garbage"), null);
  assert.equal(monthIndex("2027-01") - monthIndex("2026-12"), 1);
  assert.equal(monthIndex("2026-13"), null);
  assert.equal(weightedMedian([[10, 1], [20, 1]]), 15);
  assert.equal(weightedMedian([[10, 3], [20, 1]]), 10);
});

test("cadence: evenly spaced orders give the exact interval even with two orders in one month", () => {
  const rows = monthly("K", docs(every("2026-01-01", 30, "2026-12-27"), 10));
  const ctxIdx = indexShipments(rows, dayNumber("2026-12-31"), monthIndex("2026-12"));
  const c = cadence(ctxIdx.get("K").months, dayNumber("2026-12-31"), 3);
  assert.equal(c.median, 30);
  assert.equal(c.daysSince, 4);
});

// ---------------------------------------------------------------- cliff (a)
test("cliff (a): fires only when days since last shipment > lateRatio × median", () => {
  const last = "2026-10-20";
  assert.deepEqual(computeSignals(keyWorld(last, addDays(last, 45))), []); // 45 = 1.5 × 30: not yet
  const out = computeSignals(keyWorld(last, addDays(last, 46)));
  assert.deepEqual(kinds(out), ["cliff:0"]);
  assert.equal(out[0].severity, 3, "key account + late = act today");
  assert.match(out[0].reason, /惯常 30 天补货，已 46 天未出库/);
  assert.match(out[0].reason, /去年出库 \d+(\.\d)? 万元/);
  assert.match(out[0].source, /^金蝶出库 · 数据截至 2026-12-05$/);
  assert.equal(out[0].id, "cliff:0");
  assert.equal(out[0].flow, "拜访记录");
});

test("cliff (a): insufficient history -> no signal (never guess)", () => {
  const shipments = monthly("K", docs(["2025-03-01", "2025-06-01"], 700)); // 2 orders, 140 万元 in 2025
  const w = world({ customers: [{ code: "K", name: "大客户" }], shipments, asOf: "2026-01-20", policy: NO_DECLINE });
  assert.deepEqual(computeSignals(w), []);
  const w3 = world({
    customers: [{ code: "K", name: "大客户" }],
    shipments: monthly("K", docs(["2025-03-01", "2025-04-01", "2025-05-01"], 500)),
    asOf: "2025-06-20", policy: { keyAccountWan: 100, signals: { declinePct: 100 } },
  });
  // 3 orders -> cadence known (≈30 d), 50 days late, top-80% customer (no prior year) -> severity 2
  const out = computeSignals(w3);
  assert.deepEqual(kinds(out), ["cliff:0"]);
  assert.equal(out[0].severity, 2);
  assert.match(out[0].reason, /前 80% 营收客户/);
});

test("cliff: year boundary — prior calendar year and day counts cross 31 Dec", () => {
  const last = "2026-12-20";
  const out = computeSignals(keyWorld(last, "2027-02-05"));
  assert.deepEqual(kinds(out), ["cliff:0"]);
  assert.match(out[0].reason, /已 47 天未出库/);
  assert.match(out[0].reason, /重点客户（去年出库/); // 2026 is the prior year as of 2027
});

// ---------------------------------------------------------------- cliff (b)
const prior2025 = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`2025-${String(i + 1).padStart(2, "0")}`, 100]));
test("cliff (b): two consecutive monthly declines beyond declinePct; exactly −20% does not fire", () => {
  const mk = (oct, nov) =>
    world({
      customers: [{ code: "K", name: "大客户" }],
      shipments: months("K", { ...prior2025, "2026-09": 100, "2026-10": oct, "2026-11": nov }),
      asOf: "2026-11-30",
    });
  assert.deepEqual(computeSignals(mk(80, 64)), []);
  const out = computeSignals(mk(66, 48));
  assert.deepEqual(kinds(out), ["cliff:0"]);
  assert.match(out[0].reason, /近 2 个月出库环比 −34%、−27%/);
  assert.doesNotMatch(out[0].reason, /折算/, "full month: no proration note");
  assert.equal(out[0].severity, 2, "single trigger, not (a)");
  assert.deepEqual(computeSignals(mk(66, 60)), [], "only one window declined");
});

test("cliff (b): current partial month is prorated by asOf day / days in month", () => {
  const mk = (dec) =>
    world({
      customers: [{ code: "K", name: "大客户" }],
      shipments: [...months("K", { ...prior2025, "2026-10": 100, "2026-11": 75 }), ...months("K", { "2026-12": dec }, 14)],
      asOf: "2026-12-15",
    });
  assert.deepEqual(computeSignals(mk(30)), [], "30 × 31/15 = 62 -> −17%");
  const out = computeSignals(mk(25)); // 25 × 31/15 = 51.7 -> −31%
  assert.match(out[0].reason, /−25%、−31%（本月按 15\/31 天折算）/);
});

test("cliff (b): before monthToDateFromDay only complete months are compared (no month-start doubling)", () => {
  // Steady 100 a month, order on the 14th: with T−1 data nothing has shipped yet on the 1st..10th.
  const steady = (asOf, policy) =>
    world({ customers: [{ code: "K", name: "大客户" }], shipments: months("K", { ...prior2025, "2026-09": 100, "2026-10": 100, "2026-11": 100 }, 14), asOf, policy });
  for (const day of ["2026-12-01", "2026-12-05", "2026-12-10"]) assert.deepEqual(computeSignals(steady(day)), [], day);
  const old = steady("2026-12-01", { keyAccountWan: 100, signals: { monthToDateFromDay: 1, declineWindows: 1 } });
  assert.match(computeSignals(old)[0].reason, /环比 −100%（本月按 1\/31 天折算）/, "the behaviour this replaces");
  // A real two-month fall is still reported in the first days, on the two complete months.
  const falling = (asOf) =>
    world({ customers: [{ code: "K", name: "大客户" }], shipments: months("K", { ...prior2025, "2026-09": 100, "2026-10": 66, "2026-11": 48 }, 14), asOf });
  const out = computeSignals(falling("2026-12-05"));
  assert.match(out[0].reason, /近 2 个完整月出库环比 −34%、−27%。/);
  assert.doesNotMatch(out[0].reason, /折算/);
  // From the 11th the current month counts again, prorated: nothing shipped by the 11th reads −100%.
  assert.match(computeSignals(falling("2026-12-11"))[0].reason, /近 2 个月出库环比 −27%、−100%（本月按 11\/31 天折算）/);
  const d = decline(new Map([[10, { amount: 100 }], [11, { amount: 50 }], [12, { amount: 0 }]]), 12, 10, 30, 1, 20, 11);
  assert.deepEqual(d, { changes: [-0.5], fired: true, prorated: false });
});

test("cliff (b): leap-year February prorates over 29 days", () => {
  const ctx = signalContext(world({ customers: [{ code: "K", name: "K" }], asOf: "2028-02-15" }));
  assert.equal(ctx.data.dim, 29);
  const m = new Map([[monthIndex("2027-12"), { amount: 100 }], [monthIndex("2028-01"), { amount: 70 }], [monthIndex("2028-02"), { amount: 29 }]]);
  const d = decline(m, monthIndex("2028-02"), 15, 29, 2, 20);
  assert.deepEqual(d.changes.map((x) => Math.round(x * 100)), [-30, -20]); // 29 × 29/15 = 56.07 vs 70
  assert.equal(d.prorated, true);
});

test("cliff (b): missing predecessor month -> not enough history, no signal", () => {
  const w = world({ customers: [{ code: "K", name: "K" }], shipments: months("K", { ...prior2025, "2026-10": 50, "2026-11": 20 }), asOf: "2026-11-30" });
  assert.deepEqual(computeSignals(w), []); // 2026-09 is empty
});

// ---------------------------------------------------------------- cliff (c)
test("cliff (c): distinct products in trailing 3 months drop vs the 3 months before", () => {
  const base = { ...prior2025, "2026-06": 100, "2026-07": 100, "2026-08": 100, "2026-09": 100, "2026-10": 100, "2026-11": 100 };
  const rows = (recentProducts) => [
    ...months("K", base, 28, "P1"),
    ...months("K", { "2026-06": 5, "2026-07": 5, ...(recentProducts ? { "2026-10": 5 } : {}) }, 28, "P2"),
    ...months("K", { "2026-08": 5, ...(recentProducts ? { "2026-11": 5 } : {}) }, 28, "P3"),
  ];
  const mk = (r) => world({ customers: [{ code: "K", name: "K" }], shipments: rows(r), asOf: "2026-11-30" });
  assert.deepEqual(computeSignals(mk(false)).map((s) => s.reason), ["重点客户（去年出库 120 万元）：1 个常购品种近 3 个月停止出库（品种 3→1 个）。"]);
  assert.deepEqual(computeSignals(mk(true)), [], "same breadth (3 vs 3): no signal");
});

// ---------------------------------------------------------------- monitored set
test("cliff: customers outside key accounts and the top-80% set are not monitored", () => {
  const big = docs(every("2025-01-05", 10, "2026-12-01"), 400);
  const small = docs(every("2025-01-05", 30, "2026-09-01"), 5); // late, tiny, terminal
  const w = world({
    customers: [{ code: "A", name: "大" }, { code: "B", name: "小" }],
    shipments: [...monthly("A", big), ...monthly("B", small)],
    asOf: "2026-12-05", policy: NO_DECLINE,
  });
  assert.deepEqual(computeSignals(w), []);
  const ctx = signalContext({ ...w, policy: { keyAccountWan: 1, signals: { declinePct: 100 } } });
  assert.deepEqual(kinds(cliff(ctx)), ["cliff:1"], "once B is a key account it is monitored");
});

// ---------------------------------------------------------------- replenish
const dealer = (code, amount, last) => ({
  customer: { code, name: "经销商" + code, channel: 1 },
  rows: monthly(code, docs(every(addDays(last, -30 * 15), 30, last), amount)),
});
function dealerWorld(amount, last, asOf, extra = []) {
  const big = dealer("Z", 3000, asOf); // dominant account keeps D out of the top-80% set
  const d = dealer("D", amount, last);
  return world({ customers: [big.customer, d.customer, ...extra.map((x) => x.customer)], shipments: [...big.rows, ...d.rows, ...extra.flatMap((x) => x.rows)], asOf, policy: NO_DECLINE });
}

test("replenish: nothing before the due line (lateRatio × median); severity 3 beyond severeRatio", () => {
  const last = "2026-10-01";
  assert.deepEqual(computeSignals(dealerWorld(20, last, addDays(last, 31))), [], "ratio just over 1.0: a normal swing, no card");
  assert.deepEqual(computeSignals(dealerWorld(20, last, addDays(last, 45))), [], "exactly 1.5 × 30 days: not yet due");
  const out = computeSignals(dealerWorld(20, last, addDays(last, 46)));
  assert.deepEqual(out.map((s) => [s.id, s.severity]), [["replenish:0", 2]]);
  assert.match(out[0].reason, /惯常 30 天补货，已 46 天未出库，超过到期线（1\.5 倍）1 天/);
  assert.match(out[0].reason, /推算/);
  assert.equal(out[0].flow, "拜访记录");
  assert.equal(computeSignals(dealerWorld(20, last, addDays(last, 60)))[0].severity, 2, "exactly 2 × 30 days: not yet severe");
  const severe = computeSignals(dealerWorld(20, last, addDays(last, 61)));
  assert.deepEqual(severe.map((s) => [s.id, s.severity]), [["replenish:0", 3]], "not monitored for cliff: still a card");
  assert.match(severe[0].reason, /已 61 天未出库，超过到期线（1\.5 倍）16 天，已严重超期/);
  const early = dealerWorld(20, last, addDays(last, 31));
  early.policy = { keyAccountWan: 100, signals: { declinePct: 100, lateRatio: 1 } };
  assert.deepEqual(kinds(computeSignals(early)), ["replenish:0"], "the start is a policy value");
});

test("replenish: the suggested amount is the usual size of one order, not a month's volume", () => {
  // Fortnightly dealer, 12 千元 an order: two or three orders a month, 24–36 千元 a month.
  const last = "2026-11-03";
  const big = dealer("Z", 3000, "2026-11-26");
  const rows = monthly("D", docs(every("2026-01-06", 14, last), 12));
  const w = world({ customers: [big.customer, { code: "D", name: "经销商D", channel: 1 }], shipments: [...big.rows, ...rows], asOf: "2026-11-26", policy: NO_DECLINE });
  const out = computeSignals(w);
  assert.deepEqual(kinds(out), ["replenish:0"]);
  assert.equal(out[0].action, "联系经销商确认库存与补货计划；常规一单约 1.2 万元（推算）。");
  assert.match(out[0].reason, /常规一单约 1\.2 万元（推算：近 10 个有出库月份单均额的中位数）。$/);
  assert.doesNotMatch(out[0].reason + out[0].action, /建议补货|建议量/);
});

// ---------------------------------------------------------------- stock-ups before festivals and promotions
/** Dealer D on a steady rhythm, with `extra` documents; Z keeps D out of the top-80% set. */
function stockWorld(step, amount, { until, extra = [], resume, asOf, channel = 1, policy = NO_DECLINE }) {
  const usual = docs(every("2024-01-02", step, until), amount);
  const later = resume ? docs(every(resume, step, asOf), amount) : [];
  const all = [...usual, ...extra, ...later].filter((d) => d.date <= asOf);
  const big = dealer("Z", 3000, asOf);
  return world({ customers: [big.customer, { code: "D", name: "经销商D", channel }], shipments: [...big.rows, ...monthly("D", all)], asOf, policy });
}
const quietThrough = (mk, from, to) => {
  for (let d = dayNumber(from); d <= dayNumber(to); d++)
    assert.deepEqual(kinds(computeSignals(mk(ISO(d)))).filter((k) => k.endsWith(":0")), [], ISO(d));
};

test("stock-up: 3× before 春节 (29 Jan 2025 and 17 Feb 2026) keeps a fortnightly dealer quiet for five weeks", () => {
  for (const [stock, back] of [["2025-01-13", "2025-03-05"], ["2026-02-01", "2026-03-25"]]) {
    const mk = (asOf) => stockWorld(14, 12, { until: addDays(stock, -10), extra: [{ date: stock, amount: 40 }], resume: back, asOf });
    quietThrough(mk, addDays(stock, 1), addDays(back, -1));
    // Without the allowance the same history is "severely late" for weeks.
    const off = mk(addDays(stock, 30));
    off.policy = { keyAccountWan: 100, signals: { declinePct: 100, stockUpCap: 1 } };
    assert.match(computeSignals(off)[0].reason, /已 30 天未出库，超过到期线（1\.5 倍）9 天，已严重超期/);
  }
});

test("stock-up: 中秋 3× and a buy-10-get-1 double order are not late; the allowance shows on the card when it ends", () => {
  const mid = (asOf) => stockWorld(14, 12, { until: "2026-08-25", extra: [{ date: "2026-09-08", amount: 36 }], resume: "2026-10-14", asOf });
  quietThrough(mid, "2026-09-09", "2026-10-13");
  const promo = (asOf) => stockWorld(30, 25, { until: "2026-10-20", extra: [{ date: "2026-11-05", amount: 50 }], asOf });
  quietThrough(promo, "2026-11-06", "2027-01-05"); // 61 days; the line is 30 × 1.5 × 2 = 90
  // The dealer never comes back: day 91 is the first card, and it says why it waited.
  assert.deepEqual(computeSignals(promo("2027-02-03")), []);
  const out = computeSignals(promo("2027-02-04"));
  assert.deepEqual(out.map((s) => [s.id, s.severity]), [["replenish:0", 2]]);
  assert.match(out[0].reason, /已 91 天未出库，超过到期线（1\.5 倍）1 天；上一出库月进货约为常规一单的 2 倍，到期线按 2 倍放宽/);
  assert.match(out[0].action, /先核实经销商的动销和剩余库存/);
  assert.doesNotMatch(out[0].action, /建议补货/);
});

test("stock-up: ordinary variation gets no allowance, and the cap bounds how long a final big order can hide a stop", () => {
  // 1.4× the usual order is below stockUpMinRatio: the plain 21-day line applies.
  const small = (asOf) => stockWorld(14, 12, { until: "2026-08-25", extra: [{ date: "2026-09-08", amount: 17 }], asOf });
  assert.equal(computeSignals(small("2026-09-30")).length, 1);
  // A 9× order is capped at 3×: 14 × 1.5 × 3 = 63 days, card on day 64.
  const huge = (asOf, policy) => stockWorld(14, 12, { until: "2026-08-25", extra: [{ date: "2026-09-08", amount: 108 }], asOf, policy });
  assert.deepEqual(computeSignals(huge("2026-11-10")), []);
  const out = computeSignals(huge("2026-11-11"));
  assert.match(out[0].reason, /已 64 天未出库.*约为常规一单的 9 倍，到期线按 3 倍放宽/);
  const cap4 = { keyAccountWan: 100, signals: { declinePct: 100, stockUpCap: 4 } };
  assert.deepEqual(computeSignals(huge("2026-11-11", cap4)), [], "the cap is a policy value");
  // A big order next to a usual one in the same month counts the same: 12 + 36 in September.
  const mixed = (asOf) => stockWorld(14, 12, { until: "2026-09-01", extra: [{ date: "2026-09-08", amount: 36 }], asOf });
  assert.deepEqual(computeSignals(mixed("2026-10-13")), []);
  // The cliff radar's late test uses the same allowance for a key terminal.
  const key = (asOf) => world({
    customers: [{ code: "K", name: "大客户" }],
    shipments: monthly("K", [...docs(every("2024-01-02", 14, "2026-01-20"), 45), { date: "2026-02-01", amount: 150 }]),
    asOf, policy: NO_DECLINE,
  });
  assert.deepEqual(computeSignals(key("2026-03-22")), []);
  assert.match(computeSignals(key("2026-04-06"))[0].reason, /已 64 天未出库；上一出库月进货约为常规一单的 3\.3 倍，到期线按 3 倍放宽/);
});

test("calendar hook: days inside policy.calendar do not count; empty by default", () => {
  assert.deepEqual(resolvePolicy({}).calendar, []);
  assert.deepEqual(resolvePolicy({ calendar: [{ from: "x", to: "2026-10-08" }, { from: "2026-10-09", to: "2026-10-01" }, null] }).calendar, []);
  // Weekly key terminal, closed 30 Sep – 9 Oct: 20 days without a shipment against a 10.5-day line.
  const closed = (d) => d >= "2026-09-30" && d <= "2026-10-09";
  const mk = (asOf, calendar) => world({
    customers: [{ code: "K", name: "大客户" }],
    shipments: monthly("K", docs(every("2024-01-02", 7, asOf).filter((d) => !closed(d)), 25)),
    asOf, policy: { keyAccountWan: 100, signals: { declinePct: 100 }, ...(calendar && { calendar }) },
  });
  assert.equal(computeSignals(mk("2026-10-10")).length, 1, "without a calendar the holiday reads as a stop");
  const holiday = [{ from: "2026-10-01", to: "2026-10-08", label: "国庆" }];
  quietThrough((asOf) => mk(asOf, holiday), "2026-09-26", "2026-10-14");
  // A customer that stays away after the holiday is still reported, with the deduction shown.
  const gone = (asOf) => world({
    customers: [{ code: "K", name: "大客户" }],
    shipments: monthly("K", docs(every("2024-01-02", 7, "2026-09-29"), 25)),
    asOf, policy: { keyAccountWan: 100, signals: { declinePct: 100 }, calendar: holiday },
  });
  assert.match(computeSignals(gone("2026-10-19"))[0].reason, /已 12 天未出库（已扣除停发期 8 天：国庆）/);
});

test("replenish: long-tail dealers (< dealerMinAnnualWan) and terminals get no card", () => {
  const last = "2026-11-01";
  assert.deepEqual(computeSignals(dealerWorld(2, last, addDays(last, 35))), [], "≈ 2.6 万/yr < 5 万"); // 13 orders × 2 千
  const t = dealer("T", 20, last);
  t.customer.channel = 2;
  assert.deepEqual(computeSignals(dealerWorld(2, last, addDays(last, 35), [t])), []);
});

test("one card per customer: a cliff supersedes replenishment due", () => {
  const rows = [...months("D", { ...prior2025, "2026-09": 100, "2026-10": 60 }, 1), ...months("D", { "2026-11": 30 }, 1)];
  const w = world({ customers: [{ code: "D", name: "经销商D", channel: 1 }], shipments: rows, asOf: "2026-11-30" });
  const ctx = signalContext(w);
  assert.equal(replenish(ctx).length, 0, "29 days since, ~30 cadence -> not due");
  const later = { ...w, asOf: "2026-12-20", dataThrough: "2026-12-20" };
  const due = signalContext(later);
  assert.equal(replenish(due).length, 1);
  assert.equal(cliff(due).length, 1);
  assert.deepEqual(kinds(computeSignals(later)), ["cliff:0"]);
});

test("one definition of due: pages (caseRules) and the signal rules share overdueDays", async () => {
  const rules = await import("../src/caseRules.js");
  assert.equal(rules.overdueDays(21, 14, 1.5), 0, "exactly on the line is not due");
  assert.equal(rules.overdueDays(22, 14, 1.5), 1);
  assert.equal(rules.overdueDays(11, 7, 1.5), 1, "10.5-day line: day 11 is one day over");
  assert.equal(rules.overdueDays(43, 14, 1.5, 2), 1, "a stock-up factor stretches the line");
  for (const bad of [undefined, null, NaN, 0, -1]) {
    assert.equal(rules.overdueDays(30, bad, 1.5), 0, "no interval -> no judgement");
    assert.equal(rules.overdueDays(30, 14, bad), 0, "no ratio -> no judgement");
  }
  // Pages: nothing is "late" until master data supplies the ratio, then the same line applies.
  const stock = { type: 0, stock: 20, transit: 0, sold: 28, norm: 28, elapsed: 20, interval: 14, gap: 6 };
  rules.useLateRatio(undefined);
  assert.equal(rules.lateBy(40, 14), 0);
  rules.useLateRatio(1.5);
  assert.equal(rules.lateBy(22, 14), 1);
  assert.equal(rules.actionable(stock), false, "6 days past the usual interval but before the due line: not a to-do");
  assert.equal(rules.actionable({ ...stock, elapsed: 22 }), true);
  assert.equal(rules.advice({ ...stock, elapsed: 22 }), "补货已到期，先核实订货节奏");
  // The signal fires on exactly the same day.
  const last = "2026-10-01";
  for (const [days, n] of [[45, 0], [46, 1]])
    assert.equal(computeSignals(dealerWorld(20, last, addDays(last, days))).length, n);
});

test("data date: a sync that is days behind does not make every customer late; the card shows the data date", () => {
  // Fortnightly dealer D, last shipment 2026-11-24. The sync stopped on 2026-12-11; today is the 26th.
  const mk = (asOf, dataThrough) => {
    const big = dealer("Z", 3000, "2026-12-11");
    const d = { customer: { code: "D", name: "经销商D", channel: 1 }, rows: monthly("D", docs(every("2026-01-06", 14, "2026-12-01"), 20)) };
    const w = world({ customers: [big.customer, d.customer], shipments: [...big.rows, ...d.rows], asOf, policy: NO_DECLINE });
    if (dataThrough === undefined) delete w.dataset.dataThrough; else w.dataset.dataThrough = dataThrough;
    return w;
  };
  // Reported by the source: 17 days against a 21-day line, although 32 calendar days have passed.
  assert.deepEqual(computeSignals(mk("2026-12-26", "2026-12-11")), []);
  // Not reported: the latest shipment in the load (Z, 2026-12-11) is the data date.
  assert.deepEqual(computeSignals(mk("2026-12-26")), []);
  // The old behaviour, for contrast: the same data measured against today is "late".
  const today = computeSignals(mk("2026-12-26", "2026-12-26"));
  assert.match(today[0].reason, /已 32 天未出库/);
  // Once the data catches up and D really has not ordered, the card comes with the data date.
  const w = mk("2026-12-26", "2026-12-24");
  const out = computeSignals(w);
  assert.match(out[0].reason, /已 30 天未出库，超过到期线（1\.5 倍）9 天/);
  assert.equal(out[0].source, "金蝶出库 · 数据截至 2026-12-24（比今天早 2 天）");
  // A reported date after asOf is not believed: the latest shipment in the load is used instead.
  assert.deepEqual(computeSignals(mk("2026-12-26", "2027-01-05")), []);
  // The monthly comparison is prorated to the data date, not to today.
  const k = world({
    customers: [{ code: "K", name: "大客户" }],
    shipments: [...months("K", { ...prior2025, "2026-10": 100, "2026-11": 75 }), ...months("K", { "2026-12": 30 }, 10)],
    asOf: "2026-12-20",
  });
  assert.match(computeSignals(k)[0].reason, /−25%、−38%（本月按 20\/31 天折算）/, "measured against today: 30 × 31/20 = 46.5 vs 75");
  k.dataset.dataThrough = "2026-12-12";
  assert.deepEqual(computeSignals(k), [], "30 by the 12th reads +3%: no decline");
});

// ---------------------------------------------------------------- case rules
const asOf = "2026-12-15";
const caseWorld = (engagements, samples = []) =>
  world({ customers: [{ code: "C1", name: "甲" }, { code: "C2", name: "乙" }], engagements, samples, asOf });
const eng = (code, extra) => ({ code, type: 3, customerCode: "C2", stage: 2, assignee: "S1", done: false, ...extra });

test("sampleStall: stage date older than sampleStallDays -> owning rep; boundary and missing dates", () => {
  const out = computeSignals(caseWorld([
    eng("E1", { stageSince: addDays(asOf, -15) }),
    eng("E2", { stageSince: addDays(asOf, -14) }),
    eng("E3", {}), // no date field: never guess from `age`
    eng("E4", { stageSince: addDays(asOf, -40), done: true }),
    eng("E5", { stageSince: addDays(asOf, -40), type: 0 }),
    eng("E6", { updatedAt: addDays(asOf, -30) }),
  ]));
  assert.deepEqual(out.map((s) => [s.id, s.severity, s.salesId]), [["sampleStall:505", 3, 1], ["sampleStall:500", 2, 1]]);
  assert.match(out[1].reason, /第 3 阶段已停留 15 天（阈值 14 天）/);
  assert.equal(out[1].caseId, 500);
});

test("sampleStall: an agreed next date that has not passed means waiting, not stalled", () => {
  const mk = (due) => computeSignals(caseWorld([eng("E1", { stageSince: "2026-11-15", ...(due && { due }) })])); // 30 days in stage
  assert.equal(mk().length, 1, "no agreed date: 30 days > 14");
  assert.deepEqual(mk("2026-12-25"), [], "agreed for the 25th: wait");
  assert.deepEqual(mk("2026-12-15"), [], "agreed for today: still the customer's day");
  const late = mk("2026-12-12");
  assert.deepEqual(late.map((s) => [s.id, s.severity]), [["sampleStall:500", 3]]);
  assert.equal(late[0].reason, "第 3 阶段已停留 30 天（阈值 14 天），约定的下一步日期 2026-12-12 已过 3 天。");
  assert.equal(mk("不是日期").length, 1, "an unreadable date is ignored, the rule falls back to the stage clock");
});

test("rdReply: case waiting on R&D > rdReplyDays -> R&D, not sampleStall", () => {
  const out = computeSignals(caseWorld(
    [eng("E1", { assignee: "E1", stageSince: addDays(asOf, -20) })],
    [
      { code: "X1", customerCode: "C1", engineerCode: "E1", rdSince: addDays(asOf, -8), done: false, won: false },
      { code: "X2", customerCode: "C1", engineerCode: "E1", rdSince: addDays(asOf, -7), done: false, won: false },
      { code: "X3", customerCode: "C1", engineerCode: "E1", rdSince: addDays(asOf, -30), done: false, won: true },
    ],
  ));
  assert.deepEqual(out.map((s) => s.id), ["rdReply:500", "rdReply:100"]);
  assert.match(out[1].reason, /等待研发答复已 8 天（阈值 7 天）/);
  assert.match(out[1].source, /^样品记录 · 截至 2026-12-15$/);
});

// ---------------------------------------------------------------- invariants
function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** ~150k monthly rows: customers × 36 months × products, seeded. */
function generate(nCustomers, seed = 42, asOfStr = "2026-12-15") {
  const rnd = mulberry32(seed);
  const customers = [];
  const shipments = [];
  const end = monthIndex(asOfStr.slice(0, 7));
  for (let i = 0; i < nCustomers; i++) {
    const code = "C" + String(i).padStart(5, "0");
    customers.push({ code, name: "客户" + i, channel: 1 + Math.floor(rnd() * 3) });
    const scale = rnd() < 0.05 ? 400 : rnd() * 30;
    const churnAt = rnd() < 0.1 ? end - Math.floor(rnd() * 6) : end + 1;
    for (let mi = end - 35; mi <= end; mi++) {
      const y = Math.floor(mi / 12), m = (mi % 12) + 1;
      const month = `${y}-${String(m).padStart(2, "0")}`;
      const maxDay = mi === end ? 14 : daysInMonth(y, m);
      for (let p = 0; p < 3; p++) {
        if (mi >= churnAt && rnd() < 0.8) continue;
        const day = 1 + Math.floor(rnd() * maxDay);
        shipments.push({
          customerCode: code, productCode: "P" + ((i + p) % 12), month,
          amount: Math.round(scale * (0.5 + rnd()) * 10) / 10, orders: 1 + Math.floor(rnd() * 3),
          lastOrderDate: `${month}-${String(day).padStart(2, "0")}`,
        });
      }
    }
  }
  return world({ customers, shipments, asOf: asOfStr });
}

test("determinism: same input -> identical output; shuffled shipments -> identical output; stable ids", () => {
  const w = generate(200, 7);
  const a = computeSignals(w);
  const b = computeSignals(structuredClone(w));
  assert.deepStrictEqual(a, b);
  const shuffled = structuredClone(w);
  const rnd = mulberry32(99);
  shuffled.dataset.shipments.sort(() => rnd() - 0.5);
  shuffled.dataset.customers.reverse();
  assert.deepStrictEqual(computeSignals(shuffled), a);
  assert.ok(a.length > 0, "the generator produces some signals");
  assert.equal(new Set(a.map((s) => s.id)).size, a.length, "ids unique");
  for (const s of a) assert.equal(s.id, s.kind + ":" + (s.caseId ?? s.salesId));
  for (let i = 1; i < a.length; i++)
    assert.ok(a[i - 1].severity > a[i].severity || (a[i - 1].severity === a[i].severity && a[i - 1].salesId <= a[i].salesId), "sorted");
});

test("reasons and actions carry the triggering numbers", () => {
  for (const s of computeSignals(generate(200, 7))) {
    assert.match(s.reason, /\d/, s.id);
    assert.match(s.source, /截至 2026-12-15/);
    if (s.kind === "replenish") assert.match(s.action, /\d+(\.\d)? 万元（推算）/);
  }
});

test("no signal references a customer absent from the view-model", () => {
  const w = generate(50, 3);
  // Shipments for an unknown customer are ignored.
  w.dataset.shipments.push(...monthly("GHOST", docs(every("2025-01-01", 20, "2026-09-01"), 9999)));
  const ids = new Set(w.viewmodel.sales.map((r) => r.id));
  const out = computeSignals(w);
  for (const s of out) assert.ok(ids.has(s.salesId), s.id);
  // A view-model that does not line up with the dataset yields nothing rather than a wrong row.
  const broken = { ...w, viewmodel: { ...w.viewmodel, sales: w.viewmodel.sales.slice(1) } };
  assert.deepEqual(computeSignals(broken).filter((s) => s.kind === "cliff" || s.kind === "replenish"), []);
  // Code-keyed view-model rows (future shape) are honoured.
  const coded = { ...w, viewmodel: { ...w.viewmodel, sales: [...w.dataset.customers].sort((a, b) => (a.code < b.code ? -1 : 1)).map((c, id) => ({ id, code: c.code })) } };
  assert.deepStrictEqual(computeSignals(coded), out);
});

test("signals never read self-reported stock/usage or precomputed metrics", () => {
  const w = generate(120, 11);
  w.dataset.engagements = [eng("E1", { customerCode: "C00001", stageSince: addDays(asOf, -20) }), eng("E2", { customerCode: "C00002", type: 0, stage: 1 })];
  w.viewmodel.portfolio = [{ id: 500 }, { id: 501 }];
  w.dataset.customerMetrics = w.dataset.customers.map((c) => ({ customerCode: c.code, lateDays: 1, intervalDays: 30, ageDays: 3, monthNow: 1 }));
  const clean = computeSignals(w);
  const garbage = [NaN, "垃圾", -1e9, Infinity, null, { x: 1 }];
  const poisoned = structuredClone(w);
  let g = 0;
  const junk = () => garbage[g++ % garbage.length];
  for (const e of poisoned.dataset.engagements)
    for (const f of ["stock", "sold", "usage", "base", "norm", "transit", "gap", "interval", "elapsed", "age", "impact", "launch", "stores"]) e[f] = junk();
  for (const m of poisoned.dataset.customerMetrics) for (const f of Object.keys(m)) if (f !== "customerCode") m[f] = junk();
  for (const c of poisoned.dataset.customers) Object.assign(c, { priorYearNetWan: junk(), isNew: junk(), downstream: [{ usage: junk() }] });
  for (const r of poisoned.viewmodel.sales) Object.assign(r, { interval: junk(), late: junk(), age: junk(), now: [junk(), junk()], old: [junk()], impact: junk() });
  for (const r of poisoned.viewmodel.portfolio) Object.assign(r, { stock: junk(), sold: junk(), usage: junk(), base: junk(), age: junk() });
  for (const s of poisoned.dataset.shipments) Object.assign(s, { stock: junk(), usage: junk(), sellThrough: junk() });
  assert.deepStrictEqual(computeSignals(poisoned), clean);
  assert.ok(clean.some((s) => s.kind === "sampleStall"));
});

test("garbage shipment rows are ignored, not crashed on", () => {
  const w = world({ customers: [{ code: "K", name: "K" }], asOf: "2026-12-15", shipments: [
    null, { customerCode: "K", month: "2026-13", amount: 5, orders: 1, lastOrderDate: "2026-13-01" },
    { customerCode: "K", month: "2027-01", amount: 5, orders: 1, lastOrderDate: "2027-01-02" }, // after asOf
    { customerCode: "K", month: "2026-11", amount: NaN, orders: "x", lastOrderDate: "bad" },
  ] });
  assert.deepEqual(computeSignals(w), []);
});

test("policy: master-data overrides are applied, invalid values fall back to defaults", () => {
  const p = resolvePolicy({ keyAccountWan: 50, signals: { lateRatio: 2, declinePct: "x", rdReplyDays: -1 } });
  assert.equal(p.keyAccountWan, 50);
  assert.equal(p.lateRatio, 2);
  assert.equal(p.declinePct, 20);
  assert.equal(p.rdReplyDays, 7);
  const last = "2026-10-20";
  const w = keyWorld(last, addDays(last, 50), { policy: { keyAccountWan: 100, signals: { lateRatio: 2, declinePct: 100 } } });
  assert.deepEqual(computeSignals(w), [], "50 days < 2 × 30");
});

test("asOf is required to be a real date", () => {
  assert.throws(() => computeSignals({ dataset: {}, viewmodel: {}, asOf: "2026-02-30" }), TypeError);
});

test("performance: ~150k shipment rows × 1,400 customers stays linear", () => {
  const w = generate(1400, 2026);
  assert.ok(w.dataset.shipments.length > 145_000, String(w.dataset.shipments.length));
  computeSignals(w); // warm-up
  const t0 = performance.now();
  const out = computeSignals(w);
  const ms = performance.now() - t0;
  assert.ok(ms < 1500, `computeSignals took ${ms.toFixed(0)} ms`);
  assert.ok(out.length > 0);
});

test("works on the real normalized dataset + buildViewModel output (demo fixtures)", async () => {
  const { readFile } = await import("node:fs/promises");
  const { fixtureTables } = await import("../server/data/sources/fixture.mjs");
  const { validateDataset } = await import("../server/data/schema.mjs");
  const { buildViewModel } = await import("../server/data/viewmodel.mjs");
  const json = async (p) => JSON.parse(await readFile(new URL(p, import.meta.url), "utf8"));
  const [fixtures, masterdata, directory] = await Promise.all(["../demo/fixtures.json", "../demo/masterdata.json", "../demo/staff-directory.json"].map(json));
  const ds = validateDataset(fixtureTables({ fixtures, masterdata, directory })).dataset;
  const vm = buildViewModel(ds);
  const first = [...ds.customers].sort((a, b) => (a.code < b.code ? -1 : 1))[0];
  ds.shipments = monthly(first.code, docs(every("2025-01-03", 15, addDays(ds.asOf, -60)), 5000));
  const out = computeSignals({ dataset: ds, viewmodel: vm, asOf: ds.asOf, dataThrough: ds.asOf, policy: masterdata.policy });
  assert.deepEqual(kinds(out), ["cliff:0"]);
  assert.equal(vm.sales[out[0].salesId].client, first.name);
});

// ---------------------------------------------------------------- policy options that are off by default
test("terminalMinAnnualWan: off by default; when set, a mid-size terminal past its due line gets a late card", () => {
  const mk = (floor) => {
    const big = dealer("Z", 3000, "2026-12-15");
    const rows = monthly("T", docs(every("2026-01-06", 14, "2026-11-03"), 20)); // ≈ 44 万 a year, stopped 42 days ago
    return world({ customers: [big.customer, { code: "T", name: "终端T", channel: 2 }], shipments: [...big.rows, ...rows], asOf: "2026-12-15",
      policy: { keyAccountWan: 100, signals: { declinePct: 100, ...(floor !== undefined && { terminalMinAnnualWan: floor }) } } });
  };
  assert.deepEqual(computeSignals(mk()), [], "no rule covers a 20–100 万 terminal by default");
  const out = computeSignals(mk(20));
  assert.deepEqual(out.map((s) => [s.id, s.severity]), [["replenish:0", 3]]);
  assert.match(out[0].action, /^联系客户确认用量变化和下一单日期/);
  assert.deepEqual(computeSignals(mk(60)), [], "below the floor");
});

test("declineOrderSlack: off by default; when set, a month is down only if one more usual order would not close the gap", () => {
  // Key terminal, 45 千元 an order: 3 orders, then 2, then 1 by the 20th. Calendar noise, not a decline.
  const rows = [...months("K", prior2025), ...monthly("K", docs(["2026-09-02", "2026-09-14", "2026-09-28", "2026-10-12", "2026-10-26", "2026-11-09"], 45))];
  const mk = (slack) => world({ customers: [{ code: "K", name: "大客户" }], shipments: rows, asOf: "2026-11-20",
    policy: { keyAccountWan: 100, signals: { lateRatio: 9, ...(slack !== undefined && { declineOrderSlack: slack }) } } });
  assert.match(computeSignals(mk())[0].reason, /近 2 个月出库环比 −33%、−25%/);
  assert.deepEqual(computeSignals(mk(1)), []);
  const d = decline(new Map([[1, { amount: 100 }], [2, { amount: 40 }]]), 2, 30, 30, 1, 20, 1, 30);
  assert.equal(d.fired, true, "40 + 30 is still 30% down");
  assert.equal(decline(new Map([[1, { amount: 100 }], [2, { amount: 40 }]]), 2, 30, 30, 1, 20, 1, 45).fired, false);
  // Same tolerance on the quarter windows: 300 → 150 → 150 fires; with 100 of slack it still does, with 120 it does not.
  const q = new Map([[1, { amount: 300 }], [4, { amount: 150 }], [7, { amount: 150 }]]);
  assert.equal(quarterDecline(q, 9, 30, 30, 20).fired, true);
  assert.equal(quarterDecline(q, 9, 30, 30, 20, 80).fired, true);
  assert.equal(quarterDecline(q, 9, 30, 30, 20, 120).fired, false);
});

// ---------------------------------------------------------------- a filed visit closes the card for a while
test("visit: a filed 拜访记录 quietens the customer's cards for visitQuietDays, then the card returns and says so", () => {
  const last = "2026-10-01"; // key account K, 30-day rhythm: late from day 46
  const mk = (asOf, visits, policy) => {
    const w = keyWorld(last, asOf, { policy });
    w.dataset.visits = visits;
    w.dataset.engagements = [{ code: "E1", type: 3, customerCode: "K", stage: 2, assignee: "S1", done: false, stageSince: "2026-10-20" }];
    w.dataset.samples = [{ code: "Y1", customerCode: "K", done: false, won: false, rdSince: "2026-10-20" }];
    w.viewmodel.portfolio = [{ id: 500 }];
    w.viewmodel.samples = [{ id: 100 }];
    return w;
  };
  const visit = [{ code: "V1", customerCode: "K", date: "2026-11-20" }];
  assert.deepEqual(kinds(computeSignals(mk("2026-11-20", []))), ["cliff:0", "sampleStall:0", "rdReply:0"]);
  // Filed today: the rep's two cards go, R&D's card stays (a visit does not answer for R&D).
  assert.deepEqual(kinds(computeSignals(mk("2026-11-20", visit))), ["rdReply:0"]);
  assert.deepEqual(kinds(computeSignals(mk("2026-12-03", visit))), ["rdReply:0"], "day 13 of 14: still quiet");
  // Day 14: back, with the follow-up on the card.
  const back = computeSignals(mk("2026-12-04", visit));
  assert.deepEqual(kinds(back), ["cliff:0", "sampleStall:0", "rdReply:0"]);
  assert.match(back[0].reason, /已 64 天未出库。11 月 20 日已登记拜访，14 天静默期已过，情况未恢复。$/);
  assert.match(back[1].reason, /阈值 14 天）。11 月 20 日已登记拜访，14 天静默期已过，情况未恢复。$/);
  assert.doesNotMatch(back[2].reason, /拜访/);
  // The latest visit counts; a visit dated after asOf or for another customer does not.
  const two = [...visit, { code: "V2", customerCode: "K", date: "2026-12-01" }, { code: "V3", customerCode: "K", date: "2026-12-30" }, { code: "V4", customerCode: "X", date: "2026-12-04" }];
  assert.deepEqual(kinds(computeSignals(mk("2026-12-04", two))), ["rdReply:0"]);
  // A visit from before the condition started is not mentioned when the card first appears.
  const old = computeSignals(mk("2026-11-20", [{ code: "V0", customerCode: "K", date: "2026-09-15" }]));
  assert.doesNotMatch(old[0].reason, /拜访/);
  // The period is a policy value; 0 switches the rule off.
  const p = (days) => ({ keyAccountWan: 100, signals: { declinePct: 100, visitQuietDays: days } });
  assert.equal(computeSignals(mk("2026-11-26", visit, p(7))).length, 1);
  assert.equal(computeSignals(mk("2026-11-27", visit, p(7))).length, 3);
  assert.deepEqual(computeSignals(mk("2026-11-21", visit, p(0))), computeSignals(mk("2026-11-21", [], p(0))));
});

test("visit: the visits table is validated and never reaches the browser", async () => {
  const { validateDataset } = await import("../server/data/schema.mjs");
  const { buildViewModel } = await import("../server/data/viewmodel.mjs");
  const tables = {
    settings: [{ asOf: "2026-12-15", keyAccountWan: 100 }],
    regions: [{ code: "R1", name: "示例区" }],
    staff: [{ code: "S1", name: "业务甲", role: 0, regionCode: "R1" }],
    products: [{ code: "P1", name: "示例品" }],
    customers: [{ code: "C1", name: "示例户", channel: 1, ownerCode: "S1" }],
    shipments: [],
    visits: [
      { code: "V1", customerCode: "C1", date: "2026-12-01" },
      { code: "V2", customerCode: "NOPE", date: "2026-12-01" },
      { code: "V3", customerCode: "C1", date: "十二月一日" },
    ],
  };
  const report = validateDataset({ tables });
  assert.deepEqual(report.dataset.visits, [{ code: "V1", customerCode: "C1", date: "2026-12-01" }]);
  assert.deepEqual(report.errors.map((e) => [e.table, e.key, e.field]), [["visits", "V3", "date"], ["visits", "V2", "customerCode"]]);
  const { deriveFromShipments } = await import("../server/data/shipments.mjs").catch(() => ({}));
  const vm = buildViewModel(deriveFromShipments ? deriveFromShipments(report.dataset) : report.dataset);
  assert.doesNotMatch(JSON.stringify(vm), /visits|V1/);
});

// ---------------------------------------------------------------- regressions on the 3-year synthetic dataset
test("cadence counts deliveries, not product rows: 5 products on one delivery = 1 order", () => {
  const rows = [];
  for (const date of every("2025-06-10", 30, "2026-11-01"))
    for (let p = 1; p <= 5; p++) rows.push({ customerCode: "K", productCode: "P" + p, month: date.slice(0, 7), amount: 30, orders: 1, lastOrderDate: date });
  const idx = indexShipments(rows, dayNumber("2026-11-20"), monthIndex("2026-11"));
  const c = cadence(idx.get("K").months, dayNumber("2026-11-20"), 3);
  assert.equal(c.median, 30, "summing the 5 product rows would give 6 days");
  // Floor: two deliveries a day apart cannot make the usual interval < 3 days.
  const tight = monthly("T", docs(["2026-01-01", "2026-02-01", "2026-02-02", "2026-03-02", "2026-03-03"], 1));
  const t = cadence(indexShipments(tight, dayNumber("2026-03-10"), monthIndex("2026-03")).get("T").months, dayNumber("2026-03-10"), 3);
  assert.ok(t.median >= 3);
});

test("quarterDecline: a step down lasting two quarters fires; a single bad quarter does not", () => {
  const at = monthIndex("2026-12");
  const m = (vals) => new Map(vals.map((v, i) => [at - vals.length + 1 + i, { amount: v }])); // oldest .. current
  // 9 full months (asOf = last day): base 100/month, then −40%.
  assert.equal(quarterDecline(m([100, 100, 100, 60, 60, 60, 60, 60, 60]), at, 31, 31, 20).fired, true);
  assert.equal(quarterDecline(m([100, 100, 100, 60, 60, 60, 100, 100, 100]), at, 31, 31, 20).fired, false);
  assert.equal(quarterDecline(m([100, 100, 100, 85, 85, 85, 85, 85, 85]), at, 31, 31, 20).fired, false, "−15% is within tolerance");
  // Partial month: no scaling up, the window reaches back (1 − 15/31) into month t-3.
  const q = quarterDecline(m([100, 100, 100, 100, 60, 60, 60, 60, 60, 30]), at, 15, 31, 20);
  assert.equal(Math.round(q.q[2]), Math.round(30 + 60 + 60 + (16 / 31) * 60));
  assert.equal(q.fired, true);
});

const synthetic = await (async () => {
  const { generate } = await import("../server/data/sources/synthetic.mjs");
  const { validateDataset } = await import("../server/data/schema.mjs");
  const { buildViewModel } = await import("../server/data/viewmodel.mjs");
  const g = generate({ seed: 7 });
  const ds = validateDataset(g).dataset;
  ds.shipments ??= g.tables.shipments;
  const vm = buildViewModel(ds);
  const codes = [...ds.customers].sort((a, b) => (a.code < b.code ? -1 : 1)).map((c) => c.code);
  const out = computeSignals({ dataset: ds, viewmodel: vm, asOf: ds.asOf, policy: { keyAccountWan: ds.policy.keyAccountWan } });
  const about = (event) => out.filter((s) => s.salesId === codes.indexOf(g.manifest.events[event].customerCode));
  return { g, ds, out, about };
})();

test("synthetic seed 7: cliff list is short and credible, the stopped key account is caught", () => {
  const { ds, out, about } = synthetic;
  const cliffs = out.filter((s) => s.kind === "cliff");
  const share = cliffs.length / ds.customers.length;
  assert.ok(share >= 0.005 && share <= 0.035, `cliff share ${(share * 100).toFixed(1)}%`);
  for (const s of out) {
    const m = /惯常 (\d+) 天/.exec(s.reason);
    if (m) assert.ok(+m[1] >= 3, s.reason);
  }
  const stop = about("keyAccountStop").find((s) => s.kind === "cliff");
  assert.ok(stop, "key account silent for 40 days");
  assert.equal(stop.severity, 3);
  assert.match(stop.reason, /已 40 天未出库/);
});

test("synthetic seed 7: a dealer far beyond its rhythm but outside the key set still gets a card", () => {
  const card = synthetic.about("dealerLate");
  assert.equal(card.length, 1);
  assert.equal(card[0].kind, "replenish");
  assert.equal(card[0].severity, 3);
  assert.match(card[0].reason, /已 90 天未出库，超过到期线（1\.5 倍）\d+ 天，已严重超期/);
});

test("synthetic seed 7: a steady ~40% decline over two quarters is caught", () => {
  const card = synthetic.about("decline").find((s) => s.kind === "cliff");
  assert.ok(card);
  assert.match(card.reason, /近两个季度出库 [\d.]+、[\d.]+ 万元，较再前一季度 [\d.]+ 万元 −\d+%、−\d+%/);
});
