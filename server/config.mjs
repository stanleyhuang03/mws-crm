// Environment → frozen config. Fails fast with every problem listed at once;
// secret values are never echoed back.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export class ConfigError extends Error {
  constructor(problems) {
    super("配置无效：\n" + problems.map((p) => "  - " + p).join("\n"));
    this.name = "ConfigError";
    this.problems = problems;
  }
}

function origin(name, raw, problems, { required = true } = {}) {
  if (!raw) {
    if (required) problems.push(name + " 缺失");
    return null;
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    problems.push(name + " 不是有效网址");
    return null;
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    problems.push(name + " 必须使用 https（仅本机地址允许 http）");
    return null;
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    problems.push(name + " 只能是源地址（协议+域名+端口），不能带路径或参数");
    return null;
  }
  return url;
}

function integer(name, raw, fallback, min, max, problems) {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw) || +raw < min || +raw > max) {
    problems.push(`${name} 必须是 ${min}–${max} 之间的整数`);
    return fallback;
  }
  return +raw;
}

/** @param {Record<string, string|undefined>} env */
export function loadConfig(env = process.env) {
  const problems = [];
  const text = (name) => (env[name] ?? "").trim();
  const required = (name) => {
    const v = text(name);
    if (!v) problems.push(name + " 缺失");
    return v;
  };

  const base = origin("CRM_BASE_URL", text("CRM_BASE_URL"), problems);
  const apiBase = origin("FEISHU_API_BASE", text("FEISHU_API_BASE") || "https://open.feishu.cn", problems);
  const accountsBase = origin(
    "FEISHU_ACCOUNTS_BASE",
    text("FEISHU_ACCOUNTS_BASE") || "https://accounts.feishu.cn",
    problems,
  );

  const appId = required("FEISHU_APP_ID");
  const appSecret = required("FEISHU_APP_SECRET");

  const tenantKeys = text("FEISHU_TENANT_KEYS")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tenantKeys.length) problems.push("FEISHU_TENANT_KEYS 缺失（逗号分隔的允许租户 tenant_key）");

  const sessionSecret = env.SESSION_SECRET ?? "";
  if (Buffer.byteLength(sessionSecret, "utf8") < 32)
    problems.push("SESSION_SECRET 缺失或不足 32 字节");

  const ttlMinutes = integer("SESSION_TTL_MINUTES", text("SESSION_TTL_MINUTES"), 480, 5, 7 * 24 * 60, problems);
  const port = integer("PORT", text("PORT"), 8787, 0, 65535, problems);
  const host = text("HOST") || "127.0.0.1";

  const verificationToken = text("FEISHU_EVENT_VERIFICATION_TOKEN");
  const encryptKey = text("FEISHU_EVENT_ENCRYPT_KEY");
  if (!!verificationToken !== !!encryptKey)
    problems.push(
      "FEISHU_EVENT_VERIFICATION_TOKEN 与 FEISHU_EVENT_ENCRYPT_KEY 必须同时配置（都不配置则关闭事件回调）",
    );

  const dataSource = text("CRM_DATA_SOURCE") || "bitable";
  if (!["fixture", "synthetic", "bitable"].includes(dataSource))
    problems.push("CRM_DATA_SOURCE 只能是 fixture、synthetic 或 bitable");
  else if (dataSource !== "bitable" && text("CRM_ALLOW_FIXTURE") !== "1")
    problems.push("CRM_DATA_SOURCE=" + dataSource + " 会用样例数据代替员工数据，仅在设置 CRM_ALLOW_FIXTURE=1 时允许");

  const testStaffCodes = [...new Set(text("CRM_TEST_STAFF_CODES")
    .split(",").map((code) => code.trim()).filter(Boolean))];
  if (testStaffCodes.some((code) => code.length > 64 || /[\s*\u0000-\u001f\u007f]/u.test(code)))
    problems.push("CRM_TEST_STAFF_CODES 须为逗号分隔的员工编码，不允许通配符");

  const trustProxy = text("CRM_TRUST_PROXY");
  if (trustProxy && !["0", "1"].includes(trustProxy)) problems.push("CRM_TRUST_PROXY 只能是 0 或 1");

  const flowsConfig = text("CRM_FLOWS_CONFIG");
  const flowHosts = (text("CRM_FLOW_HOSTS") || "feishu.cn")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const h of flowHosts)
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)) problems.push(`CRM_FLOW_HOSTS 含无效域名 ${h}`);
  const reconcileMinutes = integer("CRM_FLOW_RECONCILE_MINUTES", text("CRM_FLOW_RECONCILE_MINUTES"), 15, 0, 24 * 60, problems);

  if (problems.length) throw new ConfigError(problems);

  const baseUrl = base.origin;
  return Object.freeze({
    baseUrl,
    secure: base.protocol === "https:",
    redirectUri: baseUrl + "/crm/auth/callback",
    appId,
    appSecret,
    tenantKeys: Object.freeze(tenantKeys),
    sessionSecret,
    sessionTtlMs: ttlMinutes * 60_000,
    events:
      verificationToken && encryptKey
        ? Object.freeze({ verificationToken, encryptKey })
        : null,
    apiBase: apiBase.origin,
    accountsBase: accountsBase.origin,
    port,
    host,
    dataSource,
    testStaffCodes: Object.freeze(testStaffCodes),
    trustProxy: trustProxy === "1",
    flowsConfig: flowsConfig || null,
    flowHosts: Object.freeze(flowHosts),
    flowReconcileMs: reconcileMinutes * 60_000,
  });
}
