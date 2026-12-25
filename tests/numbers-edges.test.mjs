// Numbers on data that is NOT complete or tidy. The demo gives every customer
// one record of each kind, every column and no returns, so a figure whose
// definition or population is wrong still looks right there. Each case below
// alters the raw source tables (columns missing, net returns, a customer in
// another region, families renamed), sends them through the real pipeline,
// renders the built front end, and checks:
//   - a figure the data cannot support reads 暂无 (never a confident zero, NaN
//     or a percentage on a non-positive base);
//   - a headline count equals the list it opens, for every role;
//   - figures that should share a basis agree with a recomputation from raw rows.
import test from "node:test";
import assert from "node:assert/strict";
import { world, mount } from "./support/staff-world.mjs";
import { overdueDays } from "../src/caseRules.js";

const OPTIONS = { customers: 200, asOf: "2026-12-15" };
const SHARE = 15 / 31;
const one = (x) => (Math.round(x * 10) / 10).toFixed(1);
const cellsOf = (label) => label.split("|").map((s) => s.trim()).filter(Boolean);

const regionOf = (tables, staffCode) => tables.staff.find((s) => s.code === staffCode).regionCode;
const board = (app, role, track) => {
  app.openPage("home", track);
  if (role === 1 || role === 2) app.S.expandSales = true;
  app.draw();
};
const tile = (app, title) => {
  const b = app.buttons().find((x) => x.cls.split(" ").includes("tile") && x.label.startsWith(title));
  return b && { ...b, cells: cellsOf(b.label) };
};
// A staff snapshot declares which optional sources exist (meta.has), and a tile
// whose whole source is absent is not drawn at all (src/presence.js). Without
// the declaration (the demo snapshot) the tile is drawn and must read 暂无.
const undeclared = (snap) => ({ ...snap, meta: { ...snap.meta, has: undefined } });
const listRows = (app) => {
  app.S.limit = 1e6;
  app.draw();
  return app.buttons().filter((b) => /^(item|caseLine|deskRow rec)\b/.test(b.cls)).length;
};

// ---------------------------------------------------------------- headline = list
/** Every count on a board tile or a rep KPI card must equal the list it opens. */
async function headlinesMatchLists(w, label) {
  let compared = 0;
  const reps = w.tables.staff.filter((s) => s.role === 0 && s.active !== false && !s.engineer).map((s) => s.code);
  for (const who of reps) {
    const app = await mount(await w.snapshot(who));
    for (const track of [1, 2]) {
      app.openPage("home", track);
      const cards = app.buttons().filter((b) => b.cls.split(" ").includes("kpi"));
      for (let i = 0; i < cards.length; i++) {
        app.openPage("home", track);
        const card = app.buttons().filter((b) => b.cls.split(" ").includes("kpi"))[i];
        const [name, value, note = ""] = cellsOf(card.label);
        const want =
          /^(?:成交|净出库额为正) (\d+) 户$/.exec(note)?.[1] ??
          /^(\d+)(?:户|家|项)$/.exec(value)?.[1] ??
          /(?:首单|寄样) (\d+) (?:家|项)$/.exec(note)?.[1];
        if (want === undefined) continue;
        app.actions[card.index]();
        const head = /· (\d+) 条 ·/.exec(app.text());
        assert.ok(head, `${label} ${who} t${track} ${name}: 列表标题`);
        assert.equal(Number(head[1]), Number(want), `${label} ${who} t${track} ${name}: 卡片 ${want}，列表标题 ${head[1]} 条`);
        assert.equal(listRows(app), Number(want), `${label} ${who} t${track} ${name}: 卡片 ${want}，列表行数不同`);
        compared++;
      }
    }
  }
  for (const role of [1, 2, 3]) {
    const app = await mount(await w.snapshot(w.first(role)));
    for (const track of [0, 1, 2]) {
      board(app, role, track);
      const titles = app.buttons().filter((b) => b.cls.split(" ").includes("tile")).map((b) => cellsOf(b.label)[0]);
      for (const title of titles) {
        board(app, role, track);
        const t = tile(app, title);
        const want = /^(\d+)(?:户|家|项)$/.exec(t.cells[1])?.[1] ?? /共 (\d+) 项$/.exec(t.cells[2] ?? "")?.[1];
        if (want === undefined) continue;
        app.actions[t.index]();
        assert.equal(listRows(app), Number(want), `${label} 岗位 ${role} t${track} ${title}: 卡片 ${want}，列表行数不同`);
        compared++;
      }
    }
  }
  return compared;
}

