// 源表缺字段时，任何岗位的任何页面都不能报错，也不能显示 undefined、NaN、Infinity；
// 上游文字（客户、产品、人员、原因……）只能按文字显示。
//
// 数据全部经过真实的 validateDataset 和 buildViewModel，再由构建后的前端渲染。
// 字段清单取自 schema 和映射示例：新增可选字段、可选数据表或映射列后，这里自动多出对应用例，不需要手工登记。
//
// 六项检查：试点形态（只有映射示例里的列）、字段齐全、逐个清空可选字段、部分行缺失、逐张去掉可选表、文字带 HTML 标记。
// 失败信息写明清空了哪个字段、哪个岗位、哪一屏、屏上是什么。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script, createContext } from "node:vm";
import { assemble as frontend } from "../scripts/build.mjs";
import { assemble as pipeline } from "../server/data/service.mjs";
import { principalFor, scopeSnapshot, authorizeCustomer, filterMatches } from "../server/data/scope.mjs";
import { computeSignals } from "../server/data/signals.mjs";
import { TABLES, OPTIONAL_TABLES } from "../server/data/schema.mjs";
import { fixtureTables } from "../server/data/sources/fixture.mjs";
import { demoShipments } from "../demo/shipments.mjs";
import { mount as mountMatches } from "../src/catalog/matches.js";

const json = async (path) => JSON.parse(await readFile(new URL("../" + path, import.meta.url)));
const [fixtures, masterdata, directory, mapping] = await Promise.all(
  ["demo/fixtures.json", "demo/masterdata.json", "demo/staff-directory.json", "config/bitable-mapping.example.json"].map(json),
);
const ROLES = [0, 1, 2, 3];

// ------------------------------------------------------------------ 数据
const fieldsOf = (table) =>
  Object.entries(TABLES[table].fields).flatMap(([name, spec]) =>
    spec.type === "record"
      ? Object.entries(spec.fields).map(([sub, s]) => ({ table, path: [name, sub], spec: s }))
      : [{ table, path: [name], spec }],
  );
const ALL_FIELDS = Object.keys(TABLES).flatMap(fieldsOf);
const get = (row, [a, b]) => (b ? row[a]?.[b] : row[a]);
const set = (row, [a, b], value) => {
  if (b) row[a] = { ...row[a], [b]: value };
  else row[a] = value;
};
const blank = (v) => v === undefined || v === null || v === "";

/** 少量客户，覆盖每个渠道和跟进类型；关联到其他客户的行按外键去掉。 */
function smallTables(perChannel, mateChannels = [1, 2, 3]) {
  const raw = structuredClone(fixtureTables({ fixtures, masterdata, directory }));
  const t = raw.tables;
  const rep = t.staff.find((s) => s.role === 0 && s.openId);
  const mate = t.staff.find((s) => s.role === 0 && s !== rep && s.regionCode === rep.regionCode);
  const some = (owner, channel, n) => t.customers.filter((c) => c.ownerCode === owner.code && c.channel === channel).slice(0, n);
  const picked = [...[1, 2, 3].flatMap((ch) => some(rep, ch, perChannel)), ...mateChannels.flatMap((ch) => some(mate, ch, 1))];
  const keep = {
    customers: new Set(picked.map((c) => c.code)),
    engagements: new Set(t.engagements.filter((e) => picked.some((c) => c.code === e.customerCode)).map((e) => e.code)),
  };
  t.customers = picked;
  const refs = { customerCode: "customers", engagementCode: "engagements" };
  for (const name of Object.keys(t))
    for (const [field, target] of Object.entries(refs))
      if (TABLES[name].fields[field]) t[name] = t[name].filter((r) => keep[target].has(r[field]));
  const seeAll = t.customers.map((c) => c.code);
  const seeRep = t.customers.filter((c) => c.ownerCode === rep.code).map((c) => c.code);
  t.trendSeries = [{ code: "TS1", customerCodes: seeAll }, { code: "TS2", customerCodes: seeRep }];
  t.trendPoints = t.trendSeries.flatMap((s) =>
    [0, 1].flatMap((period) => [1, 5, 9].map((offset) => ({ seriesCode: s.code, period, offset, now: 3 * offset, old: 2 * offset }))),
  );
  // 数据里提到的流程都登记上，界面才会画出表单入口。
  const flowNames = new Set([...t.caseTasks.map((r) => r.flow), ...t.engagements.map((r) => r.followUpFlow)].filter(Boolean));
  if (!t.flows.length) {
    raw.flowHosts = ["forms.example.invalid"];
    t.flows = [...flowNames].map((name, i) => ({ name, url: "https://forms.example.invalid/" + i, kind: "form" }));
  }
  // 演示数据没有用到的可选字段也补上取值，否则「逐个清空」是空转。
  const sample = { text: "示例", bool: true, date: "2026-11-20", int: 1, number: 1, enum: undefined };
  for (const { table, path, spec } of ALL_FIELDS) {
    if (table === "shipments" || spec.required || t[table].some((r) => !blank(get(r, path)))) continue;
    for (const r of t[table]) if (!spec.only || spec.only.includes(r.type)) set(r, path, sample[spec.type]);
  }
  return raw;
}

