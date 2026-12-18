import {
  readFile,
  writeFile,
  mkdir,
  rm,
  rename,
  mkdtemp,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, join } from "node:path";
import { Script } from "node:vm";
import { createCatalog } from "../demo/catalog.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const parts = [
  "core",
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
  const app = "(function app(){\n" + source.join("\n") + "\n})();\n";
  new Script(app);
  return app;
}
export function snapshot(data, role, meta) {
  if (![0, 1, 2, 3].includes(role)) throw RangeError("岗位不存在");
  const visible = (rows) =>
    role === 3 ? [] : role === 0 ? rows.filter((r) => r.p === 0) : rows;
  return {
    role,
    person: 0,
    region: 0,
    preview: true,
    meta,
    sales: visible(data.sales),
    portfolio: visible(data.portfolio),
    samples: role >= 2 ? data.samples : [],
  };
}
export async function build() {
  const [app, html, css, matches, styles, json, masterdata] = await Promise.all([
    assemble(),
    ...[
      "src/index.html",
      "src/styles.css",
      "src/catalog/matches.js",
      "src/catalog/matches.css",
      "demo/fixtures.json",
      "demo/masterdata.json",
    ].map(load),
  ]);
  const data = JSON.parse(json);
  const meta = JSON.parse(masterdata);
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
      JSON.stringify(snapshot(data, role, meta)),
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
