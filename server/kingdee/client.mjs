// Server only. Fixed RPCs for authentication, read-only queries and cleanup.
import { normalizeBusinessInfo } from "./metadata.mjs";

const LOGIN =
  "Kingdee.BOS.WebApi.ServicesStub.AuthService.ValidateUser.common.kdsvc";
const APP_LOGIN =
  "Kingdee.BOS.WebApi.ServicesStub.AuthService.LoginByAppSecret.common.kdsvc";
const LOGOUT =
  "Kingdee.BOS.WebApi.ServicesStub.AuthService.Logout.common.kdsvc";
const QUERY =
  "Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.ExecuteBillQuery.common.kdsvc";
const METADATA =
  "Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.QueryBusinessInfo.common.kdsvc";
export const CRM_FORMS = Object.freeze([
  "BD_Customer",
  "BD_MATERIAL",
  "SAL_OUTSTOCK",
  "SAL_RETURNSTOCK",
]);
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

const SESSION_ID = "kdservice-sessionid";
function checkSid(sid) {
  if (typeof sid !== "string" || !/^[A-Za-z0-9._~+\/=-]{1,1024}$/.test(sid))
    throw new KingdeeError("SESSION", "金蝶会话格式无效");
}

function updateCookies(session, headers, url) {
  const { jar } = session;
  let receivedSid;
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
    const expired = i === pair.length - 1 || expiry <= Date.now();
    if (name.toLowerCase() === SESSION_ID) {
      const sid = expired ? "" : pair.slice(i + 1);
      if (sid) checkSid(sid);
      if (receivedSid !== undefined && sid !== receivedSid)
        throw new KingdeeError("SESSION", "金蝶返回的会话不一致");
      receivedSid = sid;
      session.bound = true;
      if (expired) jar.delete(SESSION_ID);
      else jar.set(SESSION_ID, { pair: SESSION_ID + "=" + sid, expiry, sid });
    } else if (expired) jar.delete(name);
    else jar.set(name, { pair, expiry });
  }
}
function cookieHeader({ jar, bound }) {
  const pairs = [];
  for (const [key, cookie] of jar) {
    if (cookie.expiry <= Date.now()) jar.delete(key);
    else pairs.push(cookie.pair);
  }
  return bound && !jar.has(SESSION_ID) ? "" : pairs.join("; ");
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
  appId,
  appSecret,
  expectedDataCenterName,
  lcid = 2052,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
} = {}) {
  const root = applicationRoot(baseUrl);
  const app = appId !== undefined || appSecret !== undefined;
  const pinned = expectedDataCenterName !== undefined;
  const required = [acctId, username];
  if (app) required.push(appId, appSecret);
  else required.push(password);
  if (app || pinned) required.push(expectedDataCenterName);
  if (
    (app && password !== undefined) ||
    !required.every((v) => typeof v === "string" && v.trim()) ||
    !positive(lcid, 65535) ||
    !positive(timeoutMs, 120000) ||
    typeof fetchImpl !== "function"
  )
    invalid("金蝶只读连接配置不完整");

  let active = null,
    loginInFlight = null;
  async function request(rpc, args, session) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {
        Accept: "application/json",
        "Content-Type": "application/json; charset=utf-8",
      };
      if (rpc === QUERY || rpc === LOGOUT || rpc === METADATA) {
        const cookies = cookieHeader(session);
        if (!cookies) throw new KingdeeError("SESSION", "金蝶会话已过期");
        headers.Cookie = cookies;
        const sid = session.jar.get(SESSION_ID)?.sid;
        if (sid) headers[SESSION_ID] = sid;
      }
      // The app login takes named fields. Legacy calls have a positional envelope.
      const body = JSON.stringify(
        rpc === APP_LOGIN
          ? args
          : {
              format: 1,
              useragent: "ApiClient",
              rid: String(crypto.getRandomValues(new Uint32Array(1))[0] >>> 1),
              parameters: JSON.stringify(args),
              timestamp: new Date().toISOString(),
              v: "1.0",
            },
      );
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
      // The .NET endpoint may return plain True/False instead of JSON booleans.
      if (rpc === LOGOUT) return /^true$/i.test(text.trim());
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
      if (rpc !== LOGOUT)
        updateCookies(session, res.headers, new URL(QUERY, root));
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  async function end(session) {
    try {
      if ((await request(LOGOUT, [], session)) === true) return true;
      throw new KingdeeError("LOGOUT", "金蝶未确认注销");
    } finally {
      session.jar.clear();
    }
  }

  async function login() {
    const session = { jar: new Map(), bound: false };
    const result = app
      ? await request(
          APP_LOGIN,
          { acctID: acctId, username, appId, appSecret, lcid },
          session,
        )
      : await request(LOGIN, [acctId, username, password, lcid], session);
    // A -5 result requires interactive processing. Never override it for a
    // background integration, and never force a logged-in user offline.
    if (result?.LoginResultType !== 1)
      throw new KingdeeError("AUTH", "金蝶登录未通过");
    const sid = result.KDSVCSessionId;
    if (sid != null && sid !== "") {
      checkSid(sid);
      // Some deployments provide the session ID only in the JSON body.
      if (session.bound && session.jar.get(SESSION_ID)?.sid !== sid)
        throw new KingdeeError("SESSION", "金蝶返回的会话不一致");
      if (!session.bound) {
        session.jar.set(SESSION_ID, {
          pair: SESSION_ID + "=" + sid,
          expiry: Infinity,
          sid,
        });
        session.bound = true;
      }
    }
    if (pinned) {
      const ctx = result.Context;
      const ids = ["DBid", "DBId", "DBID"].filter(
        (k) => ctx && Object.hasOwn(ctx, k),
      );
      if (
        !ids.length ||
        !ids.every((k) => ctx[k] === acctId) ||
        ctx.DataCenterName !== expectedDataCenterName
      ) {
        if (cookieHeader(session)) await end(session).catch(() => {});
        throw new KingdeeError("ACCOUNT", "金蝶账套标识或名称未通过核验");
      }
      session.orgId = ctx.CurrentOrganizationInfo?.ID;
    }
    if (!cookieHeader(session))
      throw new KingdeeError("SESSION", "未取得金蝶会话");
    active = session;
    return session;
  }
  function getSession() {
    if (active && cookieHeader(active)) return active;
    return (loginInFlight ??= login().finally(() => {
      loginInFlight = null;
    }));
  }
  async function verifyAccount() {
    if (!pinned) invalid("核验账套须提供目标账套名称");
    await getSession();
    return { verified: true };
  }
  async function currentOrganization() {
    if (!pinned) invalid("查询组织须先锁定账套");
    const session = await getSession();
    const id = String(session.orgId);
    if (!/^[1-9]\d{0,18}$/.test(id)) rejected();
    const [row] = await read(
      {
        formId: "ORG_Organizations",
        fields: ["FOrgId", "FNumber"],
        filter: "FOrgId=" + id,
        order: "FOrgId ASC",
      },
      true,
      session,
    );
    if (
      String(row?.FOrgId) !== id ||
      typeof row.FNumber !== "string" ||
      !/^[\p{L}\p{N}._-]{1,64}$/u.test(row.FNumber)
    )
      rejected();
    return row.FNumber;
  }
  async function describe(formId) {
    if (!pinned || !CRM_FORMS.includes(formId))
      invalid("核对元数据须锁定账套及指定业务表单");
    const session = await getSession();
    const result = await request(
      METADATA,
      [JSON.stringify({ FormId: formId })],
      session,
    );
    try {
      return normalizeBusinessInfo(formId, result);
    } catch {
      rejected();
    }
  }
  async function logout() {
    if (loginInFlight) await loginInFlight;
    const session = active;
    active = null;
    return session ? end(session) : true;
  }
  async function read(options, sample, existingSession) {
    const { fields, limit, maxRows, indices, data } = querySpec(options);
    const session = existingSession ?? (await getSession());
    const rows = [];
    const seen = new Set();
    for (;;) {
      const count = sample ? 1 : Math.min(limit, maxRows + 1 - rows.length);
      let page;
      try {
        const packet = { ...data, StartRow: rows.length, Limit: count };
        if (sample) packet.TopRowCount = 1;
        page = await request(QUERY, [JSON.stringify(packet)], session);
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
          active === session &&
          (err.code === "RESPONSE" ||
            err.code === "SESSION" ||
            [401, 403].includes(err.status))
        ) {
          active = null;
          if (app && err.code !== "SESSION") await end(session).catch(() => {});
        }
        throw err;
      }
      if (sample || page.length < count) return rows;
    }
  }
  return {
    query: (options) => read(options, false),
    sample: (options) => read(options, true),
    verifyAccount,
    currentOrganization,
    describe,
    logout,
  };
}