test("各岗位的户数、项数卡片与点开的列表一致（完整数据）", async () => {
  const compared = await headlinesMatchLists(await world(OPTIONS), "完整");
  assert.ok(compared >= 40, "compared " + compared);
});

// A deliberately untidy set: what a first real import looks like.
function untidy(t) {
  const regions = t.regions.map((r) => r.code);
  // the largest customer of another region's rep is located in the first region
  const other = t.customers.filter((c) => c.regionCode !== regions[0]).sort((a, b) => b.priorYearNetWan - a.priorYearNetWan)[0];
  other.regionCode = regions[0];
  // every second customer has no replenishment interval and no price
  t.customerMetrics.forEach((m, i) => {
    if (i % 2) for (const f of ["intervalDays", "lateDays", "guidePrice", "price"]) delete m[f];
  });
  // every third supply case has no stock count, every third usage case no usage
  t.engagements.filter((e) => e.type === 0).forEach((e, i) => {
    if (i % 3 === 0) e.stock = e.sold = null;
  });
  t.engagements.filter((e) => e.type === 2).forEach((e, i) => {
    if (i % 3 === 0) {
      delete e.usage;
      delete e.base;
    }
  });
  // a third of the customers that have a supply case lose it: orders without a stock or usage record
  const drop = new Set(t.engagements.filter((e) => e.type % 2 === 0).filter((_, i) => i % 3 === 1).map((e) => e.code));
  t.engagements = t.engagements.filter((e) => !drop.has(e.code));
  for (const name of ["dealerBets", "caseTasks"]) if (t[name]) t[name] = t[name].filter((r) => !drop.has(r.engagementCode));
  return other;
}

test("各岗位的户数、项数卡片与点开的列表一致（跨区客户、缺列、缺记录）", async () => {
  let moved;
  const w = await world(OPTIONS, (t) => {
    moved = untidy(t);
  });
  const compared = await headlinesMatchLists(w, "不完整");
  assert.ok(compared >= 40, "compared " + compared);

  // The region manager now sees a rep of another region. In a list of target
  // rates that person is an amount marked 无目标, never a bare number among %.
  const manager = w.tables.staff.find((s) => s.role === 1 && s.regionCode === w.tables.regions[0].code).code;
  const app = await mount(await w.snapshot(manager));
  board(app, 1, 0);
  const owner = w.tables.staff.find((s) => s.code === moved.ownerCode).name;
  const ranks = app.buttons().filter((b) => b.cls.split(" ").includes("rank")).map((b) => cellsOf(b.label));
  assert.match(app.text(), /团队目标达成率/);
  assert.ok(ranks.some((r) => r.includes(owner)), "the other region's rep is listed");
  for (const r of ranks) assert.match(r.at(-1), /%$|无目标$/, r.join(" "));
  assert.match(ranks.find((r) => r.includes(owner)).at(-1), /万 · 无目标$/);
  assert.equal(ranks.at(-1).includes(owner), true, "people without a target come last");
});