// base：试点形态、完整数据、转义三项检查用。lean：逐个清空字段要重画上百遍，用更小的一份。
const base = smallTables(5), lean = smallTables(2, [1]);
const shipments = demoShipments({ sales: fixtures.sales }, masterdata);
const known = new Set(base.tables.customers.map((c) => c.code));
const ownShipments = shipments.filter((s) => known.has(s.customerCode));

/** 真实的校验、组装、信号和按岗位裁剪；返回四个岗位的快照。 */
function snapshots(raw) {
  const { report, dataset, vm } = pipeline(raw);
  assert.equal(report.fatal, false);
  const signals = computeSignals({
    dataset: { ...dataset, shipments: dataset.shipments ?? ownShipments },
    viewmodel: vm, asOf: dataset.asOf, policy: dataset.policy.signals ?? {},
  });
  const out = ROLES.map((role) => {
    const who = dataset.staff.find((s) => s.role === role && principalFor(s.code, dataset) &&
      (role !== 0 || dataset.customers.some((c) => c.ownerCode === s.code)));
    // 清空人员的岗位、登录标识等字段后，这个岗位没有人能登录：没有界面可查。
    if (!who) return null;
    const principal = principalFor(who.code, dataset);
    return { principal, snap: scopeSnapshot(principal, vm, signals) };
  }).filter(Boolean);
  return { report, vm, roles: out };
}

/** 仅保留映射示例中出现的列。表和列都从配置读取。 */
function pilotTables(source = base.tables) {
  const names = (o) => Object.keys(o ?? {}).filter((k) => !k.startsWith("_"));
  const cut = (rows, fields) => rows.map((r) => Object.fromEntries(fields.filter((f) => !blank(r[f])).map((f) => [f, r[f]])));
  const { settings, tables } = mapping;
  const out = {
    settings: [{ asOf: masterdata.asOf, keyAccountWan: settings.keyAccountWan, features: settings.features }],
    // 底座没有区域表：区域就是人员上的选项文字。
    regions: source.regions,
    // orders + orderLines 汇总成出库月汇总（shipments.mjs buildShipments）。
    shipments: shipments.filter((s) => source.customers.some((c) => c.code === s.customerCode)),
  };
  for (const name of names(tables)) {
    if (!TABLES[name]) continue;
    let rows = source[name];
    // 底座的商机只有开发和项目两类，阶段取映射表里的选项。
    if (name === "engagements") {
      const stages = Object.values(tables[name].fields.stage.map);
      rows = rows.filter((r) => r.type % 2).map((r, i) => ({ ...r, stage: stages[i % stages.length] }));
    }
    const fields = [...names(tables[name].fields), ...names(tables[name].join?.fields)];
    // 寄样分组由申请日期推导（sampleCohort），不是一列。
    out[name] = cut(rows, name === "samples" ? [...fields, "group"] : fields);
  }
  return { ...base, tables: out };
}

