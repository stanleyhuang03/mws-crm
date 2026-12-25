// Minimal Feishu OpenAPI client (tenant token cache, retries, bitable paging,
// OAuth code exchange). Tokens and response payloads are never logged or put
// into error messages.

const TOKEN_MARGIN_MS = 5 * 60_000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export class FeishuError extends Error {
  constructor(message, { status = 0, code = -1 } = {}) {
    super(message);
    this.name = "FeishuError";
    this.status = status;
    this.code = code;
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{appId:string, appSecret:string, apiBase?:string, fetch?:typeof fetch,
 *   timeoutMs?:number, retries?:number, sleep?:(ms:number)=>Promise<void>, now?:()=>number}} opts
 * @returns {import("../types.mjs").FeishuClient & {
 *   exchangeCode(a:{code:string, redirectUri:string, codeVerifier:string}): Promise<{accessToken:string, expiresIn:number}>,
 *   userInfo(token:string): Promise<import("../types.mjs").Identity>}}
 */
export function createFeishuClient({
  appId,
  appSecret,
  apiBase = "https://open.feishu.cn",
  accountsBase = "https://accounts.feishu.cn",
  fetch = globalThis.fetch,
  timeoutMs = 10_000,
  retries = 2,
  sleep = wait,
  now = Date.now,
}) {
  let cached = null; // {token, expiresAt}
  let inflight = null;

  // readOnly: a dropped connection may be asked again, because repeating the
  // call cannot change anything upstream. Timeouts are not retried: with a hung
  // upstream that would only keep every waiting user longer.
  async function call(path, { method = "GET", query, body, form, token, retry = true, readOnly = method === "GET", base = apiBase } = {}) {
    const url = new URL(path, base);
    if (url.origin !== new URL(base).origin) throw new FeishuError("非法的接口路径");
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    let payload;
    if (form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      payload = new URLSearchParams(form).toString();
    } else if (body !== undefined) {
      headers["Content-Type"] = "application/json; charset=utf-8";
      payload = JSON.stringify(body);
    }

    const failed = (err) => {
      const timeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      return new FeishuError(timeout ? "飞书接口超时" : "无法连接飞书接口", { status: 0 });
    };
    const pause = (attempt) => sleep(250 * 2 ** attempt + Math.floor(Math.random() * 100));
    const canRepeat = (err, attempt) =>
      retry && readOnly && attempt < retries && err?.name !== "TimeoutError" && err?.name !== "AbortError";

    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(url, {
          method,
          headers,
          body: payload,
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
        });
      } catch (err) {
        if (!canRepeat(err, attempt)) throw failed(err);
        await pause(attempt);
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && retry && attempt < retries) {
        await res.body?.cancel().catch(() => {});
        const hinted = Number(res.headers.get("retry-after"));
        const backoff = Number.isFinite(hinted) && hinted > 0 ? Math.min(hinted * 1000, 3000) : 250 * 2 ** attempt;
        await sleep(backoff + Math.floor(Math.random() * 100));
        continue;
      }
      let json = null;
      try {
        json = await res.json();
      } catch (err) {
        // A connection cut while the body is still arriving is a dropped
        // connection too; a complete non-JSON body is an error below.
        if (res.ok && !(err instanceof SyntaxError)) {
          if (!canRepeat(err, attempt)) throw failed(err);
          await pause(attempt);
          continue;
        }
      }
      const code = typeof json?.code === "number" ? json.code : -1;
      if (!res.ok || code !== 0)
        throw new FeishuError("飞书接口返回错误（" + (code === -1 ? res.status : code) + "）", {
          status: res.status,
          code,
        });
      return json;
    }
  }

  async function fetchTenantToken() {
    const json = await call("/open-apis/auth/v3/tenant_access_token/internal", {
      method: "POST",
      readOnly: true, // asking again only returns a token
      body: { app_id: appId, app_secret: appSecret },
    });
    const token = json.tenant_access_token ?? json.access_token;
    const expire = Number(json.expire ?? json.expires_in);
    if (typeof token !== "string" || !token || !(expire > 0))
      throw new FeishuError("飞书返回的应用凭证无效");
    // Refresh 5 minutes early; very short-lived tokens are used once and dropped.
    cached = { token, expiresAt: now() + Math.max(0, expire * 1000 - TOKEN_MARGIN_MS) };
    return token;
  }

  async function tenantToken() {
    if (cached && now() < cached.expiresAt) return cached.token;
    inflight ??= fetchTenantToken().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  async function request(path, { method = "GET", query, body, userToken, readOnly } = {}) {
    if (typeof path !== "string" || !path.startsWith("/open-apis/")) throw new FeishuError("非法的接口路径");
    const token = userToken ?? (await tenantToken());
    const json = await call(path, { method, query, body, token, readOnly });
    return json.data ?? {};
  }

  const recordOut = (item) => {
    const r = { record_id: item.record_id, fields: item.fields ?? {} };
    if (item.created_by) r.created_by = { id: item.created_by.id };
    if (item.created_time) r.created_time = item.created_time;
    return r;
  };

  // automaticFields adds created_by/created_time; user ids are open_id (the default user_id_type).
  async function* bitableRecords(appToken, tableId, { fieldNames, filter, viewId, automaticFields = false } = {}) {
    if (!SAFE_ID.test(appToken) || !SAFE_ID.test(tableId)) throw new FeishuError("多维表格标识无效");
    const path = `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records/search`;
    const body = { automatic_fields: automaticFields };
    if (fieldNames) body.field_names = fieldNames;
    if (filter) body.filter = filter;
    if (viewId) body.view_id = viewId;
    const seen = new Set();
    let pageToken;
    for (;;) {
      const data = await request(path, {
        method: "POST",
        readOnly: true,
        query: { page_size: 500, page_token: pageToken },
        body,
      });
      for (const item of data.items ?? []) yield recordOut(item);
      if (!data.has_more || !data.page_token) return;
      if (seen.has(data.page_token)) throw new FeishuError("多维表格分页标记重复");
      seen.add(data.page_token);
      pageToken = data.page_token;
    }
  }

  /** Up to 100 records by id, with creator (open_id). */
  async function batchGetRecords(appToken, tableId, recordIds) {
    if (!SAFE_ID.test(appToken) || !SAFE_ID.test(tableId)) throw new FeishuError("多维表格标识无效");
    const ids = recordIds.filter((id) => SAFE_ID.test(id));
    if (!ids.length) return [];
    if (ids.length > 100) throw new FeishuError("单次最多读取 100 条记录");
    const data = await request(`/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records/batch_get`, {
      method: "POST",
      readOnly: true,
      body: { record_ids: ids, user_id_type: "open_id", automatic_fields: true },
    });
    return (data.records ?? []).map(recordOut);
  }

  // Current token endpoint (v2 /open-apis/authen/v2/oauth/token is marked
  // historical). Authorization codes are single-use: never retried.
  async function exchangeCode({ code, redirectUri, codeVerifier }) {
    const json = await call("/oauth/v3/token", {
      method: "POST",
      base: accountsBase,
      retry: false,
      form: {
        grant_type: "authorization_code",
        client_id: appId,
        client_secret: appSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      },
    });
    if (typeof json.access_token !== "string" || !json.access_token)
      throw new FeishuError("飞书未返回用户凭证");
    return { accessToken: json.access_token, expiresIn: Number(json.expires_in) || 0 };
  }

  async function userInfo(userAccessToken) {
    const d = await request("/open-apis/authen/v1/user_info", { userToken: userAccessToken });
    if (typeof d.open_id !== "string" || !d.open_id || typeof d.tenant_key !== "string" || !d.tenant_key)
      throw new FeishuError("飞书用户信息不完整");
    const identity = { openId: d.open_id, tenantKey: d.tenant_key };
    if (d.union_id) identity.unionId = d.union_id;
    if (d.user_id) identity.userId = d.user_id;
    if (d.name) identity.name = d.name;
    return identity;
  }

  return { tenantToken, request, bitableRecords, batchGetRecords, exchangeCode, userInfo };
}