// ---------------------------------------------------------------- missing columns
test("源表没有补货间隔时，补货偏晚显示暂无而不是 0 户", async () => {
  // 800 customers: at 200 no dealer of the seeded set is past the due line.
  const none = await world({ ...OPTIONS, customers: 800 }, (t) => {
    for (const m of t.customerMetrics) {
      delete m.intervalDays;
      delete m.lateDays;
    }
  });
  // The server still raises 补货到期 from the shipment rhythm. The manager's tile
  // counts exactly those customers: what the reps' cards show, not a zero.
  // Cards start at the due line (1.5 × the usual interval), so they are few:
  // take the first region that has one.
  let who, onCards = 0;
  for (const manager of none.tables.staff.filter((s) => s.role === 1 && s.active !== false)) {
    const reps = none.tables.staff.filter((s) => s.role === 0 && s.regionCode === manager.regionCode && !s.engineer);
    let n = 0;
    for (const rep of reps) {
      const mine = await none.snapshot(rep.code);
      n += new Set(mine.signals.filter((s) => s.kind === "replenish" && mine.sales.find((r) => r.id === s.salesId)?.ch === 1).map((s) => s.salesId)).size;
    }
    if (n > 0) { who = manager.code; onCards = n; break; }
  }
  assert.ok(onCards > 0, "the case needs replenish cards");
  const withSignals = await none.snapshot(who);
  let app = await mount(withSignals);
  board(app, 1, 0);
  let t = tile(app, "补货偏晚客户");
  assert.equal(t.cells[1], onCards + "户", "tile " + t.label + " vs cards " + onCards);
  assert.match(t.cells[2], /与业务员首页提示同源$/);
  app.actions[t.index]();
  assert.equal(listRows(app), onCards);
  assert.doesNotMatch(app.text(), /undefined|NaN/);
  assert.match(app.text(), /惯常 \d+ 天补货/, "each row carries the reason shown on the card");

  // No interval field and no signals: nothing can be said. The source is
  // declared absent, so the tile is not drawn; undeclared, it reads 暂无.
  const { signals: _none, ...bare } = withSignals;
  app = await mount(bare);
  board(app, 1, 0);
  assert.equal(tile(app, "补货偏晚客户"), undefined, "no source at all: no tile");
  app = await mount(undeclared(bare));
  board(app, 1, 0);
  t = tile(app, "补货偏晚客户");
  assert.equal(t.cells[1], "暂无", t.label);
  assert.match(t.cells[2], /^\d+ 户经销客户均无补货间隔数据$/);
  assert.doesNotMatch(t.label, /0户|0\.0%/);
  app.actions[t.index]();
  assert.match(app.text(), /源数据暂无补货间隔，无法判断是否偏晚/);
  assert.equal(listRows(app), 0);

  // Half of the dealers carry the field: the count and its base are those dealers.
  const half = await world(OPTIONS, (t) => {
    t.customerMetrics.forEach((m, i) => {
      if (i % 2) {
        delete m.intervalDays;
        delete m.lateDays;
      }
    });
  });
  who = half.first(1);
  const dealers = half.tables.customers.filter((c) => c.channel === 1 && c.regionCode === regionOf(half.tables, who)).map((c) => c.code);
  const metrics = half.tables.customerMetrics.filter((m) => dealers.includes(m.customerCode));
  const timed = metrics.filter((m) => Number.isFinite(m.intervalDays));
  assert.ok(timed.length > 0 && timed.length < dealers.length, "the case needs both kinds of dealers");
  // Late = past the due line every page shares: days since the last order
  // beyond interval × policy.signals.lateRatio (src/caseRules.js overdueDays).
  const snap = await half.snapshot(who);
  const ratio = snap.meta.policy.signals.lateRatio;
  const late = snap.sales.filter((r) => r.ch === 1 && Number.isFinite(r.interval) && overdueDays(r.age, r.interval, ratio) > 0);
  assert.equal(snap.sales.filter((r) => r.ch === 1 && Number.isFinite(r.interval)).length, timed.length);
  assert.ok(late.length > 0 && late.length < timed.length, "the case needs dealers on both sides of the due line");
  app = await mount(snap);
  board(app, 1, 0);
  t = tile(app, "补货偏晚客户");
  assert.equal(t.cells[1], late.length + "户", t.label);
  assert.equal(t.cells[2], `占有补货间隔的 ${timed.length} 户的 ${one((late.length / timed.length) * 100)}% · 另 ${dealers.length - timed.length} 户暂无间隔`);
});