// ------------------------------------------------------------------ 界面
const source = (await frontend()).replace(
  /boot\(\)\.catch/,
  "globalThis.app={S,actions,draw,openPage,freshPage,root,open(s){useSnapshot(s);changeRole(s.role)},rows:()=>({sales,portfolio,samples})};Promise.resolve().catch",
);
const script = new Script(source);
const element = () => ({
  style: {}, dataset: {}, classList: { add() {}, remove() {} },
  setAttribute() {}, removeAttribute() {}, addEventListener() {}, append() {}, focus() {}, close() {}, remove() {}, showModal() {},
  querySelector: element,
});
function browser() {
  const root = {
    ...element(), dataset: { view: "staff", space: "staff" }, innerHTML: "",
    querySelector: () => null, querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0 }),
  };
  const env = createContext({
    document: { getElementById: () => root, createElement: element, scrollingElement: null },
    URL, location: { hash: "", origin: "http://localhost", replace() {} }, history: { replaceState() {} },
    fetch: () => new Promise(() => {}),
  });
  script.runInContext(env);
  return env.app;
}
const app = browser();

const PAGES = [
  ["home", "plans", "inbox", "analysis", "funnel", "new"],
  ["home", "growth"],
  ["home", "growth", "commercial"],
  ["home", "commercial"],
];
const restore = (state) => {
  for (const k of Object.keys(app.S)) delete app.S[k];
  Object.assign(app.S, state);
};

/**
 * 走遍一个岗位：每个页面 × 渠道 × 期间，每条记录的详情，然后点每个按钮。
 * 同一处代码、同样文字的按钮最多点 `clicks` 次；没有新按钮时结束，所以列表、展开、筛选后的界面都会走到。
 */
function crawl(snap, look, clicks, refused, familiar) {
  const html = () => app.root.innerHTML;
  const { S, actions, draw, openPage, freshPage } = app;
  const seen = new Set(), counts = new Map(), queue = [];
  let where = "首页";
  const step = (run, name) => {
    where = name;
    try {
      run();
    } catch (e) {
      throw Error(`岗位 ${snap.role}「${name}」报错：${e.message}`, { cause: e });
    }
    if (seen.has(html())) return;
    seen.add(html());
    // 与字段齐全时一模一样的界面已经查过，也已经从那里点开过。
    if (familiar?.has(html())) return;
    look(html(), `岗位 ${snap.role}「${name}」`);
    queue.push([name, { ...S }]);
  };
  // 人员主数据不成立（没有业务员或没有应用工程师）时，前端明确拒绝加载并提示「主数据缺失」。
  // 这是设计好的结果，不是崩溃；调用方只允许人员表的字段走到这里。
  const m = snap.meta;
  if (![m.staff, m.engineers, m.monthlyTargets, m.regions, m.products].every((a) => a.length)) {
    assert.throws(() => app.open(snap), /主数据缺失/);
    refused?.();
    return 0;
  }
  step(() => app.open(snap), "首页");
  for (const track of snap.role === 0 ? [1, 2] : [0, 1, 2])
    for (const page of PAGES[snap.role])
      for (const channel of track === 2 ? [0, 2, 3] : [track])
        for (const q of snap.role === 0 ? [0] : [0, 1])
          step(() => { openPage(page, track); Object.assign(S, { channel, q }); draw(); }, `${page} 渠道${track}/${channel} 期间${q}`);
  const { sales, portfolio, samples } = app.rows();
  for (const r of sales)
    if (snap.role === 0) step(() => openPage("plans", r.ch === 1 ? 1 : 2, r.id), "客户 " + r.id);
  for (const r of [...(snap.role === 0 ? [] : sales), ...portfolio, ...samples]) {
    const track = snap.role === 0 ? (r.ch === 1 ? 1 : 2) : 0;
    step(() => { Object.assign(S, freshPage(), { track, channel: track === 1 ? 1 : 0, detail: r }); draw(); }, "详情 " + r.id);
  }
  const names = [...new Set([...snap.meta.staff, ...snap.meta.products, ...[sales, portfolio, samples].flat().map((r) => r.client)])]
    .filter(Boolean).sort((a, b) => b.length - a.length);
  while (clicks && queue.length) {
    const [name, state] = queue.shift();
    restore(state);
    draw();
    const labels = new Map(Array.from(html().matchAll(/data-do="(\d+)"[^>]*>(.*?)<\/button>/gs), (m) => [+m[1], m[2].replace(/<[^>]*>/g, "")]));
    [...actions].forEach((act, i) => {
      let label = labels.get(i) ?? "";
      for (const n of names) if (label.includes(n)) label = label.replaceAll(n, "#");
      const site = String(act) + label.replace(/[\d.]+/g, "0");
      const n = counts.get(site) ?? 0;
      if (n >= clicks) return;
      counts.set(site, n + 1);
      restore(state);
      step(act, name.split(" → ").slice(-3).join(" → ") + " → " + (labels.get(i) ?? "").slice(0, 16));
    });
  }
  return seen.size;
}

