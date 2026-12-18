#!/usr/bin/env node
// Writes a seeded SYNTHETIC dataset (normalized tables, one JSON file per
// table, + manifest.json) for performance and business-rule testing.
// All data is fictional. The generator itself lives in
// server/data/sources/synthetic.mjs so the server never imports from scripts/.
//
//   node scripts/generate-dataset.mjs --seed 7 --customers 1400 --months 36 \
//     --as-of 2026-12-15 --out /tmp/crm-synthetic [--scale 5]
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { generate, datasetHash, DEFAULTS } from "../server/data/sources/synthetic.mjs";

export { generate, datasetHash, DEFAULTS };

const USAGE = `用法: node scripts/generate-dataset.mjs [--seed 7] [--customers 1400] [--months 36]
       [--as-of 2026-12-15] [--scale 1] [--out 目录]
不带 --out 时只打印行数，不写文件。`;

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      seed: { type: "string" },
      customers: { type: "string" },
      months: { type: "string" },
      "as-of": { type: "string" },
      scale: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return void console.log(USAGE);
  const num = (v) => (v === undefined ? undefined : Number(v));
  const started = performance.now();
  const result = generate({
    seed: values.seed,
    customers: num(values.customers),
    months: num(values.months),
    asOf: values["as-of"],
    scale: num(values.scale),
  });
  const ms = Math.round(performance.now() - started);
  const { tables, manifest } = result;
  const hash = await datasetHash(tables);
  if (values.out) {
    const dir = resolve(values.out);
    await mkdir(dir, { recursive: true });
    for (const [name, rows] of Object.entries(tables)) await writeFile(join(dir, name + ".json"), JSON.stringify(rows));
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({ ...manifest, tenantKeys: result.tenantKeys, flowHosts: result.flowHosts, sha256: hash }, null, 1),
    );
    console.log("已写入", dir);
  }
  const o = manifest.options;
  console.log(`模拟数据（虚构）seed=${o.seed} customers=${o.customers} months=${o.months} asOf=${o.asOf} · ${manifest.window.from}…${manifest.window.to} · ${ms} ms`);
  for (const [name, n] of Object.entries(manifest.counts)) console.log("  " + name.padEnd(16) + String(n).padStart(9));
  console.log("sha256", hash.slice(0, 16));
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(e instanceof RangeError ? e.message + "\n" + USAGE : e);
    process.exit(1);
  });
