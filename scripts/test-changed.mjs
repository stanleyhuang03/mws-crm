// 只跑受改动影响的测试：npm run test:changed [-- 文件…] [--list]
// 不带文件时取相对 origin/main 的改动（含未提交与未跟踪文件）。
//
// 依赖关系由源码中的路径字面量得出：import、new URL、readFile 和子进程脚本都写成
// 字面量，指向目录时视为依赖整个目录。宁可多跑：判断不了的改动一律跑全部测试。
// 提交前仍须跑 npm test。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain } from "./is-main.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PATH_LITERAL = /["'`]((?:\.{1,2}|[\w-]+)\/[\w./-]*)["'`]/g;
const DOC = /\.md$|^docs\/|^\.github\//;

const filesUnder = (path) =>
  statSync(path).isDirectory()
    ? readdirSync(path, { recursive: true }).map((name) => join(path, name)).filter((p) => statSync(p).isFile())
    : [path];

/** 一个源文件用字面量引用到的仓库文件（绝对路径）。 */
function references(file, root) {
  const out = new Set();
  for (const [, literal] of readFileSync(file, "utf8").matchAll(PATH_LITERAL))
    for (const base of [dirname(file), root]) {
      const path = resolve(base, literal);
      const inside = relative(root, path);
      // 仓库根目录本身不算依赖；dist 是构建产物。
      if (!inside || /^(\.\.|dist)(\/|$)/.test(inside) || !existsSync(path)) continue;
      for (const f of filesUnder(path)) out.add(f);
    }
  return out;
}

/** 测试文件 → 它直接或间接依赖的仓库文件（相对路径，含自身）。 */
export function testDependencies(root = ROOT) {
  const cache = new Map();
  const refs = (file) => {
    if (!cache.has(file)) cache.set(file, /\.m?js$/.test(file) ? references(file, root) : new Set());
    return cache.get(file);
  };
  const tests = readdirSync(join(root, "tests")).filter((n) => n.endsWith(".test.mjs")).sort();
  return new Map(
    tests.map((name) => {
      const self = join(root, "tests", name);
      const seen = new Set([self]);
      for (const file of seen) for (const next of refs(file)) seen.add(next);
      return [relative(root, self), new Set([...seen].map((f) => relative(root, f)))];
    }),
  );
}

/** @returns {{tests: string[], unknown: string[]}} unknown 非空时 tests 为全部测试。 */
export function select(changed, deps) {
  const known = new Set([...deps.values()].flatMap((s) => [...s]));
  const code = changed.filter((f) => known.has(f) || !DOC.test(f));
  const unknown = code.filter((f) => !known.has(f));
  const tests = [...deps].filter(([, files]) => unknown.length || code.some((f) => files.has(f))).map(([t]) => t);
  return { tests, unknown };
}

function git(...args) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  if (r.status !== 0) throw Error("git " + args[0] + " 失败：" + (r.stderr || r.error?.message));
  return r.stdout.split("\0").filter(Boolean);
}
function changedFiles() {
  const [base] = git("merge-base", "HEAD", "origin/main").map((s) => s.trim());
  return [
    ...git("diff", "--name-only", "--no-renames", "-z", base),
    ...git("ls-files", "--others", "--exclude-standard", "-z"),
  ];
}

if (isMain(import.meta.url)) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { list: { type: "boolean" } } });
  const changed = positionals.length ? positionals.map((f) => relative(ROOT, resolve(f))) : changedFiles();
  const deps = testDependencies();
  const { tests, unknown } = select(changed, deps);
  console.log(`改动 ${changed.length} 个文件，对应测试 ${tests.length}/${deps.size} 个文件`);
  if (unknown.length) console.log("无法判断影响范围，跑全部测试：" + unknown.join("、"));
  else for (const t of tests) console.log("  " + t);
  if (values.list || !tests.length) process.exit(0);
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=./scripts/quiet-reporter.mjs", ...tests], { cwd: ROOT, stdio: "inherit" });
  process.exit(run.status ?? 1);
}
