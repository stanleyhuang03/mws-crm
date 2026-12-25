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
import { dayNumber, monthIndex } from "../server/data/signals.mjs";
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
  assert.deepEqual(landing.replays.at(-1), "2026-11");
  assert.ok(landing.orders.length > 20);
  assert.doesNotMatch(JSON.stringify(landing), /NaN|null,null|Infinity/);
});

test("没有出库表时不产生落点", () => {
  const { shipments, ...rest } = base.dataset;
  assert.equal(computeLanding({ dataset: rest, viewmodel: base.vm }), null);
});

test("落点可加：各单元的预计之和等于全部订单行的计入额", () => {
  const lines = landing.orders.reduce((s, o) => s + o.expected, 0);
  // Lines are rounded to 0.1 千元 each; cells are rounded after summing.
  assert.ok(Math.abs(sumCells(landing, "expected") - lines) < landing.orders.length * 0.06);
  for (const o of landing.orders) {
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
    assert.ok(Math.abs(m.groups["合计"].system - sumCells(landing, "forecast", i)) < landing.cells.length * 0.06);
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
  assert.equal(l.needed, FORECAST_POLICY.trackMonths + FORECAST_POLICY.warmupMonths);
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
    assert.doesNotMatch(text, /cells|forecast|actual|chance|expected|replays|state/);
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
    assert.match(b, /本月落点 <span class="cap">推算<\/span>/);
    assert.match(b, /推算落点/);
    assert.match(b, /区间 [\d.]+–[\d.]+ 万/);
    assert.match(b, /近 6 个月月初推算与实际平均相差 <strong>[\d.]+%<\/strong>，照搬上月为 [\d.]+%/);
    assert.match(b, /订单记录 · 截至 2026-12-15/);
    assert.match(b, /谁的单决定这个月/);
    assert.match(b, /经销商<b>[\d.]+ 万<\/b>/);
    assert.match(b, /终端客户<b>[\d.]+ 万<\/b>/);
    assert.match(b, /终端新项目的首单不推算、不计入/);
    assert.doesNotMatch(html, /<span>目标达成<\/span>/, "落点已含达成与时间进度，不再重复");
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

test("暂不推算：历史太短、节日无可比、记录太差时不显示落点，仍给出已接单和该来的单", async () => {
  const short = (s) => {
    Object.assign(s.landing, { state: "short", months: 5, replays: [], judged: [] });
    s.landing.cells.forEach((c) => Object.assign(c, { forecast: [], actual: [], last: [], expected: 0 }));
    s.landing.orders = s.landing.orders.map(({ chance, amount, expected, ...o }) => o);
    return s;
  };
  const a = block((await render(1, short)).html);
  assert.match(a, /<strong>暂不推算<\/strong> 出库历史只有 5 个完整月/);
  assert.match(a, /至少需要 9 个月，还差 4 个月/);
  assert.match(a, /按补货节奏，月底前该来的单/);
  assert.match(a, /本月已接单/);
  assert.doesNotMatch(a, /区间|把握|计入落点|<span class="cap">推算<\/span>/);

  const festival = block((await render(2, (s) => { Object.assign(s.landing, { state: "festival", festival: "春节" }); return s; })).html);
  assert.match(festival, /春节备货月，没有上一年同一节日的出库可比/);
  assert.doesNotMatch(festival, /区间|把握/);

  const poor = block((await render(1, (s) => { s.landing.cells.forEach((c) => (c.forecast = c.forecast.map((x) => x * 1.6))); return s; })).html);
  assert.match(poor, /<strong>暂不推算<\/strong> 近 6 个月的月初推算与实际平均相差 [\d.]+%，超过 15% 的上限（照搬上月为 [\d.]+%）/);
  assert.doesNotMatch(poor, /区间|把握/);

  const sparse = block((await render(1, (s) => { s.landing.state = "sparse"; return s; })).html);
  assert.match(sparse, /能看出补货节奏的客户太少/);
});

test("缺目标、无上年基期、没有待来的单、落点高于目标、数据过期都能渲染", async () => {
  const noTarget = block((await render(1, (s) => { s.meta.monthlyTargets = s.meta.monthlyTargets.map(() => 0); return s; })).html);
  assert.match(noTarget, /<span>目标<\/span><strong>未设<\/strong>/);
  assert.doesNotMatch(noTarget, /缺口|超出目标/);

  const noPrior = (await render(1, (s) => { s.meta.dataQuality = { priorYear: false }; return s; })).html;
  assert.match(block(noPrior), /推算落点/);
  assert.match(noPrior, /无基期/);

  const none = block((await render(1, (s) => { s.landing.orders = []; s.landing.cells.forEach((c) => (c.expected = 0)); return s; })).html);
  assert.match(none, /本月已无待来的单/);
  assert.match(none, /月底前没有按节奏该来的单/);

  const low = block((await render(1, (s) => { s.meta.monthlyTargets = s.meta.monthlyTargets.map(() => 2000); return s; })).html);
  assert.match(low, /<span>缺口<\/span><strong><b class="neg">[\d.]+ 万<\/b>/);
  const high = block((await render(1, (s) => { s.meta.monthlyTargets = s.meta.monthlyTargets.map(() => 300); return s; })).html);
  assert.match(high, /<span>超出目标<\/span><strong><b class="pos">[\d.]+ 万<\/b>/);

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
