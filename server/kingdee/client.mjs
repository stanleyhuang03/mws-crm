// Server only. Two fixed RPCs, a private cookie jar per client, and no session
// eviction. Keep the upstream account restricted to read-only query permissions.
const LOGIN =
  "Kingdee.BOS.WebApi.ServicesStub.AuthService.ValidateUser.common.kdsvc";
const QUERY =
  "Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.ExecuteBillQuery.common.kdsvc";
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const column = (key) =>
  typeof key === "string" &&
  key.length <= 255 &&
  key
    .split(".")
    .every(
      (part) =>
        IDENTIFIER.test(part) &&
        !["__proto__", "prototype", "constructor"].includes(part),
    );
const positive = (n, cap) => Number.isSafeInteger(n) && n > 0 && n <= cap;

export class KingdeeError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = "KingdeeError";
    this.code = code;
    this.status = status;
    this.config = code === "CONFIG";
  }
}
function invalid(message) {
  throw new KingdeeError("CONFIG", message);
}
function rejected() {
  throw new KingdeeError("RESPONSE", "金蝶未返回有效的查询结果");
}

function applicationRoot(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    invalid("金蝶服务地址无效");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*$/.test(url.pathname)
  )
    invalid("金蝶服务地址必须是 HTTPS 应用根路径");
  url.pathname =
    url.pathname === "/" ? "/K3Cloud/" : url.pathname.replace(/\/?$/, "/");
  return url;
}

// FilterString is built from controlled integration config only. Never use
// browser text as a filter. Reject statement delimiters and extra commands.
function querySpec({
  formId,
  fields,
  filter = "",
  order = "FID ASC",
  limit = 1000,
  maxRows = 50000,
} = {}) {
  if (typeof formId !== "string" || !IDENTIFIER.test(formId))
    invalid("金蝶表单标识无效");
  if (
    !Array.isArray(fields) ||
    !positive(fields.length, 256) ||
    !fields.every(column) ||
    new Set(fields.map((f) => f.toLowerCase())).size !== fields.length
  )
    invalid("金蝶查询字段无效或重复");
  if (!positive(limit, 2000) || !positive(maxRows, 1_000_000))
    invalid("金蝶分页或行数上限无效");
  if (
    typeof filter !== "string" ||
    filter.length > 8192 ||
    /[;\x00-\x1F]|--|\/\*|\*\//.test(filter) ||
    /\b(?:insert|update|delete|drop|alter|create|truncate|exec(?:ute)?|merge|union|grant|revoke|select)\b/i.test(
      filter,
    )
  )
    invalid("金蝶查询条件无效");
  if (typeof order !== "string" || order.length > 1024)
    invalid("金蝶查询排序无效");
  const ordered = order.split(",").map((s) => {
    const [key, dir = "ASC", ...other] = s.trim().split(/\s+/);
    if (!column(key) || !/^(ASC|DESC)$/i.test(dir) || other.length)
      invalid("金蝶查询排序无效");
    return [key, dir.toUpperCase()];
  });
  const fieldNames = fields.map((f) => f.toLowerCase());
  const indices = ordered.map(([key]) => fieldNames.indexOf(key.toLowerCase()));
  return {
    fields: [...fields],
    limit,
    maxRows,
    // If the mapper requested every ordering field, detect a non-unique
    // sort across page boundaries instead of silently adding duplicate rows.
    indices: indices.includes(-1) ? null : indices,
    data: {
      FormId: formId,
      TopRowCount: 0,
      FilterString: filter,
      OrderString: ordered.map((t) => t.join(" ")).join(","),
      FieldKeys: fields.join(","),
    },
  };
}

function updateCookies(jar, headers, url) {
  const lines = headers.getSetCookie?.() ?? [headers.get("set-cookie") ?? ""];
  for (const line of lines) {
    const [pair, ...attrs] = line.split(";").map((v) => v.trim());
    const i = pair.indexOf("="),
      name = pair.slice(0, i);
    if (i < 1 || !/^[\w.-]+$/.test(name) || /[\s,\x00-\x1F]/.test(pair))
      continue;
    const flags = Object.fromEntries(
      attrs.map((item) => {
        const [key, ...value] = item.split("=");
        return [key.toLowerCase(), value.join("=")];
      }),
    );
    const domain = flags.domain?.replace(/^\./, "").toLowerCase();
    if (
      domain &&
      domain !== url.hostname &&
      !url.hostname.endsWith("." + domain)
    )
      continue;
    if (flags.path && !url.pathname.startsWith(flags.path.replace(/\/?$/, "/")))
      continue;
    const expiry =
      flags["max-age"] != null
        ? Date.now() + 1000 * Number(flags["max-age"])
        : Date.parse(flags.expires);
    if (i === pair.length - 1 || expiry <= Date.now()) jar.delete(name);
    else jar.set(name, { pair, expiry });
  }
}
function cookieHeader(jar) {
  const pairs = [];
  for (const [key, cookie] of jar) {
    if (cookie.expiry <= Date.now()) jar.delete(key);
    else pairs.push(cookie.pair);
  }
  return pairs.join("; ");
}

