// 本月落点 (server/data/forecast.mjs): engine edge cases, no future leakage in the
// replay, scope trimming, the allow-list, and rendering of every missing case.
// All data is fictional (seeded synthetic generator or the demo fixtures).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { generate } from "../server/data/sources/synthetic.mjs";
import { assemble, createDataService } from "../server/data/service.mjs";
import { principalFor, scopeLanding, scopeSnapshot, LANDING_LINES } from "../server/data/scope.mjs";
import { SHAPES } from "../server/data/viewmodel.mjs";
import {
  FORECAST_POLICY, arrivalCurve, buildModel, chanceBetween, computeLanding, exposure, festivalEffect,
  firstDay, forecastMonth, lastDay,
} from "../server/data/forecast.mjs";
import { cadence, dayNumber, monthIndex } from "../server/data/signals.mjs";
import { assemble as assembleApp, demoData, snapshot } from "../scripts/build.mjs";
import { backtest } from "../scripts/forecast-backtest.mjs";

const small = (options) => assemble(generate({ seed: 5, customers: 160, ...options }));
const base = small({ months: 36 });
const landing = computeLanding({ dataset: base.dataset, viewmodel: base.vm });
const sumCells = (l, key, i) => l.cells.reduce((s, c) => s + (i === undefined ? c[key] : c[key][i] ?? 0), 0);

test("同一输入得到完全相同的结果，状态为可推算", () => {
  assert.deepEqual(computeLanding({ dataset: base.dataset, viewmodel: base.vm }), landing);
  assert.equal(landing.state, "ready");
  assert.equal(landing.month, "2026-12");
  assert.equal(landing.monthEnd, "2026-12-31");
  assert.equal(landing.replays.length, FORECAST_POLICY.trackMonths);
  assert.equal(landing.minTrack, FORECAST_POLICY.minTrackMonths);
  assert.deepEqual(landing.replays.at(-1), "2026-11");
  assert.ok(landing.orders.length > 20);
  assert.doesNotMatch(JSON.stringify(landing), /NaN|null,null|Infinity/);
});

test("没有出库表时不产生落点", () => {
  const { shipments, ...rest } = base.dataset;
  assert.equal(computeLanding({ dataset: rest, viewmodel: base.vm }), null);
});

test("落点可加：各单元的预计 = 列出的订单行 + 惯常日在下月、按提前下单计入的部分", () => {
  const lines = landing.orders.reduce((s, o) => s + o.expected, 0);
  // Lines are rounded to 0.1 千元 each; cells are rounded after summing.
  assert.ok(Math.abs(sumCells(landing, "expected") - sumCells(landing, "early") - lines) < landing.orders.length * 0.06 + landing.cells.length * 0.11);
  assert.ok(sumCells(landing, "early") > 0 && sumCells(landing, "early") < sumCells(landing, "expected") * 0.2);
  // Last month's actual is a fact sent with every cell: it equals the last replayed month.
  assert.ok(Math.abs(sumCells(landing, "prev") - sumCells(landing, "actual", landing.replays.length - 1)) < landing.cells.length * 0.11);
  for (const o of landing.orders) {
    assert.ok(o.due <= landing.monthEnd, "列出的单惯常日都在本月内");
    assert.ok(o.chance >= 0 && o.chance <= 1);
    assert.ok(Math.abs(o.expected - o.chance * o.amount) <= o.amount * 0.006 + 0.11, "计入额 = 把握 × 预计金额");
    assert.ok(o.size >= 0 && o.every >= 3);
  }
});

test("回放不读未来：改写当月及以后的出库，月初推算不变", () => {
  const model = buildModel(base.dataset, base.vm);
  const t = monthIndex("2026-08");
  const before = forecastMonth(model, t, firstDay(t) - 1);
  // The same world, but everything from August on is replaced by nonsense.
  const poisoned = {
    ...base.dataset,
    shipments: base.dataset.shipments.map((s) =>
      s.month >= "2026-08" ? { ...s, amount: s.amount * 9 + 777, orders: s.orders + 5 } : s),
  };
  const after = forecastMonth(buildModel(poisoned, base.vm), t, firstDay(t) - 1);
  assert.deepEqual([...after.rows], [...before.rows]);
  assert.deepEqual(after.factors, before.factors);
  // And a dataset that simply ends on 31 July gives the same forecast as the replay.
  const cut = {
    ...base.dataset, asOf: "2026-08-01",
    shipments: base.dataset.shipments.filter((s) => s.month < "2026-08"),
  };
  const fresh = forecastMonth(buildModel(cut, base.vm), t, firstDay(t) - 1);
  for (const [id, row] of before.rows) assert.equal(fresh.rows.get(id)?.expected ?? 0, row.expected, "客户 " + id);
});

test("回测脚本与界面记录用同一函数：最后 6 个月的系统推算一致", () => {
  const run = backtest({ seed: 5, customers: 160, months: 36 });
  const tail = run.months.slice(-FORECAST_POLICY.trackMonths);
  tail.forEach((m, i) => {
    assert.equal(m.month, landing.replays[i]);
    assert.ok(Math.abs(m.groups["合计"].rhythm - sumCells(landing, "forecast", i)) < landing.cells.length * 0.06);
    assert.ok(Math.abs(m.groups["合计"].actual - sumCells(landing, "actual", i)) < landing.cells.length * 0.06);
    assert.ok(Math.abs(m.groups["合计"].last - sumCells(landing, "last", i)) < landing.cells.length * 0.06);
  });
  assert.equal(run.months[0].month, "2024-04", "前 3 个月只作预热，不回放");
});