test("源表没有用量、库存或价格时，对应卡片显示暂无", async () => {
  const w = await world(OPTIONS, (t) => {
    for (const e of t.engagements) {
      delete e.usage;
      delete e.base;
      if (e.type === 0) e.stock = e.sold = null;
    }
    for (const m of t.customerMetrics) {
      delete m.guidePrice;
      delete m.price;
    }
  });
  // Declared absent (staff): none of these tiles or cards is drawn.
  for (const role of [1, 2]) {
    const app = await mount(await w.snapshot(w.first(role)));
    for (const [track, name] of [[2, "用量下降"], [1, "需优先补货"], [0, "价格实现率"]]) {
      board(app, role, track);
      assert.equal(tile(app, name), undefined, name + " 不应出现");
    }
  }
  const declared = await mount(await w.snapshot(w.first(0)));
  for (const [track, name] of [[1, "应补未补"], [2, "用量下降"]]) {
    declared.openPage("home", track);
    assert.equal(declared.buttons().some((b) => b.cls.split(" ").includes("kpi") && b.label.startsWith(name)), false, name + " 不应出现");
  }
  // Undeclared: drawn, and 暂无 instead of a confident zero.
  for (const role of [1, 2]) {
    const app = await mount(undeclared(await w.snapshot(w.first(role))));
    board(app, role, 2);
    let t = tile(app, "用量下降");
    assert.equal(t.cells[1], "暂无", t.label);
    assert.match(t.cells[2], /^\d+ 户均无用量记录$/);
    board(app, role, 1);
    t = tile(app, "需优先补货");
    assert.equal(t.cells[1], "暂无", t.label);
    assert.match(t.cells[2], /^\d+ 户库存均未报$/);
    if (role === 2) {
      board(app, role, 0);
      t = tile(app, "价格实现率");
      assert.deepEqual(t.cells.slice(1), ["暂无", "成交价或指导价不全"], t.label);
    }
  }
  const rep = await mount(undeclared(await w.snapshot(w.first(0))));
  for (const [track, name, why] of [[1, "应补未补", "暂无库存记录"], [2, "用量下降", "暂无用量记录"]]) {
    rep.openPage("home", track);
    const card = rep.buttons().find((b) => b.cls.split(" ").includes("kpi") && b.label.startsWith(name));
    assert.deepEqual(cellsOf(card.label).slice(1), ["暂无", why], card.label);
  }
});

