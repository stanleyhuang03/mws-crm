// The real entry point, started as a process: what an operator sees.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(new URL("../server/main.mjs", import.meta.url));
const ENV = {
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

/** Starts the service and resolves once it listens: {logs, base}. */
async function start(t, env) {
  const child = spawn(process.execPath, [MAIN], { env: { ...ENV, ...env }, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  const logs = [];
  let rest = "";
  const { port } = await new Promise((resolve, reject) => {
    child.on("exit", (code) => reject(Error("exited with " + code)));
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        const entry = JSON.parse(line);
        logs.push(entry);
        if (entry.msg === "listening") resolve(entry);
      }
    });
  });
  return { logs, base: "http://127.0.0.1:" + port };
}

test("员工服务把数据层的失败写进日志，不写文件内容和路径", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "crm-main-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const broken = join(dir, "directory.json");
  await writeFile(broken, "虚构客户甲 13800000000");

  for (const [path, expected] of [
    [join(dir, "missing.json"), { error: "Error", code: "ENOENT" }],
    [broken, { error: "SyntaxError" }],
  ]) {
    const { logs, base } = await start(t, { CRM_STAFF_DIRECTORY: path });
    assert.equal((await fetch(base + "/healthz")).status, 503);
    const { time, ...entry } = logs.find((l) => l.msg === "data.refresh_failed") ?? {};
    assert.ok(!Number.isNaN(Date.parse(time)));
    assert.deepEqual(entry, { level: "error", msg: "data.refresh_failed", source: "fixture", ...expected });
    assert.doesNotMatch(JSON.stringify(logs), /虚构客户|138000|crm-main-/);
  }
});
