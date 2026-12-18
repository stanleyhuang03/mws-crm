import {
  readFile,
  writeFile,
  mkdir,
  rm,
  rename,
  mkdtemp,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, join } from "node:path";
import { Script } from "node:vm";
import masterdata from "../demo/masterdata.json" with { type: "json" };
import directory from "../demo/staff-directory.json" with { type: "json" };
import { derive } from "../demo/derive.mjs";
import { createCatalog } from "../demo/catalog.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const parts = [
  "core",
  "caseRules",
  "views/analytics",
  "views/dealers",
  "views/terminals",
  "views/growth",
  "views/commercial",
  "views/inbox",
  "views/accounts",
  "views/today",
  "views/reports",
  "render",
  "transport",
];
const load = (name) => readFile(join(root, name), "utf8");
export async function assemble() {
  const source = await Promise.all(
    parts.map((name) => load("src/" + name + ".js")),
  );
  // Inline the shared rule module in the classic browser script.
  const rules = parts.indexOf("caseRules");
  source[rules] = source[rules].replace(/^export /gm, "");
  const app = "(function app(){\n" + source.join("\n") + "\n})();\n";
  new Script(app);
  return app;
}
export async function demoData(raw, meta = masterdata) {
  const data = derive(raw, meta);
  data.signals = await demoSignals(raw, meta);
  return data;
}
/**
 * Demo signals through the production rules: the fixture tables are validated
 * and view-modelled exactly as the staff server does, so `salesId` equals the
 * demo row `id`. Fictional shipments (demo/shipments.mjs) are handed to the
 * rules only; they never feed deriveFromShipments, so the figures the demo
 * shows stay those of demo/fixtures.json.
 */
async function demoSignals(raw, meta) {
  const module = new URL("../server/data/signals.mjs", import.meta.url);
  if (!existsSync(module)) return [];
  const [{ computeSignals }, { fixtureTables }, { validateDataset }, { buildViewModel }, { demoShipments }] =
    await Promise.all([
      import(module.href),
      import("../server/data/sources/fixture.mjs"),
      import("../server/data/schema.mjs"),
      import("../server/data/viewmodel.mjs"),
      import("../demo/shipments.mjs"),
    ]);
  const report = validateDataset(fixtureTables({ fixtures: raw, masterdata: meta, directory }));
  if (report.fatal || report.errors.length) throw Error("演示数据校验失败：" + JSON.stringify(report.errors[0]));
  const viewmodel = buildViewModel(report.dataset);
  const dataset = { ...report.dataset, shipments: demoShipments(raw, meta) };
  return computeSignals({ dataset, viewmodel, asOf: meta.asOf, policy: meta.policy });
}
export function snapshot(data, role, meta = masterdata) {
  if (![0, 1, 2, 3].includes(role)) throw RangeError("岗位不存在");
  const visible = (rows) =>
    role === 3 ? [] : role === 0 ? rows.filter((r) => r.p === 0) : rows;
  const { demo, ...publicMeta } = meta;
  const sales = visible(data.sales);
  const ids = new Set(sales.map((r) => r.id));
  return {
    role,
    person: 0,
    region: 0,
    preview: true,
    meta: publicMeta,
    sales,
    // R&D receives samples instead of sales rows and only needs reply prompts.
    signals: (data.signals ?? []).filter((s) =>
      role === 3 ? s.kind === "rdReply" : ids.has(s.salesId),
    ),
    trends: (data.trends ?? []).filter((t) =>
      t.salesIds.every((id) => ids.has(id)),
    ),
    portfolio: visible(data.portfolio),
    samples: role >= 2 ? data.samples : [],
  };
}
export async function build() {
  const [app, html, css, matches, styles, json] = await Promise.all([
    assemble(),
    ...[
      "src/index.html",
      "src/styles.css",
      "src/catalog/matches.js",
      "src/catalog/matches.css",
      "demo/fixtures.json",
    ].map(load),
  ]);
  const data = await demoData(JSON.parse(json));
  const assets = new Map([
    ["app.js", app],
    ["index.html", html],
    ["styles.css", css],
    ["matches.js", matches],
    ["matches.css", styles],
  ]);
  for (const role of [0, 1, 2, 3])
    assets.set(
      "demo/role-" + role + ".json",
      JSON.stringify(snapshot(data, role)),
    );
  for (const [id, record] of createCatalog(data)) {
    if (!Number.isSafeInteger(id) || id < 0) throw Error("客户编号无效");
    assets.set("demo/account-" + id + ".json", JSON.stringify(record));
  }
  const dist = join(root, "dist");
  await mkdir(dist, { recursive: true });
  const stage = await mkdtemp(join(dist, ".crm-"));
  try {
    await mkdir(join(stage, "demo"));
    await Promise.all(
      Array.from(assets, ([name, body]) => writeFile(join(stage, name), body)),
    );
    await rm(join(dist, "crm"), { recursive: true, force: true });
    await rename(stage, join(dist, "crm"));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return assets;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  console.log("dist/crm/", (await build()).size, "files");
