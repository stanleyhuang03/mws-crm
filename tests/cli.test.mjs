// Command-line entry points as an operator starts them: from any folder name,
// through a symlink, and with a wrong setting.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const run = (args, options = {}) =>
  promisify(execFile)(process.execPath, args, options).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
  );
// Characters that a file URL encodes and a typed path does not.
const AWKWARD = "路径 #1%é";

async function awkwardDir(t) {
  const dir = join(await mkdtemp(join(tmpdir(), "crm-cli-")), AWKWARD);
  await mkdir(dir);
  t.after(() => rm(join(dir, ".."), { recursive: true, force: true }));
  return dir;
}

test("isMain: true for the started file whatever its path, false when imported", async (t) => {
  const dir = await awkwardDir(t);
  const helper = pathToFileURL(join(ROOT, "scripts/is-main.mjs")).href;
  await writeFile(join(dir, "tool.mjs"), `import { isMain } from ${JSON.stringify(helper)};\nconsole.log("tool", isMain(import.meta.url));\n`);
  await writeFile(join(dir, "other.mjs"), `import "./tool.mjs";\n`);
  await symlink(dir, join(dir, "..", "link"));
  for (const path of [join(dir, "tool.mjs"), join(dir, "..", "link", "tool.mjs")])
    assert.equal((await run([path])).stdout, "tool true\n", path);
  assert.equal((await run(["tool.mjs"], { cwd: dir })).stdout, "tool true\n", "relative");
  assert.equal((await run([join(dir, "other.mjs")])).stdout, "tool false\n");
});

test("scripts run when the repository is reached through an awkward, symlinked path", async (t) => {
  const dir = await awkwardDir(t);
  const repo = join(dir, "仓库");
  await symlink(ROOT, repo);

  const check = await run([join(repo, "scripts/bitable-check.mjs"), "--mapping", join(dir, "none.json"), "--dump", dir]);
  assert.equal(check.code, 1, "silence with exit 0 would read as a pass");
  assert.match(check.stdout, /映射无效/);
  assert.match((await run([join(repo, "scripts/bitable-check.mjs"), "--help"])).stdout, /用法/);

  const dataset = await run([join(repo, "scripts/generate-dataset.mjs"), "--customers", "8", "--months", "1"]);
  assert.match(dataset.stdout, /sha256 [0-9a-f]{16}/);

  const page = join(dir, "岗位.html");
  await run([join(repo, "scripts/role-preview.mjs"), page]);
  assert.match(await readFile(page, "utf8"), /<html/i);
});

test("a wrong data setting stops the service with its message, not a stack trace", async () => {
  const env = {
    PATH: process.env.PATH,
    CRM_BASE_URL: "http://localhost:8787",
    FEISHU_APP_ID: "cli_test",
    FEISHU_APP_SECRET: "secret-test",
    FEISHU_TENANT_KEYS: "demo-tenant",
    SESSION_SECRET: "s".repeat(40),
    CRM_DATA_SOURCE: "fixture",
    CRM_ALLOW_FIXTURE: "1",
    PORT: "0",
  };
  for (const [name, value, message] of [
    ["CRM_DATA_TTL_SECONDS", "abc", "CRM_DATA_TTL_SECONDS 必须是非负秒数\n"],
    ["CRM_DATA_MAX_REJECT_RATIO", "0,2", "CRM_DATA_MAX_REJECT_RATIO 必须是 0–1 之间的小数\n"],
    ["CRM_KINGDEE_MAPPING", "/nonexistent/kingdee.json", "金蝶映射仅适用于员工多维表格源\n"],
  ]) {
    const { code, stdout, stderr } = await run([join(ROOT, "server/main.mjs")], { env: { ...env, [name]: value }, timeout: 20_000 });
    assert.deepEqual([code, stderr, stdout], [1, message, ""], name);
  }
});