test("只读出库记录：污染业务员自报和预计算字段，结果不变", () => {
  const dirty = {
    ...base.dataset,
    customerMetrics: base.dataset.customerMetrics.map((m) => ({ ...m, intervalDays: NaN, lateDays: 9999, ageDays: -1, monthNow: NaN })),
    engagements: base.dataset.engagements.map((e) => ({ ...e, stock: NaN, sold: 1e9, usage: NaN, incrementWan: 1e9, amount: 1e9 })),
    staff: base.dataset.staff.map((s) => ({ ...s, monthlyTarget: 1 })),
  };
  assert.deepEqual(computeLanding({ dataset: dirty, viewmodel: base.vm }), landing);
});

test("超期的单要打折：越晚把握越低，久未下单的客户不再列为该来的单", () => {
  const curve = arrivalCurve([
    ...[0.8, 0.9, 1, 1, 1.1, 1.2, 1.5, 2].map((ratio) => ({ ratio, closed: true })),
    { ratio: 3, closed: false }, { ratio: 6, closed: false },
  ]);
  assert.equal(curve(0.5), 1);
  assert.ok(curve(1) < curve(0.9) && curve(2) < curve(1.2));
  assert.ok(curve(10) > 0, "从未回来的客户让曲线停在零以上");
  const onTime = chanceBetween(curve, 0.5, 1.5), late = chanceBetween(curve, 1.6, 2.6), gone = chanceBetween(curve, 4, 5);
  assert.ok(onTime > late && late > gone);
  assert.equal(gone, 0);
  for (const o of landing.orders) assert.ok(!(o.late > 3 * o.every && o.expected === 0), "已流失客户不应出现");
  const overdue = landing.orders.filter((o) => o.late > o.every * 0.5);
  const due = landing.orders.filter((o) => o.late <= 0 && o.due <= landing.monthEnd);
  const mean = (xs) => xs.reduce((s, o) => s + o.chance, 0) / xs.length;
  assert.ok(overdue.length > 0 && due.length > 0);
  assert.ok(mean(overdue) < mean(due), "超期客户的平均把握应低于按期客户");
});

test("历史不足的客户不猜：只计数，不出订单行", () => {
  const cut = "2026-11";
  // 20 customers whose history starts last month, one order a month: 2 orders, below minOrdersForInterval (3).
  const victims = new Set(base.dataset.customers.slice(0, 20).map((c) => c.code));
  const dataset = {
    ...base.dataset,
    shipments: base.dataset.shipments
      .filter((s) => !victims.has(s.customerCode) || s.month >= cut)
      .map((s) => (victims.has(s.customerCode) ? { ...s, orders: 1 } : s)),
  };
  const l = computeLanding({ dataset, viewmodel: base.vm });
  const ids = new Set(base.vm.customerCodes.flatMap((code, id) => (victims.has(code) ? [id] : [])));
  const buying = new Set(dataset.shipments.filter((s) => victims.has(s.customerCode) && s.amount > 0).map((s) => s.customerCode));
  assert.ok(buying.size >= 5);
  assert.deepEqual(l.orders.filter((o) => ids.has(o.salesId)), [], "没有节奏的客户不出订单行");
  assert.ok(sumCells(l, "short") >= buying.size, "在购但历史不足的客户都计入「未计入」户数");
  assert.ok(sumCells(l, "short") > sumCells(landing, "short"));
  assert.ok(sumCells(l, "shortRecent") > sumCells(landing, "shortRecent"));
});

test("退货把某月冲成负数：每单金额不为负，不出 NaN", () => {
  const code = base.vm.customerCodes[landing.orders[0].salesId];
  const dataset = {
    ...base.dataset,
    shipments: base.dataset.shipments.map((s) => (s.customerCode === code && s.month >= "2026-09" ? { ...s, amount: -Math.abs(s.amount) } : s)),
  };
  const l = computeLanding({ dataset, viewmodel: base.vm });
  assert.doesNotMatch(JSON.stringify(l), /NaN/);
  assert.equal(l.orders.find((o) => o.salesId === landing.orders[0].salesId), undefined, "每单金额为零的客户不列出");
  for (const o of l.orders) assert.ok(o.size > 0 && o.expected >= 0);
});

test("月初第一天和最后一天", () => {
  const first = small({ months: 36, asOf: "2026-12-01" });
  const a = computeLanding({ dataset: first.dataset, viewmodel: first.vm });
  assert.equal(a.state, "ready");
  assert.ok(sumCells(a, "expected") > 0);
  const last = small({ months: 36, asOf: "2026-11-30" });
  const b = computeLanding({ dataset: last.dataset, viewmodel: last.vm });
  assert.equal(b.monthEnd, "2026-11-30");
  assert.deepEqual(b.orders, [], "最后一天没有还在等的单");
  assert.equal(sumCells(b, "expected"), 0);
});

