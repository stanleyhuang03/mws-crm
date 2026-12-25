// End-to-end check in a real browser (Playwright + Chromium, expected to be
// installed globally; NOT a project dependency). Kept out of tests/*.test.mjs
// so `npm test` never needs a browser.
//
//   npm run e2e            # SHOTS=/some/dir to change where screenshots go
//   BROWSER_PATH=/usr/bin/google-chrome npm run e2e   # use an installed Chrome
//
// Starts a fake Feishu (OAuth authorize/token with PKCE, user_info, tenant
// token) and the real staff server (server/main.mjs) with the synthetic
// dataset, then logs in as a rep, a regional manager, a project lead and the
// R&D director. Also checks the static demo (scripts/serve.mjs). Prints one
// line per check and exits non-zero if any check fails.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { generate, syntheticOptions, SYNTHETIC_TENANT } from "../server/data/sources/synthetic.mjs";

// ESM import() ignores NODE_PATH; a global install is found through require().
let chromium;
try {
  ({ chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright")));
} catch {
  console.log("SKIP e2e: playwright is not installed (it is not a project dependency)");
  process.exit(0);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.SHOTS || join(ROOT, "test-results", "e2e");
mkdirSync(SHOTS, { recursive: true });
const APP_ID = "cli_e2e";
const APP_SECRET = "e2e-secret";

// ------------------------------------------------------------------ results
let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  return ok;
}

// ------------------------------------------------------------------ fake Feishu
// Authorize redirects straight back for `fake.next`; with fake.next = null it
// shows a login page instead (what a logged-out user would see).
const fake = { next: null, codes: new Map(), tokens: new Map(), redirectUri: null };
const b64url = (s) => createHash("sha256").update(s).digest("base64url");
const sendJson = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};
const readForm = (req) =>
  new Promise((resolve) => {
    let s = "";
    req.on("data", (c) => (s += c)).on("end", () => resolve(new URLSearchParams(s)));
  });
const feishu = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "GET" && url.pathname === "/open-apis/authen/v1/authorize") {
    const q = url.searchParams;
    if (q.get("client_id") !== APP_ID || q.get("redirect_uri") !== fake.redirectUri || q.get("response_type") !== "code")
      return sendJson(res, 400, { code: 20001, msg: "bad authorize request" });
    if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(q.get("code_challenge") ?? ""))
      return sendJson(res, 400, { code: 20002, msg: "PKCE S256 required" });
    if (!fake.next) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end('<!doctype html><meta charset="utf-8"><title>飞书登录</title><h1>飞书登录</h1>');
    }
    const code = randomBytes(16).toString("hex");
    fake.codes.set(code, { openId: fake.next, challenge: q.get("code_challenge"), redirectUri: q.get("redirect_uri") });
    const back = new URL(q.get("redirect_uri"));
    back.search = new URLSearchParams({ code, state: q.get("state") }).toString();
    res.writeHead(302, { Location: back.href });
    return res.end();
  }
  if (req.method === "POST" && url.pathname === "/oauth/v3/token") {
    const f = await readForm(req);
    const grant = fake.codes.get(f.get("code"));
    fake.codes.delete(f.get("code")); // single use
    if (
      !grant ||
      f.get("grant_type") !== "authorization_code" ||
      f.get("client_id") !== APP_ID ||
      f.get("client_secret") !== APP_SECRET ||
      f.get("redirect_uri") !== grant.redirectUri ||
      b64url(f.get("code_verifier") ?? "") !== grant.challenge
    )
      return sendJson(res, 400, { code: 20003, error: "invalid_grant" });
    const token = "u-" + randomBytes(16).toString("hex");
    fake.tokens.set(token, grant.openId);
    return sendJson(res, 200, { code: 0, access_token: token, expires_in: 7200, token_type: "Bearer" });
  }
  if (req.method === "GET" && url.pathname === "/open-apis/authen/v1/user_info") {
    const openId = fake.tokens.get(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
    if (!openId) return sendJson(res, 401, { code: 99991663, msg: "invalid token" });
    return sendJson(res, 200, { code: 0, data: { open_id: openId, tenant_key: SYNTHETIC_TENANT, name: "测试员工" } });
  }
  if (req.method === "POST" && url.pathname === "/open-apis/auth/v3/tenant_access_token/internal")
    return sendJson(res, 200, { code: 0, tenant_access_token: "t-e2e", expire: 7200 });
  sendJson(res, 404, { code: 404, msg: "not faked: " + url.pathname });
});