// 「暂无」后面不该再跟单位；空按钮点不到。
const BAD = [
  /undefined|NaN|Infinity|\bnull\b/,
  /暂无\s*(?:<[^>]*>\s*)*(?:万|%|天|小时|时|千克|元|户|家|项|箱|人日)(?![\u4e00-\u9fff])/,
  /<button(?![^>]*aria-label)[^>]*><\/button>/,
];
function clean(html, where) {
  for (const re of BAD) {
    const i = html.search(re);
    if (i >= 0) assert.fail(`${where} 显示了 ${html.slice(Math.max(0, i - 50), i + 40)}`);
  }
}
/** 应用矩阵是独立模块：直接用服务端裁剪后的记录渲染。 */
async function matrix(vm, principal, customer, look) {
  const evidence = { innerHTML: "" };
  const host = {
    innerHTML: "", addEventListener() {}, removeEventListener() {}, setAttribute() {}, removeAttribute() {},
    querySelectorAll: () => [], querySelector: () => evidence,
  };
  const { fetch } = globalThis;
  globalThis.fetch = async () => ({ ok: true, json: async () => filterMatches(authorizeCustomer(principal, customer, vm)) });
  try {
    const unmount = mountMatches(host, { customer, close() {}, downstreamNames: vm.meta.features.downstreamNames });
    await new Promise((r) => setImmediate(r));
    unmount();
  } finally {
    globalThis.fetch = fetch;
  }
  assert.doesNotMatch(host.innerHTML, /暂时无法读取/);
  look(host.innerHTML + evidence.innerHTML, "应用矩阵 " + customer);
}

/** 四个岗位全部界面。`previous` 记录已检查过的快照，相同的不再重复走。 */
function inspect(raw, look, { clicks, previous, refused, familiar }) {
  const { roles, vm, report } = snapshots(raw);
  let screens = 0, changed = 0;
  const count = (html, where) => { changed++; look(html, where); };
  for (const { snap } of roles) {
    const key = JSON.stringify(snap);
    if (previous?.has(key)) continue;
    previous?.add(key);
    screens += crawl(JSON.parse(key), count, clicks, refused, familiar);
  }
  return { screens, changed, vm, roles, report };
}

// ------------------------------------------------------------------ 用例
// 同一处代码、同样文字的按钮点几次。
const CLICKS = 2;
const customersOf = (vm) => vm.sales.map((r) => r.baseId ?? r.id);
async function everyMatrix(vm, roles, look) {
  const { principal } = roles.find((x) => x.snap.role === 2);
  for (const r of vm.sales) if (r.catalog) await matrix(vm, principal, r.id, look);
}

test("试点形态：只有映射示例里的列，四个岗位的全部界面都能打开", async () => {
  const raw = pilotTables();
  // 自检：确实只剩映射示例里的列，否则这条用例是空转。
  for (const name of ["samples", "engagements", "customerTasks", "customers", "products"]) {
    const allowed = new Set([...Object.keys(mapping.tables[name].fields), ...Object.keys(mapping.tables[name].join?.fields ?? {}), "group", "stage"]);
    for (const row of raw.tables[name]) for (const k of Object.keys(row)) assert.ok(allowed.has(k), `${name}.${k} 不在映射示例里`);
  }
  assert.equal(raw.tables.customerMetrics, undefined);
  const { screens, vm, roles, report } = inspect(raw, clean, { clicks: CLICKS });
  assert.deepEqual(report.errors ?? [], []);
  assert.equal(roles.length, 4);
  assert.ok(vm.sales.length && vm.samples.length && vm.portfolio.length, "试点数据应有客户、寄样和商机");
  assert.ok(vm.samples.every((r) => r.due === undefined && r.hours === undefined), "试点寄样没有跟进日期和工时");
  assert.ok(vm.sales.every((r) => r.price === undefined && r.guide === undefined), "试点没有价格");
  assert.ok(screens > 100, "只走到 " + screens + " 屏");
  await everyMatrix(vm, roles, clean);
});