test("历史太短：暂不推算，不下发把握和金额，仍列出按节奏该来的单", () => {
  const { dataset, vm } = small({ months: 6 }); // 5 complete months
  const l = computeLanding({ dataset, viewmodel: vm });
  assert.equal(l.state, "short");
  assert.equal(l.months, 5);
  assert.equal(l.needed, FORECAST_POLICY.minTrackMonths + FORECAST_POLICY.warmupMonths);
  assert.ok(sumCells(l, "prev") > 0, "上月实际是事实，任何状态都下发");
  assert.deepEqual(l.replays, []);
  assert.ok(l.orders.length > 0, "有节奏的客户仍然列出");
  for (const o of l.orders) {
    assert.deepEqual(Object.keys(o).sort(), ["due", "every", "late", "salesId", "size"]);
    assert.ok(o.due <= l.monthEnd);
  }
  assert.equal(sumCells(l, "expected"), 0);
  assert.deepEqual(l.seasonPct, [0, 0, 0]);
});

test("节日：春节备货月要有上一年的同一节日才推算；有则按上年幅度调整", () => {
  // 春节 2027-02-06: January 2027 is a stock-up month.
  assert.deepEqual(exposure(dayNumber("2027-01-01"), dayNumber("2027-01-31")).spring, { pre: 25, post: 0, festival: dayNumber("2027-02-06") });
  assert.deepEqual(exposure(dayNumber("2025-02-01"), dayNumber("2025-02-28")).spring.post, 12);
  assert.equal(exposure(dayNumber("2026-11-01"), dayNumber("2026-11-30")).spring.pre, 0);
  assert.equal(exposure(dayNumber("2033-01-01"), dayNumber("2033-01-31")), null, "日历之外不判断");

  const young = small({ months: 12, asOf: "2027-01-20" }); // history starts 2026-02: no complete earlier season
  const a = computeLanding({ dataset: young.dataset, viewmodel: young.vm });
  assert.equal(a.state, "festival");
  assert.equal(a.festival, "春节");
  assert.ok(a.orders.every((o) => !("expected" in o)));

  const old = small({ months: 36, asOf: "2027-01-20" });
  const b = computeLanding({ dataset: old.dataset, viewmodel: old.vm });
  assert.equal(b.state, "ready");
  assert.ok(b.seasonPct[0] > 5, "经销渠道节前备货应上调");
  const model = buildModel(old.dataset, old.vm);
  const fx = festivalEffect(model.totals.get(1), "spring", model.month, model.firstMonth);
  assert.ok(fx.lift > 0.1 && fx.lift <= 2 && fx.dip >= 0);
  // The effect is learned from seasons that ended before the month: none of January 2027 itself.
  const poisoned = { ...old.dataset, shipments: old.dataset.shipments.map((s) => (s.month === "2027-01" ? { ...s, amount: s.amount * 50 } : s)) };
  const again = buildModel(poisoned, old.vm);
  assert.deepEqual(festivalEffect(again.totals.get(1), "spring", again.month, again.firstMonth), fx);
});

test("把握可信：月初说 p% 会来的单，当月实际来了约 p%（逐月只用此前数据）", () => {
  const run = backtest({ seed: 5, customers: 400, months: 36 });
  const big = run.calibration.filter((b) => b.n >= 300);
  assert.ok(big.length >= 5, "要有足够多的档位可比");
  for (const b of big) {
    const said = b.said / b.n, came = b.came / b.n;
    assert.ok(Math.abs(said - came) < 0.12, `把握 ${b.from}% 档：说 ${(said * 100).toFixed(1)}%，实际 ${(came * 100).toFixed(1)}%`);
  }
  // Where it matters most for the total (orders called likely), it must be tight.
  const likely = run.calibration.filter((b) => b.from >= 70).reduce((s, b) => ({ n: s.n + b.n, said: s.said + b.said, came: s.came + b.came }));
  assert.ok(Math.abs(likely.said - likely.came) / likely.n < 0.04);
  // And it must spread: not everything near certain.
  assert.ok(run.calibration.slice(1, 9).reduce((s, b) => s + b.n, 0) > run.calibration[9].n * 0.3);
});

test("把握的两处偏差来源已堵住：间隔按该客户其余间隔衡量；久未下单的客户不再算作「还在等」", () => {
  // 30 customers who order once a month, on the same day of the month. One more stopped in March 2025.
  const ships = [];
  base.vm.customerCodes.slice(0, 31).forEach((code, i) => {
    for (let mi = monthIndex("2024-06"); mi <= monthIndex(i === 30 ? "2025-03" : "2026-11"); mi++) {
      const month = Math.floor(mi / 12) + "-" + String((mi % 12) + 1).padStart(2, "0");
      ships.push({ customerCode: code, productCode: "P1", month, amount: 10, orders: 1, lastOrderDate: month + "-" + (10 + (i % 5)) });
    }
  });
  const model = buildModel({ ...base.dataset, asOf: "2026-12-01", shipments: ships }, base.vm);
  const f = forecastMonth(model, monthIndex("2026-12"), dayNumber("2026-11-30"));
  assert.equal(f.curve, true);
  const live = [...f.rows.values()].filter((r) => r.rhythm && r.rhythm.daysSince < 40);
  assert.ok(live.every((r) => r.rhythm.daysSince >= 16), "都还没到惯常日");
  assert.equal(live.length, 30);
  // Everyone always came back on the day: with the silent customer counted as still waiting,
  // the odds of the other thirty would sit below 1 for no reason of their own.
  for (const r of live) assert.equal(r.chance, 1);
  const gone = [...f.rows.values()].find((r) => r.rhythm && r.rhythm.daysSince > 500);
  assert.equal(gone.chance, 0);
});