// ------------------------------------------------------------------ processes
const listen = (server) =>
  new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));
async function freePort() {
  const s = createServer();
  const port = await listen(s);
  await new Promise((r) => s.close(r));
  return port;
}
const children = [];
function start(script, env, ready) {
  const child = spawn(process.execPath, [join(ROOT, script)], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let out = "";
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(script + " did not start:\n" + out)), 60_000);
    const onData = (c) => {
      out += c;
      if (ready.test(out)) {
        clearTimeout(timer);
        resolve(child);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(Error(`${script} exited with ${code}:\n${out}`));
    });
  });
}
function cleanup() {
  for (const c of children) c.kill("SIGTERM");
  feishu.close();
}
process.on("exit", cleanup);

// ------------------------------------------------------------------ browser helpers
const staff = generate(syntheticOptions({})).tables.staff.filter((s) => s.openId && s.active !== false);
const byCode = (code) => staff.find((s) => s.code === code);
const reps = staff.filter((s) => s.role === 0);
const repA = reps[0];
const repB = reps.find((s) => s.regionCode !== repA.regionCode) ?? reps[1];
const manager = staff.find((s) => s.role === 1);
const lead = staff.find((s) => s.role === 2);
const director = staff.find((s) => s.role === 3);

/** Watches a page for console errors, page errors, failed requests and CSP violations. */
function watch(page) {
  const w = { errors: [], failures: [], state: [], matches: [] };
  // Full Chrome asks for /favicon.ico on its own (the headless shell does not); the app has none.
  page.on("console", (m) => {
    if (m.type() === "error" && !/^https?:\/\/[^/]+\/favicon\.ico$/.test(m.location().url)) w.errors.push("console: " + m.text() + " " + m.location().url);
  });
  page.on("pageerror", (e) => w.errors.push("pageerror: " + e.message));
  page.on("requestfailed", (r) => w.failures.push(r.url() + " " + r.failure()?.errorText));
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400) w.failures.push(r.status() + " " + u.pathname);
    if (u.pathname === "/crm/state") w.state.push(r);
    if (u.pathname === "/crm/state/matches") w.matches.push(u);
  });
  return w;
}
const recordCsp = () => {
  window.__csp = [];
  document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + e.blockedURI));
};
async function pageText(page) {
  return page.evaluate(() => document.body.innerText);
}
async function commonChecks(label, page, w) {
  const text = await pageText(page);
  check(`${label}: real content rendered`, text.length > 200 && !/加载中…|未能加载工作台/.test(text), text.length + " chars");
  const bad = text.match(/.{0,20}(?:\b(?:undefined|NaN)\b|\d\.\d{5,}).{0,20}/);
  check(`${label}: no undefined/NaN/float-noise text`, !bad, bad?.[0]);
  const csp = await page.evaluate(() => window.__csp ?? []);
  check(`${label}: no CSP violations`, !csp.length, csp.join("; "));
  check(`${label}: no console/page errors`, !w.errors.length, w.errors.slice(0, 3).join(" | "));
  check(`${label}: no failed requests`, !w.failures.length, w.failures.slice(0, 3).join(" | "));
  const states = w.state;
  const cc = states[0] ? (await states[0].allHeaders())["cache-control"] : "";
  check(`${label}: /crm/state once with no-store`, states.length === 1 && cc === "no-store", `${states.length}× ${cc}`);
}

