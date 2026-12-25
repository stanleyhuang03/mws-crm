#!/usr/bin/env node
// Performance benchmark on the seeded synthetic dataset (fictional data).
//
//   node scripts/bench.mjs [--scale N] [--iterations 5] [--json]
//
// Measures each pipeline step with warm-up and several iterations (median and
// p95): generate, validate, deriveFromShipments, view-model, signals, scoped
// snapshot per role, JSON size (raw + gzip) of GET /crm/state per role, the
// matrix query, and the first render of the home screen per role in node:vm
// (same fake-DOM pattern as tests/golden.test.mjs, staff view).
// Exits 1 when a budget below is exceeded. See docs/performance.md.
import { gzipSync } from "node:zlib";
import { runInNewContext } from "node:vm";
import { parseArgs } from "node:util";
import { generate } from "../server/data/sources/synthetic.mjs";
import { validateDataset } from "../server/data/schema.mjs";
import { buildViewModel } from "../server/data/viewmodel.mjs";
import { principalFor } from "../server/data/scope.mjs";
import { createDataService } from "../server/data/service.mjs";
import { assemble } from "./build.mjs";

/** Budgets: the single place to change them. Bytes are of the JSON body before gzip. */
export const BUDGETS = Object.freeze({
  repSnapshotBytes: 300 * 1024, // largest rep book, GET /crm/state
  managerSnapshotBytes: 1.5 * 1024 * 1024, // largest region, GET /crm/state
  viewModelMs: 1000, // buildViewModel (median)
  signalsMs: 300, // computeSignals (median)
  landingMs: 400, // computeLanding incl. six replayed months (median)
  firstRenderMs: 150, // home screen, any role (median), node:vm
});

const { values } = parseArgs({
  options: {
    scale: { type: "string", default: "1" },
    iterations: { type: "string", default: "5" },
    json: { type: "boolean", default: false },
  },
});
const scale = Number(values.scale);
const ITER = Math.max(1, Number(values.iterations) | 0);
const log = values.json ? () => {} : (...a) => console.log(...a);

// Optional modules owned by other work: feature-detect, never require.
async function optional(path, name) {
  try {
    return (await import(path))[name] ?? null;
  } catch (e) {
    if (e?.code === "ERR_MODULE_NOT_FOUND") return null;
    throw e;
  }
}
const deriveFromShipments = await optional("../server/data/shipments.mjs", "deriveFromShipments");
const computeSignals = await optional("../server/data/signals.mjs", "computeSignals");
const computeLanding = await optional("../server/data/forecast.mjs", "computeLanding");

const quantile = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
};
const results = [];
async function measure(name, fn, { warmup = 1, iterations = ITER, note = "" } = {}) {
  let value;
  for (let i = 0; i < warmup; i++) value = await fn();
  const times = [];
  for (let i = 0; i < iterations; i++) {
    const t = performance.now();
    value = await fn();
    times.push(performance.now() - t);
  }
  const r = { name, median: quantile(times, 0.5), p95: quantile(times, 0.95), note };
  results.push(r);
  return value;
}

// ---------------------------------------------------------------- pipeline
const raw = await measure("generate", () => generate({ scale }), { iterations: Math.min(ITER, 3) });
const counts = raw.manifest.counts;
const report = await measure("validate", () => validateDataset(raw));
if (report.errors.length) log("! 校验错误", report.errors.length, report.errors.slice(0, 3));
const derived = deriveFromShipments && report.dataset.shipments
  ? await measure("deriveFromShipments", () => deriveFromShipments(report.dataset))
  : report.dataset;
const vm = await measure("buildViewModel", () => buildViewModel(derived));
if (computeSignals)
  await measure("computeSignals", () =>
    computeSignals({ dataset: derived, viewmodel: vm, asOf: derived.asOf, policy: derived.policy.signals ?? {} }),
  );
if (computeLanding && derived.shipments)
  await measure("computeLanding", () => computeLanding({ dataset: derived, viewmodel: vm }));

// The real service (same assemble path as production), fed from memory.
const svc = await createDataService({ source: { name: "synthetic", load: async () => raw }, env: {} });

// Worst-case principals: largest rep book and largest region.
const ds = derived;
const per = (key) => {
  const m = new Map();
  for (const c of ds.customers) m.set(c[key], (m.get(c[key]) ?? 0) + 1);
  return m;
};
const repBook = per("ownerCode");
const regionBook = per("regionCode");
const pickStaff = (role, size) =>
  ds.staff.filter((s) => s.role === role && s.active).sort((a, b) => size(b) - size(a) || (a.code < b.code ? -1 : 1))[0];
const principals = [
  ["一线业务(最大)", pickStaff(0, (s) => repBook.get(s.code) ?? 0)],
  ["大区经理(最大区)", pickStaff(1, (s) => regionBook.get(s.regionCode) ?? 0)],
  ["项目负责人", pickStaff(2, () => 0)],
  ["研发总监", pickStaff(3, () => 0)],
].filter(([, s]) => s).map(([label, s]) => [label, principalFor(s.code, ds)]);

