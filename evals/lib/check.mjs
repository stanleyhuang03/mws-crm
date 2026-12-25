// 各题 check.mjs 共用：判定输出、全量测试、用真实点击事件驱动前端。
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";

/** 执行检查。fn 返回失败原因数组；抛错也算不通过。最后一行输出 JSON，退出码 0 通过、1 不通过、2 用法错误。 */
export async function main(fn) {
  const dir = resolve(process.argv[2] ?? "");
  if (!process.argv[2] || !existsSync(join(dir, "package.json"))) {
    console.error("用法：node check.mjs <作答目录>");
    process.exit(2);
  }
  let problems;
  try {
    problems = (await fn(dir)).filter(Boolean);
  } catch (e) {
    problems = ["运行出错：" + String(e?.message ?? e).split("\n")[0]];
  }
  const pass = problems.length === 0;
  // 先等输出写完再退出：作答代码可能留下定时器。
  process.stdout.write(JSON.stringify({ pass, reason: pass ? "通过" : problems.slice(0, 4).join("；") }) + "\n", () => process.exit(pass ? 0 : 1));
}

export const load = (dir, path) => import(pathToFileURL(join(dir, path)).href);
export const json = async (dir, path) => JSON.parse(await readFile(join(dir, path), "utf8"));

/** 仓库自带的全量测试须通过。失败时重跑一次，排除偶发的端口竞争。 */
export function suite(dir) {
  const files = readdirSync(join(dir, "tests")).filter((f) => f.endsWith(".test.mjs")).map((f) => "tests/" + f);
  if (!files.length) return "tests/ 下没有测试";
  let r;
  for (let i = 0; i < 2; i++) {
    r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], { cwd: dir, encoding: "utf8", maxBuffer: 1 << 28, timeout: 280_000 });
    if (r.status === 0) return null;
  }
  const failed = [...r.stdout.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1]);
  return `npm test 未通过（${failed.length} 项）：${failed.slice(0, 2).join("、") || "无输出"}`;
}

export const text = (html) => html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

/** 用快照启动工作台。只经由点击和下拉框操作，不接触内部变量，换一种写法也能检查。 */
export async function workbench(dir, state, globals = {}) {
  const { assemble } = await load(dir, "scripts/build.mjs");
  const code = await assemble();
  const listeners = { click: [], change: [] };
  const root = {
    dataset: { view: "static" }, innerHTML: "",
    addEventListener: (type, fn) => listeners[type]?.push(fn),
    querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0 }),
  };
  runInNewContext(code, {
    document: { getElementById: () => root }, URL, console,
    location: { hash: "", origin: "http://localhost" },
    fetch: async () => ({ ok: true, status: 200, json: async () => structuredClone(state) }),
    ...globals,
  });
  for (let i = 0; i < 50 && !root.innerHTML; i++) await new Promise(setImmediate);
  if (!root.innerHTML.includes('class="workspace"')) throw Error("工作台未能加载");

  const buttons = () => [...root.innerHTML.matchAll(/<button\b([^>]*\bdata-do="(\d+)"[^>]*)>(.*?)<\/button>/gs)]
    .map(([, attrs, id, inner]) => ({ id, attrs, text: text(inner) }));
  const click = (target) => {
    const b = typeof target === "object" && "id" in target ? target : buttons().find((x) => target.test(x.text));
    if (!b) throw Error("页面上找不到按钮 " + target);
    const node = { dataset: { do: b.id } };
    for (const fn of listeners.click)
      fn({ target: { ...node, closest: (s) => (s.includes("data-do") ? node : null) }, preventDefault() {}, stopPropagation() {} });
  };
  const select = (key, value) => {
    if (!root.innerHTML.includes(`data-set="${key}"`)) throw Error("页面上找不到下拉框 " + key);
    const target = { dataset: { set: key }, value: String(value), closest: () => null };
    for (const fn of listeners.change) fn({ target });
  };
  const selected = (key) => {
    const body = root.innerHTML.match(new RegExp(`<select[^>]*data-set="${key}"[^>]*>(.*?)</select>`, "s"))?.[1];
    return body?.match(/value="(\d+)"\s+selected/)?.[1];
  };
  return { html: () => root.innerHTML, buttons, click, select, selected };
}

/** 演示快照。早期版本的 build.mjs 没有 demoData。 */
export async function demoState(dir, role) {
  const build = await load(dir, "scripts/build.mjs");
  const [raw, meta] = await Promise.all([json(dir, "demo/fixtures.json"), json(dir, "demo/masterdata.json")]);
  const data = build.demoData ? await build.demoData(raw, meta) : raw;
  return structuredClone(build.snapshot(data, role, meta));
}