test("选用哪种算法只看此前的记录：改写某月及以后的数据，此前各月的选择不变", () => {
  const options = { seed: 5, customers: 160, months: 36 };
  const run = backtest(options);
  const picks = (r) => r.months.map((m) => [m.month, m.channels["经销商"].method, m.channels["终端"].method]);
  // Before six judged months exist, the rhythm method has no record to win on: last month is used.
  for (const m of run.months.slice(0, FORECAST_POLICY.minTrackMonths)) {
    assert.equal(m.channels["经销商"].method, "last");
    assert.equal(m.channels["经销商"].used, m.channels["经销商"].last);
  }
  assert.ok(run.months.some((m) => m.channels["经销商"].method === "rhythm" || m.channels["终端"].method === "rhythm"));
  for (const m of run.months)
    for (const x of Object.values(m.channels)) assert.equal(x.used, x[x.method]);
  // `used` is what the screen would have shown; it is scored like every other method.
  const used = run.summary["shown/合计/used"], last = run.summary["shown/合计/last"];
  assert.ok(used.n === last.n && used.wmape > 0);
  const poisoned = {
    ...base,
    dataset: {
      ...base.dataset,
      shipments: base.dataset.shipments.map((x) => (x.month >= "2026-06" ? { ...x, amount: x.amount * 7 + 500 } : x)),
    },
  };
  const early = (r) => picks(r).filter(([month]) => month <= "2026-06");
  assert.deepEqual(early(backtest(options, poisoned)), early(run));
  assert.notDeepEqual(picks(backtest(options, poisoned)), picks(run), "此后的选择会变，说明选择确实在用记录");
});

test("节奏与补货提醒同一口径：引擎里的间隔与 signals.mjs 的 cadence() 逐客户相等", () => {
  const model = buildModel(base.dataset, base.vm);
  let compared = 0;
  for (const t of [monthIndex("2025-03"), monthIndex("2026-07"), model.month]) {
    const asOf = t === model.month ? model.asOfDay : firstDay(t) - 1;
    const { rows } = forecastMonth(model, t, asOf);
    for (const c of model.customers) {
      const row = rows.get(c.id);
      if (!row) continue;
      const until = t === model.month ? t : t - 1;
      const seen = c.orderMonths.filter(([mi]) => mi <= until);
      const want = cadence({ entries: () => seen }, asOf, model.minOrders);
      if (!want) assert.equal(row.rhythm, null);
      else {
        const { median, orders, lastDay: last, daysSince } = row.rhythm;
        assert.deepEqual({ median, orders, lastDay: last, daysSince }, want);
        compared++;
      }
    }
  }
  assert.ok(compared > 300);
});

test("性能：1,400 户、约 14.5 万行在预算内", () => {
  const { dataset, vm } = assemble(generate());
  computeLanding({ dataset, viewmodel: vm });
  const t = performance.now();
  const l = computeLanding({ dataset, viewmodel: vm });
  const ms = performance.now() - t;
  assert.ok(ms < 1500, "computeLanding 用时 " + ms.toFixed(0) + " ms");
  assert.equal(l.state, "ready");
});

// ---------------------------------------------------------------- scope and allow-list
const staffOf = (role) => base.dataset.staff.filter((s) => s.role === role && s.active);
test("范围裁剪：业务员只拿到自己的单，没有把握、金额、团队合计和回放记录", () => {
  for (const s of staffOf(0).slice(0, 6)) {
    const p = principalFor(s.code, base.dataset);
    const snap = scopeSnapshot(p, base.vm, [], landing);
    const own = new Set(snap.sales.map((r) => r.id));
    assert.deepEqual(Object.keys(snap.landing).sort(), ["asOf", "month", "monthEnd", "orders"]);
    for (const o of snap.landing.orders) {
      assert.ok(own.has(o.salesId), "订单行必须是本人客户");
      assert.deepEqual(Object.keys(o).sort(), ["due", "every", "late", "salesId", "size"]);
      assert.ok(o.due <= landing.monthEnd);
    }
    const text = JSON.stringify(snap.landing);
    assert.doesNotMatch(text, /cells|forecast|actual|chance|expected|replays|state|prev|early|minTrack|maxErrorPct|judged|short/);
  }
  // Every rep of one region together receives fewer lines than exist, and no line twice: nobody sees a colleague's customer.
  const seen = new Map();
  for (const s of staffOf(0)) {
    const snap = scopeSnapshot(principalFor(s.code, base.dataset), base.vm, [], landing);
    for (const o of snap.landing?.orders ?? []) {
      assert.equal(seen.has(o.salesId), false, "同一张单只下发给它的负责人");
      seen.set(o.salesId, s.code);
      assert.equal(base.vm.sales[o.salesId].p, snap.person);
    }
  }
  assert.ok(seen.size > 0 && seen.size <= landing.orders.length);
});

test("每区每组最多 40 行时，先留已过惯常日的单，再按金额", () => {
  const big = assemble(generate({ seed: 5, customers: 1400, months: 36 }));
  const full = computeLanding({ dataset: big.dataset, viewmodel: big.vm });
  const lead = scopeLanding(full, 2, big.vm.sales);
  const kept = new Set(lead.orders.map((o) => o.salesId));
  assert.ok(lead.orders.length < full.orders.length, "这个规模下确实截断了");
  const groupOf = (o) => big.vm.sales[o.salesId].area + "/" + (big.vm.sales[o.salesId].ch === 1 ? 1 : 2);
  for (const dropped of full.orders.filter((o) => !kept.has(o.salesId))) {
    const stay = lead.orders.filter((o) => groupOf(o) === groupOf(dropped));
    assert.equal(stay.length, LANDING_LINES);
    if (dropped.late > 0) {
      assert.ok(stay.every((o) => o.late > 0 && o.amount >= dropped.amount), "被截掉的超期单不比留下的任何一张大");
    } else assert.ok(stay.every((o) => o.late > 0 || o.amount >= dropped.amount));
  }
});