const app = await assemble();
async function render(snapJson) {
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
    fetch: async () => ({ ok: true, status: 200, json: async () => JSON.parse(snapJson) }),
  };
  runInNewContext(app.replace("boot().catch", "globalThis.ready=boot().catch"), env);
  await env.ready;
  if (/未能加载工作台/.test(root.innerHTML)) throw Error("工作台加载失败");
  return root.innerHTML;
}

const sizes = [];
for (const [label, p] of principals) {
  const snap = await measure(`snapshot ${label}`, () => svc.snapshot(p));
  const json = await measure(`stringify ${label}`, () => JSON.stringify(snap));
  const html = await measure(`render ${label}`, () => render(json), { warmup: 1 });
  sizes.push({
    role: p.role, label, sales: snap.sales.length, portfolio: snap.portfolio.length, samples: snap.samples.length,
    signals: snap.signals?.length ?? null, bytes: Buffer.byteLength(json), gzip: gzipSync(json).length,
    renderMs: results.at(-1).median, badText: /undefined|NaN/.test(html),
  });
}

// Matrix (application catalog) query for the customer with the most links.
const linkCount = new Map();
for (const l of ds.catalogLinks) linkCount.set(l.customerCode, (linkCount.get(l.customerCode) ?? 0) + 1);
const busiest = [...linkCount].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
const lead = principals.find(([, p]) => p.role === 2)?.[1];
if (busiest && lead) {
  const id = vm.sales.findIndex((r) => r.client === ds.customers.find((c) => c.code === busiest).name);
  await measure("matrix query", () => svc.matches(lead, { customer: String(id), status: "", product: "", page: 0 }), {
    iterations: Math.max(ITER, 20),
    note: `${linkCount.get(busiest)} links`,
  });
}

// ---------------------------------------------------------------- budgets
const med = (name) => results.find((r) => r.name === name)?.median;
const rep = sizes.find((s) => s.role === 0);
const mgr = sizes.find((s) => s.role === 1);
const checks = [
  ["rep snapshot JSON", rep?.bytes, BUDGETS.repSnapshotBytes, "B"],
  ["manager snapshot JSON", mgr?.bytes, BUDGETS.managerSnapshotBytes, "B"],
  ["buildViewModel", med("buildViewModel"), BUDGETS.viewModelMs, "ms"],
  ["computeSignals", med("computeSignals"), BUDGETS.signalsMs, "ms"],
  ["computeLanding", med("computeLanding"), BUDGETS.landingMs, "ms"],
  ["first render (max role)", Math.max(...sizes.map((s) => s.renderMs)), BUDGETS.firstRenderMs, "ms"],
].map(([name, actual, budget, unit]) => ({ name, actual, budget, unit, ok: actual === undefined || actual <= budget, skipped: actual === undefined }));
const badRender = sizes.filter((s) => s.badText).map((s) => s.label);

const summary = {
  scale, iterations: ITER, node: process.version, counts,
  missing: [!deriveFromShipments && "deriveFromShipments", !computeSignals && "computeSignals"].filter(Boolean),
  timings: results.map((r) => ({ ...r, median: +r.median.toFixed(2), p95: +r.p95.toFixed(2) })),
  snapshots: sizes, budgets: checks, badRender,
};
if (values.json) console.log(JSON.stringify(summary, null, 1));
else {
  const kb = (b) => (b / 1024).toFixed(1);
  log(`\n合成数据 scale=${scale} · 客户 ${counts.customers} · 出库 ${counts.shipments} 行 · Node ${process.version} · ${ITER} 次取中位数`);
  log("\n| 步骤 | 中位数 ms | p95 ms | 备注 |\n| --- | ---: | ---: | --- |");
  for (const r of results) log(`| ${r.name} | ${r.median.toFixed(1)} | ${r.p95.toFixed(1)} | ${r.note} |`);
  log("\n| 岗位 | sales | portfolio | samples | signals | JSON KB | gzip KB | 首屏 ms |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const s of sizes)
    log(`| ${s.label} | ${s.sales} | ${s.portfolio} | ${s.samples} | ${s.signals ?? "—"} | ${kb(s.bytes)} | ${kb(s.gzip)} | ${s.renderMs.toFixed(1)} |`);
  log("\n| 预算 | 实测 | 上限 | 结果 |\n| --- | ---: | ---: | --- |");
  for (const c of checks) {
    const fmt = (v) => (v === undefined ? "—" : c.unit === "B" ? kb(v) + " KB" : v.toFixed(1) + " ms");
    log(`| ${c.name} | ${fmt(c.actual)} | ${fmt(c.budget)} | ${c.skipped ? "未测（模块缺失）" : c.ok ? "通过" : "超出"} |`);
  }
  if (summary.missing.length) log("\n缺少可选模块：", summary.missing.join(", "));
  if (badRender.length) log("\n首屏出现 undefined/NaN：", badRender.join(", "));
}
if (checks.some((c) => !c.ok) || badRender.length) process.exitCode = 1;
