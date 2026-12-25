// Staff BFF entry point: config → assets → Feishu client → data → HTTP.
import { createServer } from "node:http";
import { loadConfig, ConfigError } from "./config.mjs";
import { createFeishuClient } from "./feishu/client.mjs";
import { createSessionStore } from "./sessions.mjs";
import { createApp } from "./http.mjs";
import { createFlows, createLedger, loadFlowRegistry } from "./flows.mjs";
import { readFile } from "node:fs/promises";
import { build } from "../scripts/build.mjs";

const log = (entry) => process.stdout.write(JSON.stringify(entry) + "\n");
// The data layer reports (event, detail); a log line is one object.
const DATA_LEVELS = { "data.refresh_failed": "error", "data.signals_failed": "error", "data.validation": "warn" };
const logData = (msg, detail) =>
  log({ time: new Date().toISOString(), level: DATA_LEVELS[msg] ?? "info", msg, ...detail });
const fatal = (message) => {
  process.stderr.write(message + "\n");
  process.exit(1);
};

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  if (err instanceof ConfigError) fatal(err.message);
  throw err;
}

const assets = await build();
const feishu = createFeishuClient({
  appId: config.appId,
  appSecret: config.appSecret,
  apiBase: config.apiBase,
  accountsBase: config.accountsBase,
});
const sessions = createSessionStore({ ttlMs: config.sessionTtlMs });

let createDataService;
try {
  ({ createDataService } = await import("./data/service.mjs"));
} catch (err) {
  if (err?.code === "ERR_MODULE_NOT_FOUND" && String(err.message).includes("data/service.mjs"))
    fatal("数据层缺失：未找到 server/data/service.mjs，无法启动员工服务。");
  throw err;
}
if (typeof createDataService !== "function") fatal("数据层无效：server/data/service.mjs 未导出 createDataService。");
let data;
try {
  data = await createDataService({ config, feishu, env: process.env, log: logData });
} catch (err) {
  // Configuration problems from the data layer are reported like ours.
  if (Array.isArray(err?.problems) || err?.config) fatal(err.message);
  throw err;
}

let registry = new Map();
if (config.flowsConfig) {
  try {
    registry = loadFlowRegistry(JSON.parse(await readFile(config.flowsConfig, "utf8")), { hosts: config.flowHosts });
  } catch (err) {
    fatal(err?.name === "FlowError" ? err.message : "无法读取流程配置 CRM_FLOWS_CONFIG：" + (err?.code ?? err?.name));
  }
}
const ledger = createLedger();
const flows = createFlows({ registry, ledger, data, feishu, hosts: config.flowHosts, log });

const app = createApp({ config, feishu, sessions, data, assets, flows, log });
const server = createServer(
  { requestTimeout: 30_000, headersTimeout: 15_000, maxHeaderSize: 16 * 1024 },
  app,
);
server.keepAliveTimeout = 5_000;

const sweeper = setInterval(() => {
  app.sweep();
  ledger.sweep();
}, 60_000);
sweeper.unref();

// Catches submissions whose record-changed event never arrived.
const reconciler =
  registry.size && config.flowReconcileMs
    ? setInterval(
        () =>
          flows.reconcile().catch((err) =>
            log({ time: new Date().toISOString(), level: "error", msg: "flow.reconcile_failed", error: err?.name, code: err?.code }),
          ),
        config.flowReconcileMs,
      )
    : null;
reconciler?.unref();

server.listen(config.port, config.host, () => {
  const { address, port } = server.address();
  log({ time: new Date().toISOString(), level: "info", msg: "listening", address, port, source: config.dataSource });
});

let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log({ time: new Date().toISOString(), level: "info", msg: "shutdown", signal });
  clearInterval(sweeper);
  clearInterval(reconciler);
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
