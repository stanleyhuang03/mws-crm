// HTTP layer of the staff BFF: routing, session gate, security headers, CSRF,
// rate limiting, Feishu event callback and audit logging.
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { brotliCompress, brotliCompressSync, constants as zlibConstants, gzip, gzipSync } from "node:zlib";
import { createAuth, redirect, sendPage } from "./auth.mjs";
import { createCookies } from "./sessions.mjs";
import { parseCallback, createDeduper, normalizeEvent, EventError } from "./feishu/events.mjs";
import { createFlows, createLedger, FlowError } from "./flows.mjs";

const PRINCIPAL_RECHECK_MS = 5 * 60_000;
const EVENT_BODY_LIMIT = 1024 * 1024;
const SMALL_BODY_LIMIT = 1024;
const BODY_TIMEOUT_MS = 10_000;
const MAX_URL = 2048;
// Same policy as the <meta> in src/index.html, plus what only a header can say.
// The Feishu client opens web apps in its own webview, so nobody may frame us.
const CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; " +
  "form-action 'none'; frame-ancestors 'none'";
const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
};
const STATUSES = new Set(["", "supplied", "need", "testing", "lead", "hold"]);
const CONTROL = /[\u0000-\u001f\u007f]/;

class HttpError extends Error {
  constructor(status, message, { close = false } = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.close = close;
  }
}

// Compression -------------------------------------------------------------
// Snapshots are large JSON (a project lead's is ~3 MB raw, ~250 KB gzipped)
// and phones are on mobile networks, so text bodies are compressed when the
// client asks. Small bodies are not worth the CPU.
const COMPRESS_MIN = 1024;
const BR_OPTIONS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } };
const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

/** Picks "br", "gzip" or null from an Accept-Encoding header (q=0 means refused). */
export function pickEncoding(header) {
  const accepted = new Map();
  for (const part of String(header ?? "").toLowerCase().split(",")) {
    const [name, ...params] = part.split(";").map((s) => s.trim());
    if (!name) continue;
    const q = params.find((p) => p.startsWith("q="));
    accepted.set(name, q ? Number(q.slice(2)) : 1);
  }
  const ok = (name) => (accepted.get(name) ?? accepted.get("*") ?? 0) > 0;
  return ok("br") ? "br" : ok("gzip") ? "gzip" : null;
}

/** Writes a complete response, compressed when worthwhile and accepted. */
async function send(res, status, headers, body, precompressed) {
  res.setHeader("Vary", "Accept-Encoding");
  let out = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const encoding = out.length >= COMPRESS_MIN ? pickEncoding(res.req?.headers?.["accept-encoding"]) : null;
  if (encoding) {
    out = precompressed?.[encoding] ?? (await (encoding === "br" ? brotliAsync(out, BR_OPTIONS) : gzipAsync(out)));
    headers = { ...headers, "Content-Encoding": encoding };
  }
  if (res.destroyed) return;
  res.writeHead(status, { ...headers, "Content-Length": out.length });
  res.end(out);
}

function json(res, status, body, headers = {}) {
  return send(res, status, { ...headers, "Content-Type": "application/json; charset=utf-8" }, JSON.stringify(body)).catch(
    () => res.destroy(),
  );
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"]) > limit)
      return reject(new HttpError(413, "请求体过大", { close: true }));
    const chunks = [];
    let size = 0;
    const done = (err, value) => {
      clearTimeout(timer);
      req.off("data", onData).off("end", onEnd).off("error", onError);
      err ? reject(err) : resolve(value);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limit) done(new HttpError(413, "请求体过大", { close: true }));
      else chunks.push(chunk);
    };
    const onEnd = () => done(null, Buffer.concat(chunks));
    const onError = () => done(new HttpError(400, "请求读取失败", { close: true }));
    const timer = setTimeout(() => done(new HttpError(408, "请求超时", { close: true })), BODY_TIMEOUT_MS);
    req.on("data", onData).on("end", onEnd).on("error", onError);
  });
}

