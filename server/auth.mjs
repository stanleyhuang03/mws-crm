// Feishu OAuth login: one-time state + PKCE S256, bound to a short-lived signed
// cookie, identity-only (no scopes). Never falls back to demo data.
import { createHash } from "node:crypto";
import { randomId } from "./sessions.mjs";

const TXN_TTL_MS = 10 * 60_000;
const STATE_RE = /^[A-Za-z0-9_-]{43}$/;
const CODE_RE = /^[A-Za-z0-9_-]{1,1024}$/;
const HOME = "/crm/";

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Small self-contained HTML page for login outcomes and errors. */
export function sendPage(res, status, title, message, { retry = false, headers = {} } = {}) {
  const body =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${escapeHtml(title)}</title>` +
    "<style>body{font:16px/1.6 system-ui,sans-serif;margin:20vh auto;max-width:28em;padding:0 1em;color:#1f2329}" +
    "a{color:#3370ff}</style></head><body>" +
    `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>` +
    (retry ? '<p><a href="/crm/auth/login">重新登录</a></p>' : "") +
    "</body></html>";
  res.writeHead(status, { ...headers, "Content-Type": "text/html; charset=utf-8" });
  res.end(body);
}

export function redirect(res, location, headers = {}) {
  res.writeHead(302, { ...headers, Location: location });
  res.end();
}

/**
 * @param {{config:any, feishu:any, sessions:any, data:import("./types.mjs").DataService,
 *   cookies:ReturnType<import("./sessions.mjs").createCookies>, now?:()=>number, maxPending?:number}} deps
 */
export function createAuth({ config, feishu, sessions, data, cookies, now = Date.now, maxPending = 10_000 }) {
  /** @type {Map<string, {verifier:string, expiresAt:number}>} */
  const pending = new Map();

  function sweep() {
    const t = now();
    for (const [k, v] of pending) if (v.expiresAt <= t) pending.delete(k);
  }

  function take(state) {
    const txn = pending.get(state);
    pending.delete(state); // single use, whatever happens next
    return txn && txn.expiresAt > now() ? txn : null;
  }

  async function login(req, res) {
    const current = sessions.get(cookies.session.read(req));
    if (current) return redirect(res, HOME);
    if (pending.size >= maxPending) sweep();
    if (pending.size >= maxPending)
      return sendPage(res, 503, "请稍后再试", "当前登录请求过多，请稍后重试。", { retry: true });

    const state = randomId(32);
    const verifier = randomId(32); // 43 chars, RFC 7636 charset
    pending.set(state, { verifier, expiresAt: now() + TXN_TTL_MS });
    const url = new URL("/open-apis/authen/v1/authorize", config.accountsBase);
    url.search = new URLSearchParams({
      client_id: config.appId,
      redirect_uri: config.redirectUri,
      response_type: "code",
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    }).toString();
    redirect(res, url.href, { "Set-Cookie": cookies.login.set(state, TXN_TTL_MS / 1000) });
  }

  async function callback(req, res, ctx) {
    const q = new URL(req.url, "http://x").searchParams;
    const state = q.get("state") ?? "";
    const code = q.get("code") ?? "";
    const clearLogin = cookies.login.clear();
    const fail = (status, title, message, note, retry = true) => {
      ctx.note = note;
      sendPage(res, status, title, message, { retry, headers: { "Set-Cookie": clearLogin } });
    };

    const txn = STATE_RE.test(state) ? take(state) : null;
    if (!txn) return fail(400, "登录已失效", "登录请求已过期或已使用，请重新登录。", "state");
    const bound = cookies.login.read(req);
    if (bound !== state) return fail(400, "登录已失效", "登录请求与当前浏览器不匹配，请重新登录。", "binding");
    if (q.has("error")) return fail(403, "未完成授权", "你已取消飞书授权。如需使用，请重新登录并同意授权。", "denied");
    if (!CODE_RE.test(code)) return fail(400, "登录失败", "飞书未返回有效的授权码，请重新登录。", "code");

    let identity;
    try {
      const { accessToken } = await feishu.exchangeCode({
        code,
        redirectUri: config.redirectUri,
        codeVerifier: txn.verifier,
      });
      identity = await feishu.userInfo(accessToken);
    } catch (err) {
      ctx.error = err;
      return fail(502, "登录失败", "暂时无法通过飞书确认身份，请稍后重新登录。", "feishu");
    }

    if (!config.tenantKeys.includes(identity.tenantKey))
      return fail(403, "未授权", "当前飞书组织未开通销售工作台。", "tenant", false);

    let principal;
    try {
      principal = await data.principal(identity);
    } catch (err) {
      ctx.error = err;
      return fail(503, "暂时无法登录", "员工目录暂时不可用，请稍后重新登录。", "directory");
    }
    if (!principal) {
      // Say what is missing: the person can only pass it on if they are told.
      const why = await data.denial?.(identity).catch(() => null);
      return fail(403, "未授权", (why?.message ?? "你的账号尚未开通销售工作台。") + "请联系信息化负责人。", why ? "principal:" + why.code : "principal", false);
    }

    const previous = cookies.session.read(req);
    if (previous) sessions.revoke(previous);
    const session = sessions.create({ identity, principal });
    ctx.staffCode = principal.staffCode;
    ctx.note = "login";
    redirect(res, HOME, {
      "Set-Cookie": [cookies.session.set(session.id, Math.floor(config.sessionTtlMs / 1000)), clearLogin],
    });
  }

  return {
    login,
    callback,
    sweep,
    get pending() {
      return pending.size;
    },
  };
}
