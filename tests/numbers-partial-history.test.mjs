// Numbers on INCOMPLETE history. The demo and the default rehearsal set carry
// three full years, so a figure that silently shrinks or inflates when history
// starts part-way through a comparison period never shows there. Each case
// below cuts the shipment history at a month, sends the tables through the
// real pipeline, renders every screen of every role, and compares what is
// shown with a figure recomputed here from the raw rows:
//   - a year-over-year figure appears only when history covers the whole
//     period it is compared with, and then it equals the recomputed value;
//   - otherwise the screen says 无基期 / 暂无, and never calls a customer new.
import test from "node:test";
import assert from "node:assert/strict";
import { world, mount, screens } from "./support/staff-world.mjs";

const AS_OF = "2026-12-15";
const OPTIONS = { customers: 200, asOf: AS_OF };
const KEY_ACCOUNT_WAN = 100; // settings.keyAccountWan of the synthetic set
const SHARE = 15 / 31; // elapsed share of December on the 15th

const one = (x) => (Math.round(x * 10) / 10).toFixed(1);
const yoy = (now, prior) => (now / prior - 1) * 100;
const signed = (text) => Number(text.replace("%", ""));

/** Figures recomputed from raw rows for one set of customers; independent of server/data/shipments.mjs. */
function recompute(tables, codes) {
  const mine = new Set(codes);
  const out = { now: [0, 0], prior: [0, 0], lastYear: new Map(), firstMonth: new Map() };
  for (const s of tables.shipments) {
    if (!mine.has(s.customerCode)) continue;
    const m = s.month;
    if (m === "2026-12") out.now[0] += s.amount;
    if (m >= "2026-10" && m <= "2026-12") out.now[1] += s.amount;
    if (m === "2025-12") {
      out.prior[0] += s.amount * SHARE;
      out.prior[1] += s.amount * SHARE;
    }
    if (m === "2025-10" || m === "2025-11") out.prior[1] += s.amount;
    if (m.startsWith("2025-")) out.lastYear.set(s.customerCode, (out.lastYear.get(s.customerCode) ?? 0) + s.amount);
    if (!(out.firstMonth.get(s.customerCode) <= m)) out.firstMonth.set(s.customerCode, m);
  }
  out.keyAccounts = [...out.lastYear.values()].filter((v) => Math.round(v * 100) / 1000 >= KEY_ACCOUNT_WAN).length;
  out.newThisYear = [...out.firstMonth.values()].filter((m) => m >= "2026-01").length;
  return out;
}

const scopeOf = (tables, staffCode) => {
  const person = tables.staff.find((s) => s.code === staffCode);
  return tables.customers
    .filter((c) => (person.role === 0 ? c.ownerCode === staffCode : person.role === 1 ? c.regionCode === person.regionCode : true))
    .map((c) => c.code);
};

// A comparison with last year, as it reads on screen.
const COMPARISON = /(?:去年|上年)同期[ |]*-?\d|同比(?:增减|净增)?[ |]*[+-]\d|同期无订单/;

// history from → what the data can support at 2026-12-15
const CASES = [
  { from: "2026-08", label: "约 5 个月历史（试点起步）", month: false, quarter: false, year: false },
  { from: "2025-12", label: "13 个月历史", month: true, quarter: false, year: false },
  { from: "2025-11", label: "历史从上年同季度中间开始", month: true, quarter: false, year: false },
  { from: "2025-10", label: "历史覆盖上年同季度，不覆盖上年全年", month: true, quarter: true, year: false },
  { from: "2025-01", label: "历史覆盖上一完整自然年", month: true, quarter: true, year: true },
];