/**
 * Fields are returned in their original spelling, including dotted keys.
 * Use a unique order for the requested grain (e.g. FID,FEntryID on lines)
 * and a fixed extraction cutoff when upstream documents may change.
 */
export function createKingdeeClient({
  baseUrl,
  acctId,
  username,
  password,
  lcid = 2052,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
} = {}) {
  const root = applicationRoot(baseUrl);
  if (
    ![acctId, username, password].every(
      (v) => typeof v === "string" && v.trim(),
    ) ||
    !positive(lcid, 65535) ||
    !positive(timeoutMs, 120000) ||
    typeof fetchImpl !== "function"
  )
    invalid("金蝶只读连接配置不完整");

  let active = null,
    loginInFlight = null;
  async function request(rpc, args, jar) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {
        Accept: "application/json",
        "Content-Type": "application/json; charset=utf-8",
      };
      if (rpc === QUERY) {
        headers.Cookie = cookieHeader(jar);
        if (!headers.Cookie)
          throw new KingdeeError("SESSION", "金蝶会话已过期");
      }
      // Non-SDK protocol: parameters is itself a JSON-encoded positional array.
      const body = JSON.stringify({
        format: 1,
        useragent: "ApiClient",
        rid: String(crypto.getRandomValues(new Uint32Array(1))[0] >>> 1),
        parameters: JSON.stringify(args),
        timestamp: new Date().toISOString(),
        v: "1.0",
      });
      let res, text;
      try {
        res = await fetchImpl(new URL(rpc, root).href, {
          method: "POST",
          headers,
          body,
          redirect: "error",
          cache: "no-store",
          signal: controller.signal,
        });
        if (res.ok) text = await res.text();
        else await res.body?.cancel();
      } catch {
        throw controller.signal.aborted
          ? new KingdeeError("TIMEOUT", "金蝶接口超时")
          : new KingdeeError("NETWORK", "无法连接金蝶服务");
      }
      if (!res.ok)
        throw new KingdeeError("HTTP", "金蝶接口请求失败", res.status);
      if (!text || text.trimStart().startsWith("response_error:")) rejected();
      let json;
      try {
        json = JSON.parse(text, (_key, value, ctx) =>
          typeof value === "number" &&
          Number.isInteger(value) &&
          !Number.isSafeInteger(value)
            ? ctx.source
            : value,
        );
      } catch {
        rejected();
      }
      updateCookies(jar, res.headers, new URL(QUERY, root));
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  async function login() {
    const jar = new Map();
    const result = await request(
      LOGIN,
      [acctId, username, password, lcid],
      jar,
    );
    // A -5 result requires interactive processing. Never override it for a
    // background integration, and never force a logged-in user offline.
    if (result?.LoginResultType !== 1)
      throw new KingdeeError("AUTH", "金蝶登录未通过");
    if (!cookieHeader(jar)) throw new KingdeeError("SESSION", "未取得金蝶会话");
    active = jar;
    return jar;
  }
  async function query(options) {
    const { fields, limit, maxRows, indices, data } = querySpec(options);
    const jar =
      active && cookieHeader(active)
        ? active
        : await (loginInFlight ??= login().finally(() => {
            loginInFlight = null;
          }));
    const rows = [];
    const seen = new Set();
    for (;;) {
      const count = Math.min(limit, maxRows + 1 - rows.length);
      let page;
      try {
        const packet = { ...data, StartRow: rows.length, Limit: count };
        page = await request(QUERY, [JSON.stringify(packet)], jar);
        if (!Array.isArray(page) || page.length > count) rejected();
        for (const row of page) {
          if (
            !Array.isArray(row) ||
            row.length !== fields.length ||
            row.some((v) => v !== null && typeof v === "object")
          )
            rejected();
          if (rows.length === maxRows)
            throw new KingdeeError("LIMIT", "金蝶结果超过上限，请缩小查询范围");
          if (indices) {
            const next = JSON.stringify(indices.map((i) => row[i]));
            if (seen.has(next))
              throw new KingdeeError(
                "ORDER",
                "金蝶排序键重复，请指定唯一的单据及分录排序",
              );
            seen.add(next);
          }
          rows.push(Object.fromEntries(fields.map((key, i) => [key, row[i]])));
        }
      } catch (err) {
        if (
          active === jar &&
          (err.code === "RESPONSE" ||
            err.code === "SESSION" ||
            [401, 403].includes(err.status))
        )
          active = null;
        throw err;
      }
      if (page.length < count) return rows;
    }
  }
  return { query };
}