function createRateLimiter({ capacity, perSecond, now, max = 100_000 }) {
  const buckets = new Map();
  const refill = (b, t) => {
    b.tokens = Math.min(capacity, b.tokens + ((t - b.at) / 1000) * perSecond);
    b.at = t;
  };
  function sweep() {
    const t = now();
    for (const [k, b] of buckets) {
      refill(b, t);
      if (b.tokens >= capacity) buckets.delete(k);
    }
  }
  return {
    take(key) {
      const t = now();
      let b = buckets.get(key);
      if (!b) {
        if (buckets.size >= max) sweep();
        if (buckets.size >= max) buckets.delete(buckets.keys().next().value);
        b = { tokens: capacity, at: t };
        buckets.set(key, b);
      }
      refill(b, t);
      if (b.tokens < 1) return false;
      b.tokens -= 1;
      return true;
    },
    sweep,
  };
}

/** Static files for staff mode: no demo/*, index.html switched to data-view="staff". */
function prepareAssets(assets) {
  const served = new Map();
  for (const [name, body] of assets) {
    if (name.startsWith("demo/") || !/^[a-z0-9-]+\.(?:html|js|css)$/.test(name)) continue;
    let content = String(body);
    if (name === "index.html") {
      const staff = content.replace(/\bdata-view="[^"]*"/, 'data-view="staff"');
      if (staff === content && !content.includes('data-view="staff"'))
        throw Error('index.html 缺少 data-view 属性，无法切换为员工模式');
      content = staff;
    }
    served.set(name, content);
  }
  if (!served.has("index.html")) throw Error("构建产物缺少 index.html");
  // On Back the browser gets the page again (no-store) but reuses a stored
  // script or style without asking, whatever Cache-Control says. After a
  // deployment that would run the old script in the new page, so the addresses
  // carry a tag of this build's bytes: a new build is never found in the store.
  const hash = createHash("sha256");
  for (const [name, content] of served) hash.update(name + "\0" + Buffer.byteLength(content) + "\0" + content);
  const build = hash.digest("base64url").slice(0, 12);
  const names = [...served.keys()].filter((n) => n !== "index.html").map((n) => n.replace(".", "\\."));
  const refs = names.length ? new RegExp(`(["'])((?:/crm/|\\./)(?:${names.join("|")}))\\1`, "g") : null;
  const files = new Map();
  for (const [name, text] of served) {
    const buf = Buffer.from(refs ? text.replace(refs, `$1$2?v=${build}$1`) : text);
    files.set(name, {
      body: buf,
      type: TYPES[name.split(".").pop()],
      // Weak: the same tag covers the plain, gzip and br bodies.
      etag: 'W/"' + createHash("sha256").update(buf).digest("base64url").slice(0, 22) + '"',
      encoded: buf.length >= COMPRESS_MIN ? { gzip: gzipSync(buf), br: brotliCompressSync(buf, BR_OPTIONS) } : null,
    });
  }
  return files;
}

/** Strict validation of GET /crm/state/matches. Returns null when invalid. */
export function parseMatchesQuery(params) {
  const keys = ["customer", "status", "product", "page"];
  for (const k of params.keys()) if (!keys.includes(k)) return null;
  for (const k of keys) if (params.getAll(k).length > 1) return null;
  const customer = params.get("customer") ?? "";
  const status = params.get("status") ?? "";
  const product = params.get("product") ?? "";
  const page = params.get("page") ?? "0";
  if (!customer || customer.length > 64 || CONTROL.test(customer)) return null;
  if (!STATUSES.has(status)) return null;
  if (product.length > 32 || CONTROL.test(product)) return null;
  if (!/^\d{1,5}$/.test(page) || +page > 10_000) return null;
  return { customer, status, product, page: +page };
}

/**
 * @param {{config:any, feishu:any, sessions:ReturnType<import("./sessions.mjs").createSessionStore>,
 *   data:import("./types.mjs").DataService, assets:Map<string,string|Buffer>,
 *   flows?:ReturnType<import("./flows.mjs").createFlows>,
 *   log?:(entry:object)=>void, now?:()=>number, rate?:{capacity:number, perSecond:number}}} deps
 */
