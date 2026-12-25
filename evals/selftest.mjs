// 证明每道题的检查有效：起始版本不通过，已知修复通过，另一种正确写法通过，看似合理的错误写法不通过。
// 用法：node evals/selftest.mjs [题目 …]
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { check, cleanEnv, exportTree, loadTask, prepare, taskIds } from "./lib/tree.mjs";

/** 交给 proof.mjs 的改写工具。原文必须恰好出现一次，防止改写悄悄失效。 */
const editor = (dir) => ({
  write: (file, body) => writeFileSync(join(dir, file), body),
  replace(file, from, to) {
    const s = readFileSync(join(dir, file), "utf8");
    if (s.split(from).length !== 2) throw Error(`${file} 中应恰好有一处「${from.slice(0, 40)}」`);
    writeFileSync(join(dir, file), s.replace(from, () => to));
  },
  replaceAll(file, pairs) {
    let s = readFileSync(join(dir, file), "utf8");
    for (const [from, to] of pairs) {
      if (!s.includes(from)) throw Error(`${file} 中没有「${from.slice(0, 40)}」`);
      s = s.replaceAll(from, () => to);
    }
    writeFileSync(join(dir, file), s);
  },
  golden() {
    const r = spawnSync(process.execPath, ["--test", "tests/golden.test.mjs"], { cwd: dir, env: { ...cleanEnv(dir), UPDATE_GOLDEN: "1" } });
    if (r.status !== 0) throw Error("无法重新生成界面基线");
  },
});

const only = process.argv.slice(2);
let bad = 0;
for (const id of only.length ? only : taskIds()) {
  const task = loadTask(id);
  const proof = await import(pathToFileURL(join(task.dir, "proof.mjs")).href);
  const start = (edit) => async (dir) => { prepare(task, dir); await edit?.(editor(dir)); };
  const cases = [
    ["起始版本", false, start()],
    ...(task.reference ? [["已知修复 " + task.reference.commit.slice(0, 7), true, (dir) => exportTree(task.reference, dir)]] : []),
    ...Object.entries(proof.pass).map(([name, edit]) => [name, true, start(edit)]),
    ...Object.entries(proof.fail).map(([name, edit]) => [name, false, start(edit)]),
  ];
  console.log("\n" + id);
  for (const [name, want, make] of cases) {
    const dir = mkdtempSync(join(tmpdir(), "crm-eval-proof-"));
    try {
      await make(dir);
      const { pass, reason } = await check(task, dir);
      const ok = pass === want && !reason.startsWith("运行出错");
      if (!ok) bad++;
      console.log(`  ${ok ? "✓" : "✗"} ${name}：${pass === null ? "" : pass ? "通过" : "不通过，"}${pass ? "" : reason}`);
    } catch (e) {
      bad++;
      console.log(`  ✗ ${name}：${e.message}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
console.log(bad ? `\n${bad} 项与预期不符` : "\n全部符合预期");
process.exitCode = bad ? 1 : 0;