// ---------------------------------------------------------------- net returns
test("同期为零或为负（净退货）时不显示百分比，其余客户的同比与重算一致", async () => {
  const rep = "S001";
  let returned, refunded;
  const w = await world(OPTIONS, (t) => {
    const mine = t.customers.filter((c) => c.ownerCode === rep);
    const sumOf = (code, month) => t.shipments.filter((s) => s.customerCode === code && s.month === month).reduce((a, s) => a + s.amount, 0);
    returned = mine.find((c) => sumOf(c.code, "2026-12") > 0 && sumOf(c.code, "2025-12") > 0); // last December becomes a net return
    refunded = mine.find((c) => c !== returned && sumOf(c.code, "2026-12") > 0 && sumOf(c.code, "2025-12") > 0); // this December becomes a net return
    const product = (code) => t.shipments.find((s) => s.customerCode === code).productCode;
    t.shipments = t.shipments.filter((s) => !(s.customerCode === returned.code && s.month === "2025-12") && !(s.customerCode === refunded.code && s.month === "2026-12"));
    t.shipments.push({ customerCode: returned.code, productCode: product(returned.code), month: "2025-12", amount: -20, orders: 1, lastOrderDate: "2025-12-05" });
    t.shipments.push({ customerCode: refunded.code, productCode: product(refunded.code), month: "2026-12", amount: -30, orders: 1, lastOrderDate: "2026-12-05" });
  });
  const snapshot = await w.snapshot(rep);
  const app = await mount(snapshot);
  const seen = { positive: 0, zero: 0, negative: 0 };
  for (const c of w.tables.customers.filter((x) => x.ownerCode === rep)) {
    let now = 0, prior = 0;
    for (const s of w.tables.shipments)
      if (s.customerCode === c.code) {
        if (s.month === "2026-12") now += s.amount;
        if (s.month === "2025-12") prior += s.amount * SHARE;
      }
    const row = snapshot.sales.find((r) => r.client === c.name);
    app.openPage("plans", row.ch === 1 ? 1 : 2, row.id);
    const shown = /订单同比 \| ([^|]+) \|/.exec(app.text())?.[1].trim();
    assert.ok(shown, c.name);
    if (Math.round(prior * 1000) > 0) {
      seen.positive++;
      assert.match(shown, /^[+-]?\d+\.\d%$/, c.name);
      const rate = (now / prior - 1) * 100; // amounts are kept to 0.001 千元, so allow that much on large ratios
      assert.ok(Math.abs(Number(shown.replace("%", "")) - rate) < 0.11 + Math.abs(rate) * 0.002, `${c.name}: ${shown}，重算 ${one(rate)}%`);
    } else {
      assert.doesNotMatch(shown, /\d%/, `${c.name}: 同期 ${one(prior / 10)} 万，不应有百分比（显示 ${shown}）`);
      if (Math.round(prior * 1000) < 0) {
        seen.negative++;
        assert.equal(shown, "同期为负，不计同比", c.name);
      } else seen.zero++;
    }
  }
  assert.ok(seen.positive > 0 && seen.zero > 0 && seen.negative === 1, JSON.stringify(seen));

  // The customer with a net return this month keeps its negative amount on screen.
  const row = snapshot.sales.find((r) => r.client === refunded.name);
  app.openPage("plans", row.ch === 1 ? 1 : 2, row.id);
  // The customer page now opens on the order book (pilot-customer-detail): the tile reads 本月至今.
  assert.match(app.text(), /本月至今 \| -3\.0 万 \|/);

  // Same rule in the rep's KPI list and on a manager's customer page.
  for (const track of [1, 2]) {
    app.openPage("home", track);
    app.S.queue = 9;
    app.draw();
    assert.doesNotMatch(app.text(), new RegExp(returned.name + "[^|]*\\|[^|]*\\|[^|]*-?\\d+\\.\\d%"));
  }
  const manager = w.tables.staff.find((s) => s.role === 1 && s.regionCode === returned.regionCode).code;
  const lead = await mount(await w.snapshot(manager));
  const theirs = lead.sales().find((r) => r.client === returned.name);
  Object.assign(lead.S, lead.freshPage(), { track: 0, channel: 0, detail: theirs });
  lead.draw();
  assert.doesNotMatch(lead.text(), /undefined|NaN|Infinity/);
});

// ---------------------------------------------------------------- product families
const OLD_NAMES = ["鲜香", "鸡类", "肉香", "高弹肉弹", "食味研", "甜味香精"];
const headerCells = (app) => /客户 \/ 已购产品族 \| (.*?) \| [^|]*\| \d+ 类 ·/.exec(app.text())?.[1].split(" | ");