test("范围裁剪：大区经理只拿到本区的单元和订单行，项目负责人拿到全部，研发没有", () => {
  const manager = principalFor(staffOf(1)[0].code, base.dataset);
  const m = scopeSnapshot(manager, base.vm, [], landing);
  const own = new Set(m.sales.map((r) => r.id));
  assert.ok(m.landing.cells.length > 0 && m.landing.cells.every((c) => c.area === manager.region));
  assert.ok(m.landing.orders.every((o) => own.has(o.salesId)));
  assert.ok(m.landing.cells.length < landing.cells.length);

  const lead = scopeSnapshot(principalFor(staffOf(2)[0].code, base.dataset), base.vm, [], landing);
  assert.equal(lead.landing.cells.length, landing.cells.length);
  const perGroup = new Map();
  for (const o of lead.landing.orders) {
    const r = base.vm.sales[o.salesId], key = r.area + "/" + (r.ch === 1 ? 1 : 2);
    perGroup.set(key, (perGroup.get(key) ?? 0) + 1);
  }
  assert.ok([...perGroup.values()].every((n) => n <= LANDING_LINES));

  const rd = scopeSnapshot(principalFor(staffOf(3)[0].code, base.dataset), base.vm, [], landing);
  assert.equal("landing" in rd, false);
  assert.equal(scopeLanding(null, 2, base.vm.sales), undefined);
  assert.equal("landing" in scopeSnapshot(manager, base.vm, []), false, "没有落点时快照不带该字段");
});

test("字段白名单：落点只下发列出的字段，且不含成本利润类字段名", () => {
  const dirty = {
    ...landing, unitCost: 1, secret: "x",
    orders: landing.orders.map((o) => ({ ...o, customerCode: "C1", grossMargin: 0.3 })),
    cells: landing.cells.map((c) => ({ ...c, staffCode: "S001" })),
  };
  for (const role of [0, 1, 2]) {
    const out = scopeLanding(dirty, role, base.vm.sales);
    const text = JSON.stringify(out);
    assert.doesNotMatch(text, /unitCost|secret|customerCode|grossMargin|staffCode/);
    const shape = role === 0 ? SHAPES.landingRep : SHAPES.landing;
    assert.deepEqual(Object.keys(out).filter((k) => !shape.fields.includes(k)), []);
  }
  for (const s of [SHAPES.landing, SHAPES.landingRep])
    for (const f of [...s.fields, ...Object.values(s.nested).flatMap((n) => n.fields)])
      assert.doesNotMatch(f, /cost|profit|margin/i);
});

test("数据服务：快照带上按身份裁剪的落点；计算出错时工作台照常", async () => {
  const raw = generate({ seed: 5, customers: 160, months: 36 });
  const svc = await createDataService({ source: { name: "synthetic", load: async () => raw }, env: {} });
  const rep = principalFor(staffOf(0)[0].code, base.dataset);
  const snap = await svc.snapshot(rep);
  assert.ok(Array.isArray(snap.landing.orders));
  assert.equal("cells" in snap.landing, false);
  // A dataset without shipments has no landing, and nothing else changes.
  const { shipments, ...tables } = raw.tables;
  const bare = await createDataService({ source: { name: "synthetic", load: async () => ({ ...raw, tables }) }, env: {} });
  const plain = await bare.snapshot(rep);
  assert.equal("landing" in plain, false);
  assert.ok(plain.sales.length > 0);
});

// ---------------------------------------------------------------- rendering
const meta = JSON.parse(await readFile(new URL("../demo/masterdata.json", import.meta.url)));
const fixtures = JSON.parse(await readFile(new URL("../demo/fixtures.json", import.meta.url)));
const demo = await demoData(fixtures, meta);
const app = await assembleApp();
async function render(role, change = (s) => s, view = "static") {
  const root = {
    dataset: { view }, addEventListener() {}, querySelector: () => null,
    getBoundingClientRect: () => ({ top: 0 }), setAttribute() {}, removeAttribute() {},
  };
  const snap = change(structuredClone(snapshot(demo, role, meta)));
  if (view === "staff") snap.preview = false;
  const env = {
    document: { getElementById: () => root }, URL, location: { hash: "", origin: "http://localhost" },
    history: { replaceState() {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => snap }),
  };
  runInNewContext(app.replace("boot().catch", "globalThis.ready=boot().then(()=>{globalThis.app={S,draw}}).catch"), env);
  await env.ready;
  assert.doesNotMatch(root.innerHTML, /undefined|NaN|Infinity|未能加载/);
  return { html: root.innerHTML, app: env.app, root };
}
const block = (html) => html.slice(html.indexOf('<section class="panel landing"'), html.indexOf("</section>", html.indexOf('<section class="panel landing"')));