for (const c of CASES)
  test(`历史不完整：${c.label}（自 ${c.from}）只显示数据支持的数字`, async () => {
    const full = await world(OPTIONS);
    const cut = await world(OPTIONS, (t) => {
      t.shipments = t.shipments.filter((s) => s.month >= c.from);
    });

    for (const role of [0, 1, 2, 3]) {
      const who = cut.first(role);
      const snapshot = await cut.snapshot(who);
      const app = await mount(snapshot);
      if (role === 3) {
        for (const [name, text] of screens(app, role)) assert.doesNotMatch(text, /undefined|NaN|Infinity/, name);
        continue;
      }
      const codes = scopeOf(cut.tables, who);
      // Truth comes from the FULL history: cutting history must never change a
      // figure, it may only withdraw it.
      const truth = recompute(full.tables, codes);
      const seen = recompute(cut.tables, codes);

      let newBadges = 0;
      for (const [name, text, html] of screens(app, role)) {
        assert.doesNotMatch(text, /undefined|NaN|Infinity/, name);
        const covered = name.endsWith("/q1") ? c.quarter : c.month;
        if (!covered) assert.doesNotMatch(text, COMPARISON, `${name}: 历史不覆盖对比期间，不应出现同比或同期数字`);
        if (!c.year) {
          assert.doesNotMatch(text, /本年新增/, `${name}: 历史不足一年，不能把客户称为本年新增`);
          assert.doesNotMatch(text, /大客户[ |]*\d+ ?户?[ |]/, `${name}: 大客户户数应为暂无`);
          assert.doesNotMatch(html, /class="tier t\d"/, `${name}: 不应给出服务分级`);
          assert.doesNotMatch(text, /上年净(?:采购|出库额)[ |]*\d/, `${name}: 不应显示上年净额`);
        }
        if (role === 0 && /^t\d\/plans\/q0$/.test(name)) newBadges += text.split("本年新增").length - 1;

        // Headline year-over-year figures against the recomputation.
        if (role !== 0 && /^t0\/home\/q[01]$/.test(name)) {
          const q = Number(name.at(-1));
          const head = /本期订单 \| ([\d.]+) 万 \| 同比 ([^|]+) \|/.exec(text);
          assert.ok(head, name + ": 概览卡片");
          assert.equal(head[1], one(seen.now[q] / 10), name + ": 本期订单");
          if (covered) assert.ok(Math.abs(signed(head[2]) - yoy(truth.now[q], truth.prior[q])) < 0.11, `${name}: 同比 ${head[2]}，重算 ${one(yoy(truth.now[q], truth.prior[q]))}%`);
          else assert.equal(head[2].trim(), "无基期", name);
          const key = /大客户 \| ([^|]+) \|/.exec(text)[1].trim();
          assert.equal(key, c.year ? truth.keyAccounts + " 户" : "暂无", name + ": 大客户");
        }
      }
      if (role === 0) assert.equal(newBadges, c.year ? seen.newThisYear : 0, "本年新增户数");
      assert.deepEqual(
        [snapshot.meta.dataQuality.priorYear, snapshot.meta.dataQuality.priorYearQuarter, snapshot.meta.dataQuality.priorCalendarYear, snapshot.meta.dataQuality.historyFrom],
        [c.month, c.quarter, c.year, c.from],
      );
      if (!c.year && role === 0) {
        app.openPage("plans", 1);
        assert.match(app.text(), new RegExp(`出库历史自 ${Number(c.from.slice(0, 4))} 年 ${Number(c.from.slice(5))} 月起，未覆盖上一完整自然年`));
        assert.match(app.text(), /分级暂无/);
      }
    }
  });

// A five-month book on 31 December and on 1 January: the old rule flipped
// "everyone is new" to "nobody is new" overnight and took Aug-Dec for "last
// year". Nothing about the customers changed, so nothing on screen may.
test("跨年当天：5 个月历史在 12 月 31 日和 1 月 1 日都不给出大客户、上年净额和新客", async () => {
  for (const asOf of ["2026-12-31", "2027-01-01"]) {
    const w = await world({ ...OPTIONS, asOf }, (t) => {
      t.shipments = t.shipments.filter((s) => s.month >= "2026-08");
    });
    for (const role of [0, 1, 2]) {
      const snapshot = await w.snapshot(w.first(role));
      assert.deepEqual(
        [snapshot.meta.dataQuality.priorYear, snapshot.meta.dataQuality.priorYearQuarter, snapshot.meta.dataQuality.priorCalendarYear],
        [false, false, false], asOf,
      );
      assert.equal(snapshot.sales.filter((r) => r.isNew).length, 0, asOf + ": 新客");
      assert.equal(snapshot.sales.filter((r) => Number.isFinite(r.priorYearWan)).length, 0, asOf + ": 上年净额");
      const app = await mount(snapshot);
      for (const [name, text, html] of screens(app, role, { details: 6 })) {
        assert.doesNotMatch(text, /undefined|NaN|Infinity/, name);
        assert.doesNotMatch(text, COMPARISON, `${asOf} ${name}`);
        assert.doesNotMatch(text, /本年新增/, `${asOf} ${name}`);
        assert.doesNotMatch(text, /大客户[ |]*\d+ ?户?[ |]/, `${asOf} ${name}`);
        assert.doesNotMatch(html, /class="tier t\d"/, `${asOf} ${name}`);
      }
      if (role !== 0) {
        app.openPage("home", 0);
        assert.match(app.text(), /大客户 \| 暂无 \| 出库历史自 2026 年 8 月起，未覆盖上一完整自然年/, asOf);
      }
    }
  }
});

test("历史完整时数字不变：三年历史的大客户和新客与重算一致，从未出库的客户不算新客", async () => {
  const w = await world(OPTIONS, (t) => {
    const never = t.customers[0].code; // a customer on file that has never shipped
    t.shipments = t.shipments.filter((s) => s.customerCode !== never);
  });
  const who = w.first(2);
  const snapshot = await w.snapshot(who);
  const truth = recompute(w.tables, scopeOf(w.tables, who));
  assert.equal(snapshot.sales.filter((r) => r.isNew).length, truth.newThisYear);
  assert.equal(snapshot.sales.filter((r) => r.priorYearWan >= KEY_ACCOUNT_WAN).length, truth.keyAccounts);
  // A customer that never shipped is not a new customer.
  const silent = w.tables.customers.filter((c) => !truth.firstMonth.has(c.code)).map((c) => c.name);
  assert.equal(silent.length, 1);
  for (const r of snapshot.sales) if (silent.includes(r.client)) assert.equal(r.isNew, false, r.client);
  assert.deepEqual(
    [snapshot.meta.dataQuality.priorYear, snapshot.meta.dataQuality.priorYearQuarter, snapshot.meta.dataQuality.priorCalendarYear],
    [true, true, true],
  );
});