test("产品族列名和列数来自主数据，不来自前端", async () => {
  const w = await world(OPTIONS);
  const names = w.tables.families.map((f) => f.name);
  const snapshot = await w.snapshot(w.first(0));
  assert.deepEqual(snapshot.meta.families, names);
  const app = await mount(snapshot);
  for (const track of [1, 2]) {
    app.openPage("analysis", track);
    assert.deepEqual(headerCells(app), names, "矩阵列名");
    for (const old of OLD_NAMES) assert.equal(app.text().includes(old), false, old);
    for (const name of names) assert.match(app.text(), new RegExp(name + " \\| \\d+ 户 \\|"), "产品族渗透：" + name);
  }

  // Six families instead of eight: six columns, no stray cells.
  const six = await world(OPTIONS, (t) => {
    const gone = new Set(t.families.slice(6).map((f) => f.code));
    t.families = t.families.slice(0, 6);
    t.customerFamilies = t.customerFamilies.filter((r) => !gone.has(r.familyCode));
    for (const c of t.customers) if (gone.has(c.mainFamilyCode)) delete c.mainFamilyCode;
  });
  const small = await mount(await six.snapshot(six.first(0)));
  small.openPage("analysis", 2);
  assert.deepEqual(headerCells(small), names.slice(0, 6));
  assert.doesNotMatch(small.text(), /undefined|NaN/);
});

test("产品族同期与客户合计同口径；口径不一致时产品族同比显示暂无", async () => {
  const w = await world(OPTIONS);
  const who = w.first(2);
  const snapshot = await w.snapshot(who);
  assert.equal(snapshot.meta.dataQuality.familyPrior, true);
  // Recomputed from raw rows: last December × 15/31, and Oct + Nov + that share.
  let month = 0, quarter = 0;
  for (const s of w.tables.shipments) {
    if (s.month === "2025-12") {
      month += s.amount * SHARE;
      quarter += s.amount * SHARE;
    }
    if (s.month === "2025-10" || s.month === "2025-11") quarter += s.amount;
  }
  const families = (q) => snapshot.sales.reduce((a, r) => a + (r.familyPeriods?.[q].old.reduce((x, y) => x + y, 0) ?? 0), 0);
  const customers = (q) => snapshot.sales.reduce((a, r) => a + r.old[q], 0);
  for (const [q, truth] of [[0, month], [1, quarter]]) {
    assert.ok(Math.abs(customers(q) - truth) < 1, `客户同期 q${q}: ${customers(q)} vs ${truth}`);
    // each family row is rounded to 0.1 千元
    assert.ok(Math.abs(families(q) - truth) / truth < 0.01, `产品族同期合计 q${q}: ${one(families(q))}，客户同期合计 ${one(truth)}`);
  }

  // A sync job that fills family priors with whole months: rows would contradict the headline.
  const whole = await world(OPTIONS, (t) => {
    for (const r of t.customerFamilies) r.monthPrior = Math.round((r.monthPrior / SHARE) * 10) / 10;
  });
  const rep = whole.first(0);
  const bad = await whole.snapshot(rep);
  assert.equal(bad.meta.dataQuality.familyPrior, false);
  const app = await mount(bad);
  for (const track of [1, 2]) {
    app.openPage("analysis", track);
    const rows = [...app.text().matchAll(/ \| (\d+) 户 \| ([\d.]+) 万 \| ([^|]+) \| \d+ 户 \|/g)];
    assert.equal(rows.length, 8, "产品族渗透表");
    for (const r of rows) assert.equal(r[3].trim(), "暂无", r[0]);
    assert.doesNotMatch(app.text(), /去年同期 [\d.]+ 万元/);
    // the customer headline itself is still comparable
    app.openPage("home", track);
    assert.match(app.text(), /订单额同比 \| (?:[+-]?\d+\.\d%|同期无订单|暂无)/);
  }
});

// ---------------------------------------------------------------- other
test("各月试样转化率按月份顺序排列", async () => {
  const w = await world(OPTIONS);
  const app = await mount(await w.snapshot(w.first(3)));
  for (const track of [0, 1, 2]) {
    app.openPage("home", track);
    const part = /各月试样转化率(.*?)转化率最低/.exec(app.text())?.[1] ?? "";
    const months = [...part.matchAll(/\| (\d+) 月 \|/g)].map((m) => Number(m[1]));
    assert.ok(months.length >= 2, "t" + track);
    assert.deepEqual(months, [...months].sort((a, b) => a - b), "t" + track);
  }
});