/** Logs in through the fake Feishu and returns {context, page, w} on the workbench. */
async function loginAs(browser, person, viewport = { width: 1366, height: 900 }) {
  fake.next = person.openId;
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: "zh-CN" });
  await context.addInitScript(recordCsp);
  const page = await context.newPage();
  const w = watch(page);
  const hops = [];
  page.on("request", (r) => r.isNavigationRequest() && r.frame() === page.mainFrame() && hops.push(new URL(r.url()).pathname));
  await page.goto(base + "/crm/");
  await page.waitForSelector("main.content", { timeout: 30_000 });
  await page.waitForLoadState("networkidle");
  return { context, page, w, hops };
}

// How each role reaches a customer's detail page, as a person would click.
const CUSTOMER_PATH = {
  0: ["main button.findClient", "main table button.link"], // 查找客户 → customer
  1: ["nav button:text-is('经销商')", "main button.tile", "main button.item"],
  2: ["nav button:text-is('经销商')", "main button.tile", "main button.item"],
  3: ["main button.item"], // R&D: a sample project; no matrix by design (catalogButton skips rd rows)
};
async function clickPath(page, steps) {
  for (const step of steps) {
    const el = page.locator(step).first();
    if ((await el.count()) === 0) return step;
    await el.click();
  }
  return null;
}

/** Opens a customer (and, except for R&D, its matrix). Returns the customer id the matrix asked for. */
async function openCustomerAndMatrix(label, role, page, w, shot) {
  // A rep searches for a customer whose matrix has rows (about 1 in 3 do in
  // the synthetic data), so the matrix check and screenshot show real cells.
  let wanted = null;
  let missing = await clickPath(page, CUSTOMER_PATH[role].slice(0, role === 0 ? 1 : undefined));
  if (role === 0 && !missing) {
    const listed = new Set(await page.locator("main table button.link").allInnerTexts());
    const snap = await (await page.request.get(base + "/crm/state")).json();
    for (const r of (snap.sales ?? []).filter((r) => listed.has(r.client))) {
      const m = await (await page.request.get(base + "/crm/state/matches?customer=" + encodeURIComponent(r.id))).json();
      if (m.total > 0) {
        wanted = r.client;
        break;
      }
    }
    if (wanted) await page.locator("input[name=lookup]").fill(wanted);
    missing = await clickPath(page, [wanted ? `main table button.link:text-is('${wanted}')` : "main table button.link"]);
  }
  const detail = page.locator("main button", { hasText: /^(返回列表|返回看板|返回客户列表)$/ });
  if (!check(`${label}: a customer can be opened`, !missing && (await detail.count()) > 0, missing ? "missing " + missing : "")) return null;
  if (role === 3) {
    await flowLink(label + " (detail)", page);
    return null;
  }
  const matrix = page.locator("button.matrixOpen").first();
  try {
    await matrix.waitFor({ timeout: 5_000 });
  } catch {}
  if (!check(`${label}: customer detail shows 成品 × 我方产品`, (await matrix.count()) > 0)) return null;
  // Listen before clicking: a fast response would otherwise be missed and cost the full timeout.
  const response = page.waitForResponse((r) => r.url().includes("/crm/state/matches"), { timeout: 10_000 }).catch(() => {});
  await matrix.click();
  await response;
  await page.waitForFunction(() => !/正在(打开|读取)/.test(document.querySelector("#productMatches")?.textContent ?? ""), null, { timeout: 10_000 }).catch(() => {});
  await page.waitForLoadState("networkidle");
  const text = await page.locator("#productMatches").innerText().catch(() => "");
  const empty = /没有符合条件的应用/.test(text);
  check(
    `${label}: matrix rendered${wanted ? " with rows" : ""}`,
    text.length > 20 && w.matches.length > 0 && !(wanted && empty),
    (wanted ? wanted + ": " : "") + text.slice(0, 40).replace(/\s+/g, " "),
  );
  if (shot) await page.screenshot({ path: join(SHOTS, shot), fullPage: false });
  return w.matches[0]?.searchParams.get("customer") ?? null;
}