test("演示数据经真实引擎得到落点：经理和项目负责人首页", async () => {
  assert.equal(demo.landing.state, "ready");
  for (const role of [1, 2]) {
    const { html } = await render(role);
    const b = block(html);
    assert.match(b, /本月落点 <span class="cap">系统推算<\/span>/);
    assert.match(b, /推算落点/);
    assert.match(b, /过去月初推算平均偏差 [\d.]+%，约 ±[\d.]+ 万/);
    assert.match(html, /<span>上月全月<\/span><strong>[\d.]+ 万<\/strong><small>订单记录的实际数，供对照<\/small>/);
    // Both methods' records are on screen for both channels, with the one in use named.
    assert.equal(b.match(/过去 12 个月偏差：按节奏 [\d.]+%，照搬上月 [\d.]+%/g).length, 2);
    assert.match(b, /<span>经销商<\/span><b>[\d.]+ 万<\/b>/);
    assert.match(b, /<span>终端客户<\/span><b>[\d.]+ 万<\/b>/);
    assert.match(b, /月中的推算没有记录可对照，范围不随日期收窄/);
    assert.match(b, /订单记录 · 截至 2026-12-15/);
    assert.match(b, /月底前该来的单 <span>\d+<\/span>/);
    assert.match(b, /终端新项目的首单不推算、不计入/);
    assert.doesNotMatch(html, /<span>目标达成<\/span>|<span>本期订单<\/span>/, "落点已含本月金额、同比、达成与时间进度，不再重复");
    assert.match(b, /时间进度 [\d.]+% · 同比 /);
  }
});

test("落点的数字与页面一致：已接单 + 预计 = 落点，选大区后随之变化", async () => {
  const { html, app: a, root } = await render(1);
  const figures = (h) => {
    const b = block(h);
    return {
      landing: Number(/推算落点<\/span><strong>([\d.]+) 万/.exec(b)[1]),
      shipped: Number(/已接单 ([\d.]+) 万/.exec(b)[1]),
      expected: Number(/月底前预计 ([\d.]+) 万/.exec(b)[1]),
    };
  };
  const south = figures(html);
  assert.ok(Math.abs(south.shipped + south.expected - south.landing) < 0.11);
  const rows = snapshot(demo, 1, meta).sales.filter((r) => r.area === 0);
  assert.equal(south.shipped, Math.round(rows.reduce((s, r) => s + r.now[0], 0)) / 10);
  a.S.region = 1;
  a.draw();
  const east = figures(root.innerHTML);
  assert.notEqual(east.landing, south.landing);
  assert.ok(Math.abs(east.shipped + east.expected - east.landing) < 0.11);
  // Quarter view: the block is month-only and steps aside; the old figure returns.
  a.S.q = 1;
  a.draw();
  assert.doesNotMatch(root.innerHTML, /本月落点/);
  assert.match(root.innerHTML, /<span>目标达成<\/span>/);
});

test("业务员首页：只有自己月底前该来的单，没有把握、排名和对比", async () => {
  const { html } = await render(0);
  const start = html.indexOf('<section class="dueOrders"');
  assert.ok(start > 0);
  const b = html.slice(start, html.indexOf("</section>", start));
  assert.match(b, /月底前该来的单 <span>\d+<\/span>/);
  assert.match(b, /惯常 \d+\/\d+ 前后下单/);
  assert.match(b, /按每个客户自己的下单节奏和近几次每单金额推算 · 订单记录 · 截至 2026-12-15/);
  assert.doesNotMatch(b, /把握|排名|落点|其他|平均|团队/);
  assert.doesNotMatch(html, /本月落点|推算落点/);
  const snap = snapshot(demo, 0, meta);
  assert.ok(snap.landing.orders.every((o) => snap.sales.some((r) => r.id === o.salesId)));
});

test("研发首页没有落点；没有落点数据时各岗位首页照旧", async () => {
  assert.doesNotMatch((await render(3)).html, /落点|月底前该来的单/);
  for (const role of [0, 1, 2]) {
    const { html } = await render(role, (s) => { delete s.landing; return s; });
    assert.doesNotMatch(html, /落点|月底前该来的单/);
    if (role) assert.match(html, /<span>目标达成<\/span>/);
  }
});

test("暂不推算：历史太短、节日无可比、记录太差或太少时不显示落点，先给已接单、目标、上月实际和该来的单", async () => {
  const short = (s) => {
    Object.assign(s.landing, { state: "short", months: 5, replays: [], judged: [] });
    s.landing.cells.forEach((c) => Object.assign(c, { forecast: [], actual: [], last: [], expected: 0, early: 0 }));
    s.landing.orders = s.landing.orders.map(({ chance, amount, expected, ...o }) => o);
    return s;
  };
  const shortHtml = (await render(1, short)).html;
  const a = block(shortHtml);
  assert.match(a, /<strong>暂不推算<\/strong> 出库历史只有 5 个完整月/);
  assert.match(a, /至少需要 9 个月，还差 4 个月/);
  // The first figure is what is known, not the words "暂不推算".
  assert.match(a, /<div class="landFigures"><div><span>本月已接单<\/span><strong>[\d.]+ 万<\/strong>/);
  assert.match(a, /<span>距目标<\/span><strong>[\d.]+ 万<\/strong><small>只按已有的数算，不含推算<\/small>/);
  assert.match(shortHtml, /<span>上月全月<\/span><strong>[\d.]+ 万<\/strong>/);
  assert.match(a, /月底前该来的单 <span>\d+<\/span>/);
  assert.doesNotMatch(a, /±|把握|推算落点|<span class="cap">系统推算<\/span>/);

  const festival = block((await render(2, (s) => { Object.assign(s.landing, { state: "festival", festival: "春节" }); return s; })).html);
  assert.match(festival, /春节备货月，没有上一年同一节日的出库可比/);
  assert.doesNotMatch(festival, /±|推算落点/);

  // Both methods far off (forecast inflated, and last month's figures too): nothing is shown as a landing.
  const poor = block((await render(1, (s) => {
    s.landing.cells.forEach((c) => { c.forecast = c.forecast.map((x) => x * 1.6); c.last = c.last.map((x) => x * 1.7); });
    return s;
  })).html);
  assert.match(poor, /<strong>暂不推算<\/strong> 过去 12 个月的月初推算与实际平均相差 [\d.]+%，超过 15% 的上限/);
  assert.doesNotMatch(poor, /±|推算落点/);

  const sparse = block((await render(1, (s) => { s.landing.state = "sparse"; return s; })).html);
  assert.match(sparse, /能看出补货节奏的客户太少/);

  // Fewer judged months than the minimum (festival months without an earlier season are not judged).
  const thin = block((await render(1, (s) => { s.landing.judged = s.landing.judged.map((_, i) => i < 4); return s; })).html);
  assert.match(thin, /能和实际对上的月份只有 4 个，不足 6 个/);
  assert.doesNotMatch(thin, /±|推算落点/);
});