test("完整数据：同一套检查在字段齐全时也通过", async () => {
  const { screens, vm, roles, report } = inspect(base, clean, { clicks: CLICKS });
  assert.deepEqual(report.errors ?? [], []);
  assert.equal(roles.length, 4);
  assert.ok(screens > 100, "只走到 " + screens + " 屏");
  await everyMatrix(vm, roles, clean);
});

// 每个可选字段、每张可选表各清空一次。清单从 schema 生成。
const OPTIONAL_FIELDS = ALL_FIELDS.filter((f) => !f.spec.required && lean.tables[f.table]?.length);
const nameOf = (f) => f.table + "." + f.path.join(".");
/** 去掉一个字段；`keep(行号)` 为真的行保留原值。 */
function without({ table, path }, source = lean, keep = () => false) {
  const raw = structuredClone(source);
  raw.tables[table].forEach((row, i) => {
    if (keep(i)) return;
    if (path[1]) { if (row[path[0]]) delete row[path[0]][path[1]]; }
    else delete row[path[0]];
  });
  return raw;
}
/** 字段齐全时小份数据的全部界面，只走一次。 */
let whole;
function complete() {
  if (!whole) {
    whole = { previous: new Set(), familiar: new Set() };
    inspect(lean, (html, where) => { clean(html, where); whole.familiar.add(html); }, { clicks: CLICKS, previous: whole.previous });
  }
  return { previous: new Set(whole.previous), familiar: whole.familiar };
}
const attempt = (what, run) => {
  try {
    return run();
  } catch (e) {
    if (e.code === "ERR_ASSERTION") throw e;
    throw Error(`${what}：${e.message}`, { cause: e });
  }
};

test("逐个清空可选字段：不报错，不显示 undefined、NaN、Infinity", () => {
  assert.ok(OPTIONAL_FIELDS.length > 100, "可选字段清单异常：" + OPTIONAL_FIELDS.length);
  for (const f of OPTIONAL_FIELDS)
    assert.ok(lean.tables[f.table].some((r) => !blank(get(r, f.path))), `${nameOf(f)} 在样本里本来就是空的`);
  // 字段齐全时的界面先走一遍。清空一个字段后，每个页面、筛选和每条记录的详情都重画；
  // 与齐全时一模一样的界面不再重复检查，有变化的界面继续往下点。
  const { previous, familiar } = complete();
  const hidden = [];
  let changed = 0;
  for (const f of OPTIONAL_FIELDS) {
    const before = previous.size;
    let refused = false;
    const result = attempt(`清空 ${nameOf(f)} 后`, () =>
      inspect(without(f), (html, where) => clean(html, `清空 ${nameOf(f)} 后，${where}`), {
        clicks: 1, previous, familiar,
        refused: () => { refused = true; assert.equal(f.table, "staff", `清空 ${nameOf(f)} 后整个系统拒绝加载`); },
      }));
    changed += result.screens > 0;
    // 所有客户都没有负责人时，客户按「未分配」保留，只有全范围岗位可见：一线业务名下没有客户，登录不了。
    // 线上这样的数据会被待处理比例护栏（CRM_DATA_MAX_PENDING_RATIO）整次拒绝，这里只要求其余三个岗位照常渲染。
    const roles = f.table === "customers" && f.path.join(".") === "ownerCode" ? 3 : 4;
    if (f.table !== "staff") assert.equal(result.roles.length, roles, `清空 ${nameOf(f)} 后有岗位无人可登录`);
    // 下发的数据变了，直接能到的界面却一屏没变：这个字段只出现在点开之后的列表里。
    if (previous.size > before && !result.changed && !refused) hidden.push(f);
  }
  assert.ok(changed > OPTIONAL_FIELDS.length / 2, `只有 ${changed} 个字段清空后界面有变化`);
  // 这些字段另外在较大的那份数据上把所有按钮点一遍。同一张表的字段分开清空（否则空列表会把别的字段藏起来），不同表的并在一轮。
  const rounds = [];
  for (const f of hidden) {
    const round = rounds.find((r) => !r.some((g) => g.table === f.table)) ?? rounds[rounds.push([]) - 1];
    round.push(f);
  }
  for (const round of rounds) {
    const what = `清空 ${round.map(nameOf).join("、")} 后`;
    attempt(what, () => inspect(round.reduce((raw, f) => without(f, raw), base), (html, where) => clean(html, `${what}，${where}`), {
      clicks: 1, refused: () => assert.fail(what + "整个系统拒绝加载"),
    }));
  }
});