export function createApp({
  config,
  feishu,
  sessions,
  data,
  assets,
  flows,
  log = () => {},
  now = Date.now,
  rate = { capacity: 120, perSecond: 2 },
}) {
  // Without a flow registry every flow reports "流程尚未接入".
  flows ??= createFlows({ registry: new Map(), ledger: createLedger({ now }), data, feishu, hosts: [], log, now });
  const cookies = createCookies({ secret: config.sessionSecret, secure: config.secure });
  const auth = createAuth({ config, feishu, sessions, data, cookies, now });
  const dedupe = createDeduper({ now });
  const limiter = createRateLimiter({ ...rate, now });
  const files = prepareAssets(assets);
  const baseHeaders = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": CSP,
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    ...(config.secure ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
  };

  const clientIp = (req) => {
    if (config.trustProxy) {
      const hops = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (hops.length) return hops.at(-1);
    }
    return req.socket?.remoteAddress ?? "unknown";
  };

  const sameOrigin = (req) => {
    const origin = req.headers.origin;
    const site = req.headers["sec-fetch-site"];
    if (origin !== undefined && origin !== config.baseUrl) return false;
    if (site !== undefined && site !== "same-origin") return false;
    return origin !== undefined || site !== undefined;
  };

  const isJson = (req) =>
    String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase() === "application/json";

  async function authenticate(req, ctx) {
    const id = cookies.session.read(req);
    const session = sessions.get(id);
    if (!session) return null;
    if (data.verifySession || now() - session.checkedAt >= PRINCIPAL_RECHECK_MS) {
      // Re-resolve so de-authorised staff lose access within minutes.
      const principal = data.verifySession
        ? await data.verifySession(session.identity, session.principal)
        : await data.principal(session.identity);
      if (!principal) {
        sessions.revoke(session.id);
        ctx.note = "deauthorised";
        return null;
      }
      sessions.update(session.id, { principal, checkedAt: now() });
    }
    ctx.staffCode = session.principal.staffCode;
    return session;
  }

  const expired = (req, res) =>
    json(res, 401, { error: "登录过期" }, req.headers.cookie ? { "Set-Cookie": cookies.session.clear() } : {});

  // Route handlers ---------------------------------------------------------

  async function health(req, res) {
    let h;
    try {
      h = await data.health();
    } catch {
      h = { ok: false, source: config.dataSource };
    }
    const body = { ok: !!h?.ok, source: String(h?.source ?? config.dataSource) };
    if (h?.asOf) body.asOf = String(h.asOf);
    if (h?.loadedAt) body.loadedAt = String(h.loadedAt);
    json(res, body.ok ? 200 : 503, body);
  }

  async function index(req, res, ctx) {
    if (!(await authenticate(req, ctx))) return redirect(res, "/crm/auth/login");
    const f = files.get("index.html");
    await send(res, 200, { "Content-Type": f.type }, f.body, f.encoded);
  }

  const asset = (name) => async (req, res, ctx) => {
    if (!(await authenticate(req, ctx))) return expired(req, res);
    const f = files.get(name);
    // Scripts and styles hold no business data and are the same for everyone.
    // The browser may keep them but must ask every time, so the session is
    // still checked; only the unchanged bytes are not sent again.
    const headers = { "Content-Type": f.type, "Cache-Control": "private, no-cache", ETag: f.etag };
    const known = String(req.headers["if-none-match"] ?? "").split(",").map((s) => s.trim());
    if (known.includes(f.etag)) {
      res.setHeader("Vary", "Accept-Encoding");
      res.writeHead(304, headers);
      return res.end();
    }
    await send(res, 200, headers, f.body, f.encoded);
  };

  const canTest = (principal) => config.testStaffCodes?.includes(principal.staffCode) === true;

  async function state(req, res, ctx) {
    const session = await authenticate(req, ctx);
    if (!session) return expired(req, res);
    const live = await data.snapshot(session.principal);
    const { canTest: _ignored, ...body } = live;
    if (canTest(session.principal)) body.canTest = true;
    await json(res, 200, body);
  }

  async function matches(req, res, ctx, url) {
    const session = await authenticate(req, ctx);
    if (!session) return expired(req, res);
    const query = parseMatchesQuery(url.searchParams);
    if (!query) throw new HttpError(400, "参数无效");
    ctx.customer = query.customer;
    await json(res, 200, await data.matches(session.principal, query));
  }

  const testSpace = (matrix) => async (req, res, ctx, url) => {
    const session = await authenticate(req, ctx);
    if (!session) return expired(req, res);
    if (!canTest(session.principal)) throw new HttpError(403, "无测试权限");
    const query = matrix ? parseMatchesQuery(url.searchParams) : null;
    if (matrix ? !query : url.searchParams.size > 0) throw new HttpError(400, "参数无效");
    if (query) ctx.customer = query.customer;
    // Use only the latest authorised role and policy. A source failure can
    // never automatically substitute test data for an employee response.
    const { role, meta } = await data.snapshot(session.principal);
    const { staffTestSpace } = await import("./testspace.mjs");
    await json(res, 200, await staffTestSpace(role, meta.features, query));
  };

  async function logout(req, res, ctx) {
    if (!sameOrigin(req)) throw new HttpError(403, "请求来源无效");
    if (!isJson(req)) throw new HttpError(415, "请求格式无效");
    await readBody(req, SMALL_BODY_LIMIT);
    const id = cookies.session.read(req);
    const session = sessions.get(id);
    if (session) ctx.staffCode = session.principal.staffCode;
    if (id) sessions.revoke(id);
    json(res, 200, {}, { "Set-Cookie": cookies.session.clear() });
  }

  async function events(req, res, ctx) {
    if (!config.events) throw new HttpError(404, "未找到");
    const rawBody = await readBody(req, EVENT_BODY_LIMIT);
    let parsed;
    try {
      parsed = parseCallback({ rawBody, headers: req.headers, ...config.events, now: now() });
    } catch (err) {
      if (err instanceof EventError) throw new HttpError(err.status, "无效事件");
      throw err;
    }
    if (parsed.kind === "challenge") return json(res, 200, { challenge: parsed.challenge });
    ctx.note = parsed.type;
    if (parsed.tenantKey && !config.tenantKeys.includes(parsed.tenantKey)) {
      ctx.note += " ignored:tenant";
      return json(res, 200, {});
    }
    if (dedupe.check(parsed.id)) {
      ctx.note += " duplicate";
      return json(res, 200, {});
    }
    // Ack first: Feishu wants 200 within 3 s and approval events are pushed in
    // order, so a slow handler would block every later event.
    json(res, 200, {});
    const action = normalizeEvent(parsed);
    setImmediate(async () => {
      try {
        if (action?.revokeOpenId) sessions.revokeUser(action.revokeOpenId);
        if (action?.invalidate) await data.invalidate(action.invalidate);
        await flows.onEvent(parsed);
      } catch (err) {
        logError(ctx, err);
      }
    });
  }

  const wantsHtml = (req) => String(req.headers.accept ?? "").includes("text/html");

  async function openFlow(req, res, ctx, url) {
    const session = await authenticate(req, ctx);
    if (!session) return redirect(res, "/crm/auth/login");
    const p = url.searchParams;
    for (const k of p.keys()) if (!["name", "customer", "task"].includes(k) || p.getAll(k).length > 1) throw new HttpError(400, "参数无效");
    const name = p.get("name") ?? "";
    const customer = p.get("customer") ?? "";
    const task = p.has("task") ? p.get("task") : undefined;
    if (!name || name.length > 32 || !customer || customer.length > 64 || CONTROL.test(customer))
      throw new HttpError(400, "参数无效");
    ctx.customer = customer;
    ctx.note = name;
    try {
      const { url: target } = await flows.open(session, { name, customer, task });
      redirect(res, target);
    } catch (err) {
      if (!(err instanceof FlowError) || err.status >= 500) throw err;
      if (wantsHtml(req)) return sendPage(res, err.status, err.status === 404 ? "无法打开" : "请求无效", err.message);
      json(res, err.status, { error: err.message });
    }
  }

  async function listFlows(req, res, ctx) {
    const session = await authenticate(req, ctx);
    if (!session) return expired(req, res);
    json(res, 200, { flows: flows.list(session) });
  }

  // Routing ----------------------------------------------------------------

  const toHome = async (req, res) => redirect(res, "/crm/");
  /** @type {Map<string, {limit:boolean} & Record<string, Function>>} */
  const routes = new Map([
    ["/healthz", { limit: false, GET: health }],
    ["/", { limit: true, GET: toHome }],
    ["/crm", { limit: true, GET: toHome }],
    ["/crm/", { limit: true, GET: index }],
    ["/crm/state", { limit: true, GET: state }],
    ["/crm/state/matches", { limit: true, GET: matches }],
    ["/crm/staff-test", { limit: true, GET: testSpace(false) }],
    ["/crm/staff-test/matches", { limit: true, GET: testSpace(true) }],
    ["/crm/logout", { limit: true, POST: logout }],
    ["/crm/flow", { limit: true, GET: openFlow }],
    ["/crm/flows", { limit: true, GET: listFlows }],
    ["/crm/auth/login", { limit: true, GET: auth.login }],
    ["/crm/auth/callback", { limit: true, GET: auth.callback }],
    ["/crm/feishu/events", { limit: false, POST: events }],
  ]);
  for (const name of files.keys()) if (name !== "index.html") routes.set("/crm/" + name, { limit: true, GET: asset(name) });

  function logError(ctx, err) {
    log({
      time: new Date(now()).toISOString(),
      level: "error",
      id: ctx.id,
      route: ctx.route,
      error: String(err?.name ?? "Error"),
      ...(err?.code !== undefined ? { code: err.code } : {}),
      ...(err?.status !== undefined ? { status: err.status } : {}),
    });
  }

  function fail(res, err, ctx) {
    let status = 500;
    let message = "服务暂时不可用";
    if (err instanceof HttpError) {
      status = err.status;
      message = err.message;
      if (err.close) res.setHeader("Connection", "close");
    } else if (err?.name === "FeishuError") {
      status = 502;
      message = "飞书服务暂时不可用";
    } else if ([400, 403, 404, 409, 503].includes(err?.status)) {
      // Data-layer errors carry a safe message by contract.
      status = err.status;
      message = typeof err.message === "string" && err.message.length <= 100 ? err.message : "请求未能完成";
    }
    if (status >= 500 || !(err instanceof HttpError)) logError(ctx, err);
    if (res.headersSent) return res.destroy();
    json(res, status, { error: message });
  }

  async function handler(req, res) {
    const start = now();
    const ctx = { id: randomUUID(), route: "-", staffCode: undefined, customer: undefined, note: undefined };
    for (const [k, v] of Object.entries(baseHeaders)) res.setHeader(k, v);
    res.setHeader("X-Request-Id", ctx.id);
    res.on("finish", () => {
      const entry = {
        time: new Date(now()).toISOString(),
        level: "info",
        id: ctx.id,
        method: req.method,
        route: ctx.route,
        status: res.statusCode,
        latencyMs: now() - start,
      };
      if (ctx.staffCode) entry.staffCode = ctx.staffCode;
      if (ctx.customer) entry.customer = ctx.customer;
      if (ctx.note) entry.note = ctx.note;
      log(entry);
    });

    try {
      if (typeof req.url !== "string" || !req.url.startsWith("/")) throw new HttpError(400, "请求无效");
      if (req.url.length > MAX_URL) throw new HttpError(414, "请求地址过长");
      const url = new URL(req.url, "http://localhost");
      const route = routes.get(url.pathname);
      if (!route) throw new HttpError(404, "未找到");
      ctx.route = url.pathname;
      const fn = route[req.method === "HEAD" ? "GET" : req.method];
      if (!fn) {
        const allow = Object.keys(route).filter((m) => m !== "limit");
        if (allow.includes("GET")) allow.push("HEAD");
        res.setHeader("Allow", allow.join(", "));
        throw new HttpError(405, "不支持的请求方法");
      }
      if (route.limit) {
        const sid = cookies.session.read(req);
        if (!limiter.take(sid ? "s:" + sid : "ip:" + clientIp(req))) {
          res.setHeader("Retry-After", "10");
          throw new HttpError(429, "请求过于频繁，请稍后再试");
        }
      }
      await fn(req, res, ctx, url);
    } catch (err) {
      fail(res, err, ctx);
    }
  }

  handler.sweep = () => {
    auth.sweep();
    sessions.sweep();
    limiter.sweep();
  };
  return handler;
}