test("规则：按节奏推算的记录不比照搬上月好，就用上月；界面写明用的是哪种、凭什么", async () => {
  const figures = (b) => ({
    landing: Number(/推算落点<\/span><strong>([\d.]+) 万/.exec(b)[1]),
    dealer: /<span>经销商<\/span><b>([\d.]+) 万<\/b><small>已接单 ([\d.]+) \+ (预计|余下天数按上月日均) ([\d.]+)<\/small><small>([^<]+)</.exec(b),
    terminal: /<span>终端客户<\/span><b>([\d.]+) 万<\/b><small>已接单 ([\d.]+) \+ (预计|余下天数按上月日均) ([\d.]+)<\/small><small>([^<]+)</.exec(b),
  });
  const before = figures(block((await render(1)).html));
  assert.equal(before.dealer[3], "预计");
  assert.match(before.dealer[5], /^按补货节奏推算 · 过去 12 个月偏差：按节奏 [\d.]+%，照搬上月 [\d.]+%$/);

  // Make the rhythm method's record for distributors worse than copying last month; terminals untouched.
  const worse = (s) => {
    s.landing.cells.filter((c) => c.ch === 1).forEach((c) => (c.forecast = c.forecast.map((x, i) => x * (i % 2 ? 1.45 : 0.6))));
    return s;
  };
  const snap = worse(structuredClone(snapshot(demo, 1, meta)));
  const after = figures(block((await render(1, worse)).html));
  assert.equal(after.dealer[3], "余下天数按上月日均");
  assert.match(after.dealer[5], /^按上月实际 [\d.]+ 万 · 过去 12 个月偏差：按节奏 [\d.]+%，照搬上月 [\d.]+%，节奏没有更准$/);
  const [, rhythmPct, lastPct] = /按节奏 ([\d.]+)%，照搬上月 ([\d.]+)%/.exec(after.dealer[5]).map(Number);
  assert.ok(rhythmPct >= lastPct);
  // 经销 = taken so far + last month's actual × the share of the month still to come.
  const dealers = snap.sales.filter((r) => r.area === 0 && r.ch === 1);
  const prev = snap.landing.cells.filter((c) => c.area === 0 && c.ch === 1).reduce((x, c) => x + c.prev, 0);
  const taken = dealers.reduce((x, r) => x + r.now[0], 0);
  assert.ok(Math.abs(Number(after.dealer[1]) * 10 - (taken + (prev * 16) / 31)) < 0.6, "12 月 15 日，余下 16/31");
  // Terminals keep the rhythm method and their figure; the headline is the sum of the two.
  assert.deepEqual(after.terminal.slice(1), before.terminal.slice(1));
  assert.ok(Math.abs(Number(after.dealer[1]) + Number(after.terminal[1]) - after.landing) < 0.11);
  assert.notEqual(after.landing, before.landing);

  // No record at all for a channel: nothing to win on, last month is used.
  const none = figures(block((await render(1, (s) => {
    s.landing.cells.filter((c) => c.ch !== 1).forEach((c) => Object.assign(c, { forecast: c.forecast.map(() => 0), actual: c.actual.map(() => 0), last: c.last.map(() => 0) }));
    return s;
  })).html));
  assert.equal(none.terminal[5], "没有可对照的记录，按上月");
});

test("区间：取月初推算的历史偏差，月中不收窄，且不超过还没到的部分", async () => {
  const read = (b) => {
    const m = /过去月初推算平均偏差 ([\d.]+)%，约 ±([\d.]+) 万/.exec(b);
    return { error: Number(m[1]), half: Number(m[2]), landing: Number(/推算落点<\/span><strong>([\d.]+) 万/.exec(b)[1]), open: Number(/月底前预计 ([\d.]+) 万/.exec(b)[1]) };
  };
  const now = read(block((await render(1)).html));
  assert.ok(Math.abs(now.half - Math.min((now.error / 100) * now.landing, now.open)) < 0.25);
  // Almost nothing left to come: the band cannot be wider than what is still open.
  const late = read(block((await render(1, (s) => { s.landing.cells.forEach((c) => (c.expected = c.expected * 0.05)); return s; })).html));
  assert.ok(late.half <= late.open + 0.05 && late.half < now.half);
});

