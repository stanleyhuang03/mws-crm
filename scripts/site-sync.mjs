import { readFile, writeFile, lstat } from "node:fs/promises";
import { join, isAbsolute, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { build } from "./build.mjs";

const base = process.argv[2];
if (!base || !isAbsolute(base)) throw Error("请指定原站临时克隆的绝对路径");
const git = (...args) =>
  execFileSync("git", ["-C", base, ...args], { encoding: "utf8" }).trim();
if (
  resolve(git("rev-parse", "--show-toplevel")) !== resolve(base) ||
  git("status", "--porcelain")
)
  throw Error("请使用干净的原站仓库根目录");
const branch = git("branch", "--show-current");
if (!branch.startsWith("sync/crm-"))
  throw Error("请先切换至 sync/crm- 开头的工作分支");
const mapping = {
  "app.js": ["browser.txt"],
  "styles.css": ["styles.css", "desk.css"],
  "matches.js": ["catalog/view.js"],
  "matches.css": ["catalog/view.css"],
};
const hashes = {
  "app.js": "6c36f9d47ae8c55f9a6623941ff85162b4c3f50aa85861773ed640e94a55ba31",
  "styles.css":
    "854383050b9161674aafb44620fd4da0946c65ad2fbaacf3ce401f14b0f6f5f0",
  "matches.js":
    "3bd426a3819f0de68b60d830b9b14035ba28e19fc1d5a99a551645518c0d7e0e",
  "matches.css":
    "eca3f5ce26f804addc10a47339f59dd04381c33ed87941c7d59ea7175786e7ae",
};
const path = (name) => join(base, "src/crm", name);
for (const dir of ["src", "src/crm", "src/crm/catalog"])
  if (!(await lstat(join(base, dir))).isDirectory()) throw Error("目录不符");
for (const [asset, names] of Object.entries(mapping)) {
  const hash = createHash("sha256");
  for (const name of names) {
    if (!(await lstat(path(name))).isFile()) throw Error("文件类型不符");
    hash.update(await readFile(path(name)));
  }
  if (hash.digest("hex") !== hashes[asset])
    throw Error("原站已变化，请人工复核 " + names.join(", "));
}
const files = await build();
const split = files.get("styles.css").indexOf("/* Navigation and page hierarchy */");
if (split <= 0) throw Error("缺少工作台样式边界");
for (const [asset, [file]] of Object.entries(mapping)) {
  const body = files.get(asset);
  await writeFile(path(file), asset === "styles.css" ? body.slice(0,split) : body);
}
await writeFile(path("desk.css"),files.get("styles.css").slice(split));
console.log("已同步本地资源，尚未提交。请检查差异和原站构建。");