async function flowLink(label, page) {
  const link = page.locator(".flowLink").first();
  if ((await link.count()) === 0) return check(`${label}: flow link present`, false, "no .flowLink on page");
  const tag = await link.evaluate((n) => n.tagName);
  if (tag === "A") {
    const href = await link.getAttribute("href");
    return check(`${label}: flow link opens /crm/flow`, /^\/crm\/flow\?/.test(href) || /^https:/.test(href), href);
  }
  await link.click();
  const dialog = page.locator("dialog[open]");
  const ok = check(`${label}: flow link shows 未接入 dialog`, (await dialog.count()) === 1 && /未接入/.test(await dialog.innerText()));
  if (ok) await dialog.locator("button").click();
  return ok;
}

async function logout(label, context, page) {
  fake.next = null; // the next authorize shows the Feishu login page
  await page.locator("button", { hasText: /^退出$/ }).click();
  await page.waitForURL((u) => u.pathname === "/open-apis/authen/v1/authorize", { timeout: 10_000 }).catch(() => {});
  const title = await page.title();
  const after = await context.request.get(base + "/crm/state", { maxRedirects: 0 });
  check(`${label}: logout returns to login`, title === "飞书登录" && after.status() === 401, `${title} / state ${after.status()}`);
}

// ------------------------------------------------------------------ run
const base = "http://127.0.0.1:" + (await freePort());
const feishuBase = "http://127.0.0.1:" + (await listen(feishu));
fake.redirectUri = base + "/crm/auth/callback";