// 真实底座是「有的行填了、有的行没填」。排序和汇总遇到这种混合最容易出错，
// 所以每个字段在一半的行上清空，两种错开方式各走一遍完整的点击。
test("可选字段只在部分行缺失：排序、汇总和列表都不报错", () => {
  for (const parity of [0, 1]) {
    let raw = base;
    OPTIONAL_FIELDS.forEach((f, n) => {
      if (f.table === "staff" || f.table === "settings") return;
      raw = without(f, raw, (i) => (i + n) % 2 === parity);
    });
    const { screens, roles } = attempt("部分行缺失 " + parity, () =>
      inspect(raw, (html, where) => clean(html, `部分行缺失（${parity}），${where}`), { clicks: CLICKS }));
    assert.equal(roles.length, 4);
    assert.ok(screens > 100, "只走到 " + screens + " 屏");
  }
});

test("逐张去掉可选数据表：不报错，不显示 undefined、NaN、Infinity", () => {
  const { previous, familiar } = complete();
  for (const table of OPTIONAL_TABLES) {
    if (!lean.tables[table]?.length) continue;
    const raw = structuredClone(lean);
    // 引用这张表的行一起去掉，可选的引用列清空：否则是校验错误，不是「缺数据」。
    const gone = new Set([table]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [name, def] of Object.entries(TABLES))
        if (!gone.has(name) && Object.values(def.fields).some((s) => s.required && gone.has(s.table))) grew = gone.add(name);
    }
    for (const name of gone) delete raw.tables[name];
    for (const [name, def] of Object.entries(TABLES))
      for (const [field, s] of Object.entries(def.fields))
        if (gone.has(s.table)) for (const row of raw.tables[name] ?? []) delete row[field];
    // 没有客户指标也没有出库汇总时，业务员名下没有可显示的客户，登录不了；其余岗位照常。
    const { roles } = attempt(`去掉 ${table} 表后`, () =>
      inspect(raw, (html, where) => clean(html, `去掉 ${table} 表后，${where}`), { clicks: 1, previous, familiar }));
    assert.ok(roles.length >= 3, `去掉 ${table} 表后只剩 ${roles.length} 个岗位能登录`);
  }
});

// 上游文字进入界面前都要转义。文字字段清单从 schema 生成；作键使用的两列除外。
const MARK = '"><u>';
const KEYS = new Set(["staff.openId", "flows.name"]);
const TEXT_FIELDS = ALL_FIELDS.filter((f) => f.spec.type === "text" && !KEYS.has(f.table + "." + f.path.join(".")));
const noMarkup = (html, where) => {
  for (const bad of ["<u>", '"&gt;', "&amp;quot;", "&amp;gt;", "&amp;lt;"]) {
    const i = html.indexOf(bad);
    if (i >= 0) assert.fail(`${where} 未正确转义上游文字：${html.slice(Math.max(0, i - 60), i + 30)}`);
  }
};
function marked(source, fields) {
  const raw = structuredClone(source);
  for (const { table, path } of fields)
    for (const row of raw.tables[table] ?? []) if (typeof get(row, path) === "string") set(row, path, get(row, path) + MARK);
  return raw;
}

test("上游文字带 HTML 标记时，任何界面都只按文字显示", async () => {
  assert.ok(TEXT_FIELDS.length > 60, "文字字段清单异常：" + TEXT_FIELDS.length);
  const look = (html, where) => { clean(html, where); noMarkup(html, where); };
  const full = inspect(marked(base, TEXT_FIELDS), look, { clicks: CLICKS });
  // 自检：标记确实到了界面上（转义后的样子），否则断言是空转。
  let shown = 0;
  inspect(marked(base, TEXT_FIELDS), (html) => { shown += html.includes("&quot;&gt;&lt;u&gt;"); }, { clicks: 0 });
  assert.ok(shown > 20, "带标记的文字只出现在 " + shown + " 屏");
  await everyMatrix(full.vm, full.roles, noMarkup);
  const pilot = pilotTables();
  const cut = inspect(marked(pilot, TEXT_FIELDS), look, { clicks: CLICKS });
  await everyMatrix(cut.vm, cut.roles, noMarkup);
});