test("该来的单：已过惯常日的排最前，其后按金额；断崖预警的客户带标记，把握不是十成", async () => {
  const { html, app: a, root } = await render(1);
  a.S.allLanding = true;
  a.draw();
  const b = block(root.innerHTML);
  const rows = b.split('<div class="landRow" role="row">').slice(1);
  assert.ok(rows.length >= 8);
  const late = rows.map((r) => /已晚 \d+ 天/.test(r));
  assert.ok(late[0], "演示里有超期的单，且排第一");
  assert.ok(late.every((x, i) => !x || i === 0 || late[i - 1]), "超期的单连续排在最前");
  const amounts = rows.map((r) => Number(/class="worth">([\d.]+) 万/.exec(r)[1]));
  const firstOnTime = late.indexOf(false);
  for (let i = firstOnTime + 1; i < rows.length; i++) assert.ok(amounts[i] <= amounts[i - 1]);
  const odds = rows.map((r) => Number(/class="counted"><b[^>]*>(\d+)%/.exec(r)[1]));
  assert.ok(Math.max(...odds) < 100 && Math.min(...odds) < 75 && Math.max(...odds) - Math.min(...odds) >= 20, "把握要有可信的分布：" + odds.join(" "));
  const flagged = rows.filter((r) => r.includes("断崖预警"));
  assert.ok(flagged.length >= 1);
  for (const r of flagged) assert.ok(Number(/class="counted"><b[^>]*>(\d+)%/.exec(r)[1]) < 95);
  assert.match(b, /<b class="neg">\d+ 张已过惯常日<\/b>，合计约 [\d.]+ 万，排在最前/);
  assert.match(html, /查看全部 \d+ 张/);
});

test("演示数据自洽：落点引擎看到的本月金额就是页面上的本月已接单，不会把同一张单算两次", async () => {
  const { demoShipments, withOrdersTaken } = await import("../demo/shipments.mjs");
  const { customerCode } = await import("../server/data/sources/fixture.mjs");
  const month = meta.asOf.slice(0, 7);
  const ships = withOrdersTaken(demoShipments(fixtures, meta), fixtures, meta);
  const seen = new Map();
  for (const x of ships) if (x.month === month) seen.set(x.customerCode, (seen.get(x.customerCode) ?? 0) + x.amount);
  for (const r of fixtures.sales) {
    assert.equal(seen.get(customerCode(r.id)) ?? 0, r.now[0], r.client);
  }
  for (const x of ships) if (x.month === month) assert.ok(x.lastOrderDate >= month + "-01" && x.lastOrderDate <= meta.asOf);
  // Every customer the demo lists as still to order has no order after its usual date.
  for (const o of demo.landing.orders) assert.ok(o.due <= demo.landing.monthEnd);
  // A believable history: some orders late, a few missed; never "always on the day".
  assert.ok(demo.landing.orders.some((o) => o.chance < 0.75) && demo.landing.orders.every((o) => o.chance < 1));
});

test("缺目标、无上年基期、没有待来的单、落点高于目标、数据过期都能渲染", async () => {
  const noTarget = block((await render(1, (s) => { s.meta.monthlyTargets = s.meta.monthlyTargets.map(() => 0); return s; })).html);
  assert.match(noTarget, /<span>目标<\/span><strong>未设<\/strong>/);
  assert.doesNotMatch(noTarget, /缺口|超出目标/);

  const noPrior = (await render(1, (s) => { s.meta.dataQuality = { priorYear: false }; return s; })).html;
  assert.match(block(noPrior), /推算落点/);
  assert.match(noPrior, /无基期/);

  const none = block((await render(1, (s) => { s.landing.orders = []; s.landing.cells.forEach((c) => Object.assign(c, { expected: 0, early: 0 })); return s; })).html);
  assert.match(none, /月底前已无预计/);
  assert.match(none, /按补货节奏，月底前没有该来的单/);

  const low = block((await render(1, (s) => { s.meta.monthlyTargets = s.meta.monthlyTargets.map(() => 2000); return s; })).html);
  assert.match(low, /<span>缺口<\/span><strong><b class="neg">[\d.]+ 万<\/b>/);
  const high = block((await render(1, (s) => { s.meta.monthlyTargets = s.meta.monthlyTargets.map(() => 300); return s; })).html);
  assert.match(high, /<span>超出目标<\/span><strong><b class="pos">[\d.]+ 万<\/b>/);
  // A gap or a surplus smaller than the usual miss is said to be uncertain, not stated as fact.
  const close = block((await render(1, (s) => { s.meta.monthlyTargets = s.meta.monthlyTargets.map((x) => x * 0.69); return s; })).html);
  assert.match(close, /在偏差范围内/);

  const stale = block((await render(1, (s) => { Object.assign(s.meta, { stale: true, loadedAt: "2026-12-15T02:00:00.000Z" }); return s; }, "staff")).html);
  assert.match(stale, /数据源暂不可用，以上按 2026-12-15T02:00:00.000Z 的数据推算/);

  const rep = (await render(0, (s) => { s.landing.orders = []; return s; })).html;
  assert.match(rep, /按补货节奏，月底前没有该来的单/);
});

test("口径用词跟随金额口径：净出库额模式写金蝶出库和已出库", async () => {
  const { html } = await render(1, (s) => { s.meta.amountBasis = "net-shipments"; return s; }, "staff");
  const b = block(html);
  assert.match(b, /金蝶出库 · 截至 2026-12-15/);
  assert.match(b, /已出库 [\d.]+ 万/);
  assert.doesNotMatch(b, /已接单|订单记录/);
});