let browser;
try {
  await start(
    "server/main.mjs",
    {
      CRM_BASE_URL: base,
      PORT: new URL(base).port,
      HOST: "127.0.0.1",
      FEISHU_APP_ID: APP_ID,
      FEISHU_APP_SECRET: APP_SECRET,
      FEISHU_TENANT_KEYS: SYNTHETIC_TENANT,
      SESSION_SECRET: randomBytes(32).toString("base64"),
      FEISHU_API_BASE: feishuBase,
      FEISHU_ACCOUNTS_BASE: feishuBase,
      CRM_DATA_SOURCE: "synthetic",
      CRM_ALLOW_FIXTURE: "1",
    },
    /"msg":"listening"/,
  );
  browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH || undefined });

  // Rep A: login flow, home, customer, matrix, flow, phone width, logout.
  {
    const label = "rep " + repA.code;
    const { context, page, w, hops } = await loginAs(browser, repA);
    const path = hops.join(" → ");
    check(
      `${label}: unauthenticated visit goes through Feishu login`,
      /\/crm\/ → \/crm\/auth\/login → \/open-apis\/authen\/v1\/authorize → \/crm\/auth\/callback → \/crm\//.test(path) &&
        new URL(page.url()).pathname === "/crm/",
      path,
    );
    const encoding = w.state[0] ? (await w.state[0].allHeaders())["content-encoding"] : undefined;
    check(`${label}: /crm/state is compressed`, encoding === "br" || encoding === "gzip", String(encoding));
    check(`${label}: 今天先联系 signal cards`, (await page.locator(".contactCard").count()) > 0 && /今天先联系/.test(await pageText(page)));
    await commonChecks(label, page, w);
    await page.screenshot({ path: join(SHOTS, "rep-home-desktop.png") });

    await flowLink(label, page);
    const customer = await openCustomerAndMatrix(label, 0, page, w, "rep-customer.png");
    check(`${label}: no errors after customer + matrix`, !w.errors.length && !w.failures.length, [...w.errors, ...w.failures].slice(0, 3).join(" | "));

    // Phone width on the same session.
    const phone = await context.newPage();
    const pw = watch(phone);
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.goto(base + "/crm/");
    await phone.waitForSelector(".contactCard", { timeout: 30_000 });
    await phone.waitForLoadState("networkidle");
    const overflow = await phone.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const wide = [...document.querySelectorAll("main *")]
        .filter((n) => n.getBoundingClientRect().right > width + 1 && !n.closest(".dataScroll, .tableScroll"))
        .map((n) => n.tagName.toLowerCase() + (n.className ? "." + String(n.className).split(" ")[0] : ""));
      return { scroll: document.documentElement.scrollWidth, width, wide: [...new Set(wide)].slice(0, 5) };
    });
    check(`${label}: phone 390px has no horizontal overflow`, overflow.scroll <= overflow.width && !overflow.wide.length, JSON.stringify(overflow));
    check(`${label}: phone no errors`, !pw.errors.length && !pw.failures.length, [...pw.errors, ...pw.failures].slice(0, 3).join(" | "));
    await phone.screenshot({ path: join(SHOTS, "rep-home-phone.png") });
    await phone.close();

    // Rep B must not read rep A's customer by editing the id.
    if (check(`${label}: captured a customer id from the matrix request`, !!customer)) {
      fake.next = repB.openId;
      const other = await browser.newContext();
      const p2 = await other.newPage();
      await p2.goto(base + "/crm/");
      await p2.waitForSelector("main.content", { timeout: 30_000 });
      const own = await p2.request.get(base + "/crm/state");
      const visible = (await own.json()).sales?.some?.((r) => r.id === customer);
      const res = await p2.request.get(base + "/crm/state/matches?customer=" + encodeURIComponent(customer));
      check(`rep ${repB.code}: cannot read rep ${repA.code}'s customer ${customer}`, !visible && res.status() === 404, `status ${res.status()}`);
      await other.close();
    }
    await logout(label, context, page);
    await context.close();
  }

  // Managers and R&D.
  for (const [person, shot, cliff] of [
    [manager, "manager-home.png", true],
    [lead, "lead-home.png", true],
    [director, "rd-home.png", false],
  ]) {
    const label = ["rep", "manager", "lead", "R&D"][person.role] + " " + person.code;
    const { context, page, w } = await loginAs(browser, person);
    if (cliff) check(`${label}: 大客户断崖预警 shown`, /大客户断崖预警/.test(await pageText(page)));
    else check(`${label}: R&D portfolio shown`, /研发项目组合/.test(await pageText(page)));
    await commonChecks(label, page, w);
    await page.screenshot({ path: join(SHOTS, shot) });
    // Managers' flow links live on case pages, not the overview.
    if (person.role !== 3) {
      await page.locator("main button.caseLine").first().click();
      await flowLink(label, page);
      await page.locator("main button", { hasText: /^返回看板$/ }).click();
    }
    await openCustomerAndMatrix(label, person.role, page, w);
    check(`${label}: no errors after customer + matrix`, !w.errors.length && !w.failures.length, [...w.errors, ...w.failures].slice(0, 3).join(" | "));
    await logout(label, context, page);
    await context.close();
  }

  // Static demo.
  {
    const port = await freePort();
    await start("scripts/serve.mjs", { PORT: String(port) }, /http:\/\/127\.0\.0\.1/);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "zh-CN" });
    await context.addInitScript(recordCsp);
    const page = await context.newPage();
    const w = watch(page);
    await page.goto(`http://127.0.0.1:${port}/crm/`);
    await page.waitForSelector("main.content", { timeout: 30_000 });
    await page.waitForLoadState("networkidle");
    check("demo: rep home shows 今天先联系 signal cards", (await page.locator(".contactCard").count()) > 0);
    const text = await pageText(page);
    const bad = text.match(/.{0,20}(?:\b(?:undefined|NaN)\b|\d\.\d{5,}).{0,20}/);
    check("demo: no undefined/NaN/float-noise text", !bad, bad?.[0]);
    const csp = await page.evaluate(() => window.__csp ?? []);
    check("demo: no errors or CSP violations", !w.errors.length && !w.failures.length && !csp.length, [...w.errors, ...w.failures, ...csp].slice(0, 3).join(" | "));
    await page.screenshot({ path: join(SHOTS, "demo-rep-home.png") });
    await context.close();
  }
} catch (err) {
  check("e2e run completed", false, err?.stack ?? String(err));
} finally {
  await browser?.close();
  cleanup();
}
console.log(failed ? `e2e: ${failed} check(s) failed` : "e2e: all checks passed");
process.exit(failed ? 1 : 0);
