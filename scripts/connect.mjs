#!/usr/bin/env node
// Connects this machine to the company's real Feishu base (and Kingdee) and
// says which fields are missing. For the person setting up the pilot.
//
//   npm run connect              ask for settings once, then check the fields
//   npm run connect -- --serve   check, then run the staff service on this machine
//   npm run connect -- --public  the same, reachable from outside through a
//                                temporary Cloudflare address (needs cloudflared)
//
// Settings, mappings and the report live in ~/mws-crm-config (CRM_CONFIG_DIR),
// outside the repository, readable by this user only. The report holds table
// names, column names, option names and counts: no cell values, no people, no
// customers, no amounts, no ids and no credentials.
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";
import { createFeishuClient } from "../server/feishu/client.mjs";
import { createBitableSource, DENIED_COLUMN, ORDER_TABLES, readMapping, validateMapping } from "../server/data/sources/bitable.mjs";
import { TABLES } from "../server/data/schema.mjs";
import { CRM_FORMS } from "../server/kingdee/client.mjs";
import { clientFromEnv, withKingdee, withSession } from "../server/kingdee/source.mjs";
import { check } from "./bitable-check.mjs";
import { isMain } from "./is-main.mjs";

const ROOT = new URL("../", import.meta.url);
const json = async (path) => JSON.parse(await readFile(new URL(path, ROOT), "utf8"));

// Table names in the pilot base (docs/data-contract.md「试点底座」), and what is lost without each.
export const BASE_TABLES = {
  staff: { name: "员工管理", required: true, use: "登录和岗位" },
  "staff.join": { name: "销售人员管理", required: true, use: "所属区域、在职状态、目标" },
  customers: { name: "客户基础资料表", required: true, use: "客户和归属" },
  products: { name: "产品管理", required: true, use: "产品名称" },
  orders: { name: "销售订单1", required: true, use: "订单额、同比、补货提醒" },
  orderLines: { name: "订单明细表1", required: true, use: "订单额、同比、补货提醒" },
  engagements: { name: "商机记录", required: false, use: "商机推进和停滞提醒" },
  samples: { name: "样品管理", required: false, use: "寄样跟进" },
  customerTasks: { name: "拜访跟进记录", required: false, use: "拜访后的下一步待办" },
};
const FIELD_LABELS = {
  code: "编码", name: "名称", openId: "飞书账号", role: "岗位", engineer: "是否工程师", regionCode: "区域", active: "在职状态",
  monthlyTarget: "目标", channel: "客户渠道", ownerCode: "负责人", id: "订单号", date: "日期", customerCode: "客户",
  status: "状态", orderId: "订单号", productCode: "产品", amount: "金额", stage: "阶段", done: "是否结束", stageSince: "阶段变更日期",
  due: "下一步日期", assignee: "负责人", won: "是否转订单", reason: "客户反馈", next: "下一步",
};
const label = (f) => FIELD_LABELS[f] ?? f;
const tidy = (s) => String(s).replace(/[\s（）()_\-·.]/g, "").toLowerCase();
const columnsIn = (m) => (typeof m === "string" ? [m] : [m.column, ...(m.quarterColumns ?? []), m.yearColumn].filter(Boolean));
const slotOf = (template, slot) => (slot === "staff.join" ? template.tables.staff.join : template.tables[slot]);
const fieldsOf = (part) => Object.entries(part.fields).filter(([k]) => !k.startsWith("_"));
const neededColumns = (part) => [
  ...new Set([...(part.on ? [part.on.column] : []), ...(part.latestBy ? [part.latestBy] : []), ...fieldsOf(part).flatMap(([, m]) => columnsIn(m))]),
];
function mustHave(slot, field) {
  if (slot === "staff.join") return field === "regionCode" || field === "active";
  // Without owners every customer is pending and the service refuses the load.
  if (slot === "customers" && field === "ownerCode") return true;
  const spec = (TABLES[slot] ?? ORDER_TABLES[slot]).fields[field];
  return Boolean(spec?.required && spec.default === undefined);
}

/** Tables of a base with their columns: [{id, name, columns: [{name, options}]}]. */
export async function readSchema(feishu, appToken) {
  const all = async (path) => {
    const items = [];
    for (let page, n = 0; n < 100; n++) {
      const data = await feishu.request(path, { query: { page_size: 100, page_token: page } });
      items.push(...(data.items ?? []));
      if (!data.has_more || !data.page_token || data.page_token === page) return items;
      page = data.page_token;
    }
    return items;
  };
  const root = `/open-apis/bitable/v1/apps/${appToken}/tables`;
  const out = [];
  for (const t of await all(root))
    out.push({
      id: t.table_id,
      name: t.name,
      columns: (await all(`${root}/${t.table_id}/fields`)).map((f) => ({
        name: f.field_name,
        options: (f.property?.options ?? []).map((o) => o.name).filter((o) => typeof o === "string"),
      })),
    });
  return out;
}

/** The base's table for a slot: same name, else the best match on columns. */
export function findTable(schema, part, name, taken = new Set()) {
  const free = schema.filter((t) => !taken.has(t.id));
  const same = free.find((t) => tidy(t.name) === tidy(name));
  if (same) return { table: same, guessed: false };
  const need = neededColumns(part);
  const scored = free
    .map((t) => ({ table: t, hit: need.filter((c) => t.columns.some((x) => x.name === c)).length }))
    .sort((a, b) => b.hit - a.hit);
  // Two tables that fit equally well are not a match: say it is missing.
  if (scored[0] && scored[0].hit >= 2 && scored[0].hit / need.length >= 0.6 && scored[0].hit > (scored[1]?.hit ?? 0))
    return { table: scored[0].table, guessed: true };
  return null;
}

/** Compares a base with the mapping template: the mapping it supports, and what it lacks. */
export function plan(schema, template, appToken) {
  const mapping = structuredClone(template);
  mapping.appToken = appToken;
  const missing = []; // {slot, table, field?, column?, blocks, similar}
  const options = []; // {table, column, values}
  const guessed = [];
  const taken = new Set();
  // Names first, so that a guess never takes a table that another slot names.
  const found = new Map();
  for (const exact of [true, false])
    for (const [slot, info] of Object.entries(BASE_TABLES)) {
      if (found.has(slot)) continue;
      const hit = findTable(schema, slotOf(template, slot), info.name, taken);
      if (!hit || (exact && hit.guessed)) continue;
      found.set(slot, hit);
      taken.add(hit.table.id);
      if (hit.guessed) guessed.push({ expected: info.name, actual: hit.table.name });
    }

  for (const [slot, info] of Object.entries(BASE_TABLES)) {
    const part = slotOf(mapping, slot);
    const hit = found.get(slot);
    if (!hit) {
      missing.push({ slot, table: info.name, blocks: info.required, use: info.use });
      if (slot !== "staff.join") delete mapping.tables[slot];
      else delete mapping.tables.staff?.join;
      continue;
    }
    const { table } = hit;
    part.tableId = table.id;
    const has = new Map(table.columns.map((c) => [c.name, c]));
    let unusable = false;
    const lack = (field, column, must) => {
      const similar = table.columns
        .map((c) => c.name)
        .filter((n) => !DENIED_COLUMN.test(n) && (tidy(n).includes(tidy(column)) || tidy(column).includes(tidy(n))))
        .slice(0, 3);
      missing.push({ slot, table: table.name, field, column, blocks: must && info.required, use: info.use, similar });
      if (must) unusable = true;
    };
    if (part.on && !has.has(part.on.column)) lack("openId", part.on.column, true);
    if (part.latestBy && !has.has(part.latestBy)) lack("latestBy", part.latestBy, true);
    for (const [field, m] of fieldsOf(part)) {
      const gone = columnsIn(m).filter((c) => !has.has(c));
      if (gone.length) {
        for (const c of gone) lack(field, c, mustHave(slot, field));
        delete part.fields[field];
        continue;
      }
      if (!m.map || Object.hasOwn(m, "else")) continue;
      const known = new Set([...Object.keys(m.map), ...(m.skip ?? [])]);
      const values = has.get(m.column).options.filter((o) => !known.has(o.trim()));
      if (values.length) options.push({ table: table.name, column: m.column, values });
    }
    if (unusable && !info.required) delete mapping.tables[slot];
  }
  // The report names a column once, even when two fields read it.
  const seen = new Set();
  const unique = missing.filter((m) => {
    const key = m.slot + "\n" + (m.column ?? "");
    return seen.has(key) ? false : seen.add(key);
  });
  return { mapping, missing: unique, options, guessed, blocked: unique.some((m) => m.blocks) };
}

/** Wraps a Feishu client: remembers which columns came back filled, never what they held. */
export function countingClient(feishu) {
  const seen = new Map();
  return {
    seen,
    async *bitableRecords(appToken, tableId, opts = {}) {
      const s = seen.get(tableId) ?? { requested: new Set(), present: new Set(), rows: 0, filled: new Map() };
      seen.set(tableId, s);
      for (const c of opts.fieldNames ?? []) s.requested.add(c);
      for await (const record of feishu.bitableRecords(appToken, tableId, opts)) {
        s.rows++;
        for (const [k, v] of Object.entries(record.fields ?? {})) {
          if (v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
          s.present.add(k);
          s.filled.set(k, (s.filled.get(k) ?? 0) + 1);
        }
        yield record;
      }
    },
  };
}

/** The base token in a pasted link; a wiki link has to be resolved by the API. */
export function parseBaseLink(text) {
  const t = String(text).trim();
  const m = /\/(base|wiki)\/([A-Za-z0-9]{10,64})/.exec(t);
  if (m) return { kind: m[1], token: m[2] };
  return /^[A-Za-z0-9]{10,64}$/.test(t) ? { kind: "base", token: t } : null;
}

export function reportLines({ schema, result, seen, checkLines, kingdee }) {
  const lines = ["字段体检（不含任何数据内容，可以直接发给开发）", ""];
  const { missing, options, guessed } = result;
  const line = (m) =>
    m.column
      ? `  ${m.table} 缺「${m.column}」（${m.field === "latestBy" ? "提交时间" : label(m.field)}）${m.similar?.length ? "，相近的列：" + m.similar.join("、") : ""}`
      : `  找不到表「${m.table}」，影响：${m.use}`;
  const must = missing.filter((m) => m.blocks), nice = missing.filter((m) => !m.blocks);
  lines.push(must.length ? "【必须补】没有这些就无法启动：" : "【必须补】无", ...must.map(line), "");
  lines.push(nice.length ? "【建议补】没有也能启动，对应内容不显示：" : "【建议补】无", ...nice.map(line), "");
  if (options.length)
    lines.push("【选项对不上】这些选项的行会被排除，需要告诉开发对应什么：", ...options.map((o) => `  ${o.table}「${o.column}」：${o.values.join("、")}`), "");
  if (guessed.length) lines.push("【按列名猜的表】请确认：", ...guessed.map((g) => `  ${g.expected} → ${g.actual}`), "");
  if (seen?.size) {
    lines.push("【填写率】");
    const names = new Map(schema.map((t) => [t.id, t.name]));
    for (const [id, s] of seen) {
      lines.push(`  ${names.get(id) ?? "数据表"}（${s.rows} 行）`);
      for (const c of s.requested) lines.push(`    ${c} ${s.rows ? Math.round((100 * (s.filled.get(c) ?? 0)) / s.rows) : 0}%`);
    }
    lines.push("");
  }
  if (checkLines) lines.push("【读取结果】", ...checkLines.map((l) => (l ? "  " + l : l)), "");
  lines.push("【金蝶】", ...kingdee.map((l) => "  " + l), "");
  lines.push("【飞书里现有的表和列】", ...schema.map((t) => `  ${t.name}：${t.columns.map((c) => c.name).join("、")}`));
  return lines;
}

const KINGDEE_KEYS = ["KINGDEE_BASE_URL", "KINGDEE_ACCT_ID", "KINGDEE_USERNAME", "KINGDEE_APP_ID", "KINGDEE_APP_SECRET", "KINGDEE_EXPECTED_DATA_CENTER_NAME"];
const KINGDEE_HINT = {
  AUTH: "登录被拒绝：应用 ID、密钥或用户名不对，或者用户没有给这个应用授权",
  ACCOUNT: "账套内码或账套全名和登录结果对不上",
  CONFIG: "地址须是 https 开头的应用根地址，六项都要填",
};

/** Read-only Kingdee check: signs in, checks the account set, compares field names. */
export async function checkKingdee(env, { client = () => clientFromEnv(env), template } = {}) {
  if (!env.KINGDEE_BASE_URL) return { lines: ["未配置，跳过"], ok: false };
  const lacking = KINGDEE_KEYS.filter((k) => !env[k]);
  if (lacking.length) return { lines: ["未连接，缺少配置：" + lacking.join("、")], ok: false };
  try {
    return await withSession(client(), async (c) => {
      await c.verifyAccount();
      const lines = ["已连上，账套核对一致"];
      let organization;
      try {
        organization = await c.currentOrganization();
      } catch {
        lines.push("读不到当前组织，请给查询用户开通组织查询权限");
      }
      const sources = { BD_Customer: template.customers, BD_MATERIAL: template.products, SAL_OUTSTOCK: template.shipments, SAL_RETURNSTOCK: template.shipments.returns };
      for (const form of CRM_FORMS) {
        const source = sources[form];
        if (!source) continue;
        let fields;
        try {
          fields = await c.describe(form);
        } catch {
          lines.push(`${form}：读不到字段定义，请开通该单据的查询权限`);
          continue;
        }
        const keys = new Set(fields.map((f) => f.key.toLowerCase()));
        // A form's and an entry's own ids are not listed as fields.
        const own = new Set([source.fields.id, source.fields.line]);
        const lost = Object.values(source.fields).filter((f) => f && !own.has(f) && !keys.has(f.split(".")[0].toLowerCase()));
        const amounts = fields.filter((f) => /amount/i.test(f.key) && !DENIED_COLUMN.test(f.key + f.label)).map((f) => `${f.key}${f.label ? "（" + f.label + "）" : ""}`);
        lines.push(`${form}：${fields.length} 个字段，${lost.length ? "缺 " + lost.join("、") : "所需字段齐全"}${form.startsWith("SAL_") ? "；金额候选 " + (amounts.join("、") || "无") : ""}`);
      }
      lines.push("出库金额先不启用：要用一张已知单据核对口径后再接，目前订单额来自飞书里的金蝶同步表");
      const mapping = organization && {
        limit: template.limit,
        maxRows: template.maxRows,
        customers: { ...template.customers, enabled: true, organization },
        products: { ...template.products, enabled: true, organization },
      };
      return { lines, ok: true, mapping };
    });
  } catch (e) {
    return { lines: ["未连上：" + (KINGDEE_HINT[e?.code] ?? "连不到服务器，请确认这台电脑在公司网络或 VPN 里（" + (e?.code ?? e?.name ?? "Error") + "）")], ok: false };
  }
}

// ---- interactive part ----

const say = (s = "") => console.log(s);
class Stop extends Error {}
const stop = (message) => { throw new Stop(message); };

async function ask(question, { secret = false } = {}) {
  if (!process.stdin.isTTY) stop("请在终端里直接运行这条命令，按提示填写");
  process.stdout.write(question);
  // What is typed for a secret goes nowhere: readline echoes into this stream.
  const output = secret ? new Writable({ write: (chunk, encoding, done) => done() }) : process.stdout;
  const rl = createInterface({ input: process.stdin, output, terminal: true, prompt: "" });
  try {
    return (await new Promise((resolve, reject) => {
      rl.once("line", resolve);
      rl.once("SIGINT", () => reject(new Stop("已取消")));
    })).trim();
  } finally {
    rl.close();
    if (secret) process.stdout.write("\n");
  }
}

const FEISHU_HINT = {
  10003: "App ID 或 App Secret 不对", 10014: "App ID 或 App Secret 不对",
  99991672: "应用没有多维表格只读权限：在飞书开发者后台开通 bitable:app:readonly，然后发布版本",
  1254302: "应用看不到这张多维表格：在表格右上角「…」→「更多」→「添加文档应用」里加上它",
  1254003: "多维表格链接不对",
};
const feishuReason = (e) => FEISHU_HINT[e?.code] ?? (e?.status === 403 ? FEISHU_HINT[1254302] : `飞书返回错误 ${e?.code ?? e?.name ?? ""}`);

async function settings(dir) {
  const path = join(dir, "crm.env");
  let env = {};
  try {
    env = parseEnv(await readFile(path, "utf8"));
  } catch (e) {
    if (e?.code !== "ENOENT") throw e;
  }
  const save = async () => {
    const text = Object.entries(env).map(([k, v]) => `${k}=${/[\s#'"\\]/.test(v) ? "'" + v + "'" : v}`).join("\n") + "\n";
    await writeFile(path, text, { mode: 0o600 });
    await chmod(path, 0o600);
  };
  const need = async (key, question, opts) => {
    if (env[key]) return;
    const v = await ask(question, opts);
    if (/['\n\r]/.test(v)) stop("内容里有不支持的字符，请重新运行");
    if (v) { env[key] = v; await save(); }
    else if (!opts?.optional) stop("这一项必须填，重新运行即可继续");
  };
  await need("FEISHU_BASE_LINK", "飞书多维表格的链接：");
  await need("FEISHU_APP_ID", "飞书应用 App ID：");
  await need("FEISHU_APP_SECRET", "飞书应用 App Secret（输入时不显示）：", { secret: true });
  if (env.KINGDEE_BASE_URL === undefined) {
    const url = await ask("金蝶地址，https 开头（没有就直接回车跳过）：");
    env.KINGDEE_BASE_URL = url;
    await save();
  }
  if (env.KINGDEE_BASE_URL) {
    await need("KINGDEE_ACCT_ID", "金蝶账套内码（acctID）：");
    await need("KINGDEE_USERNAME", "金蝶查询用户名：");
    await need("KINGDEE_APP_ID", "金蝶应用 ID：");
    await need("KINGDEE_APP_SECRET", "金蝶应用密钥（输入时不显示）：", { secret: true });
    await need("KINGDEE_EXPECTED_DATA_CENTER_NAME", "金蝶登录页显示的账套全名：");
  }
  env.SESSION_SECRET ||= randomBytes(48).toString("base64url");
  await save();
  return { env, save, need };
}

async function tunnel(port) {
  const child = spawn("cloudflared", ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Stop("30 秒内没有拿到外网地址，请检查网络后重试")); }, 30_000);
    let text = "";
    child.on("error", () => { clearTimeout(timer); reject(new Stop("没有安装 cloudflared。先运行：brew install cloudflared")); });
    child.on("exit", () => { clearTimeout(timer); reject(new Stop("外网隧道没有启动成功，请重试")); });
    child.stderr.setEncoding("utf8").on("data", (s) => {
      if (text === null) return; // keep reading so the pipe never fills
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec((text += s));
      if (m) { text = null; clearTimeout(timer); resolve(m[0]); }
    });
  });
  return { url, child };
}

async function main(args) {
  if (args.some((a) => !["--serve", "--public"].includes(a))) stop("用法：npm run connect，或 npm run connect -- --serve，或 npm run connect -- --public");
  const isPublic = args.includes("--public"), serve = isPublic || args.includes("--serve");
  if (Number(process.versions.node.split(".")[0]) < 24) stop(`需要 Node 24，现在是 ${process.versions.node}`);
  const dir = process.env.CRM_CONFIG_DIR || join(homedir(), "mws-crm-config");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const { env, save, need } = await settings(dir);

  say("\n1/3 连接飞书…");
  const feishu = createFeishuClient({
    appId: env.FEISHU_APP_ID, appSecret: env.FEISHU_APP_SECRET, apiBase: env.FEISHU_API_BASE || undefined,
  });
  const link = parseBaseLink(env.FEISHU_BASE_LINK);
  if (!link) stop(`看不懂这个多维表格链接，应形如 https://xxx.feishu.cn/base/…。请改 ${join(dir, "crm.env")} 里的 FEISHU_BASE_LINK`);
  let schema, appToken = link.token;
  try {
    if (link.kind === "wiki") {
      const { node } = await feishu.request("/open-apis/wiki/v2/spaces/get_node", { query: { token: link.token } });
      if (node?.obj_type !== "bitable") stop("这个知识库链接不是多维表格");
      appToken = node.obj_token;
    }
    schema = await readSchema(feishu, appToken);
  } catch (e) {
    if (e instanceof Stop) throw e;
    if (link.kind === "wiki" && appToken === link.token) stop("读不到知识库链接：" + feishuReason(e) + "。也可以换成 /base/ 开头的表格链接");
    stop("读不到多维表格：" + feishuReason(e) + "。改完再运行一次；App ID 或密钥填错时，改 " + join(dir, "crm.env"));
  }
  if (!schema.length) stop("多维表格里没有数据表");
  const result = plan(schema, await json("config/bitable-mapping.example.json"), appToken);

  let seen, checkLines, usable = false;
  if (!result.blocked) {
    say("2/3 读取数据并核对（只读，几十秒）…");
    const mappingPath = join(dir, "bitable-mapping.json");
    try {
      validateMapping(result.mapping);
      await writeFile(mappingPath, JSON.stringify(result.mapping, null, 2), { mode: 0o600 });
      const client = countingClient(feishu);
      const r = await check({ mappingPath, client });
      ({ seen } = client);
      checkLines = r.lines;
      usable = r.ok;
      env.CRM_BITABLE_MAPPING = mappingPath;
    } catch (e) {
      checkLines = e?.problems ?? ["读取失败：" + feishuReason(e)];
    }
  } else say("2/3 缺少必须的表或列，先不读数据");

  say("3/3 连接金蝶…");
  const kingdee = await checkKingdee(env, { template: await json("config/kingdee.example.json") });
  delete env.CRM_KINGDEE_MAPPING;
  if (kingdee.mapping) {
    env.CRM_KINGDEE_MAPPING = join(dir, "kingdee.json");
    await writeFile(env.CRM_KINGDEE_MAPPING, JSON.stringify(kingdee.mapping, null, 2), { mode: 0o600 });
    // The service refuses to start on codes that match nothing, so try it here
    // and leave Kingdee out, with the reason, rather than block the pilot.
    if (usable)
      try {
        const base = createBitableSource({ feishu, mapping: await readMapping(env.CRM_BITABLE_MAPPING) });
        const { stats } = await (await withKingdee(base, env)).load();
        for (const [key, name] of [["customers", "客户"], ["products", "产品"]]) {
          const k = stats.kingdee[key];
          kingdee.lines.push(`${name}编码核对：对上 ${k.matched}，金蝶里没有 ${k.unmatched}`);
        }
      } catch (e) {
        delete env.CRM_KINGDEE_MAPPING;
        kingdee.lines.push("客户、产品编码核对没有通过，这次先不启用：" + (e?.name === "KingdeeError" ? e.message : (e?.code ?? e?.name ?? "Error")));
      }
  }
  await save();

  const report = reportLines({ schema, result, seen, checkLines, kingdee: kingdee.lines }).join("\n") + "\n";
  const reportPath = join(dir, "字段体检.txt");
  await writeFile(reportPath, report, { mode: 0o600 });
  say("\n" + report);
  say("报告已保存：" + reportPath);

  if (!serve) {
    say(usable ? "\n可以启动了：npm run connect -- --public（外网），或 npm run connect -- --serve（仅本机）" : "\n还不能启动。把上面的报告发给开发，补齐后再运行一次。");
    return;
  }
  if (!usable) stop("还不能启动，先处理报告里的【必须补】和「失败」");

  // The tenant key decides whose accounts may sign in; it is never guessed.
  if (!env.FEISHU_TENANT_KEYS) {
    try {
      const { tenant } = await feishu.request("/open-apis/tenant/v2/tenant/query");
      if (tenant?.tenant_key) env.FEISHU_TENANT_KEYS = tenant.tenant_key;
    } catch { /* asked for below */ }
    if (env.FEISHU_TENANT_KEYS) await save();
    else say("\n自动获取企业标识失败。给应用开通「获取企业信息」（tenant:tenant:readonly）并发布后重试，或手动填写：");
    await need("FEISHU_TENANT_KEYS", "本企业的 tenant_key：");
  }
  if (env.CRM_FULL_SCOPE_STAFF_CODES === undefined) {
    env.CRM_FULL_SCOPE_STAFF_CODES = await ask("可以看全公司数据的员工编码（逗号分隔，没有就回车）：");
    await save();
  }

  const port = env.PORT || "8787";
  let outside;
  if (isPublic) outside = await tunnel(port);
  const baseUrl = outside?.url ?? env.CRM_BASE_URL ?? `http://localhost:${port}`;
  say(`\n地址：${baseUrl}/crm/`);
  say(`先在飞书开发者后台「安全设置 → 重定向 URL」加上：${baseUrl}/crm/auth/callback`);
  if (outside) say("这是临时地址，关掉这个窗口就失效，下次会变。打开后要飞书登录，只有员工表里的人能进。");
  say("按 Ctrl+C 停止\n");
  const child = spawn(process.execPath, [fileURLToPath(new URL("server/main.mjs", ROOT))], {
    stdio: "inherit",
    env: {
      ...process.env, ...env, PORT: port, HOST: "127.0.0.1", CRM_BASE_URL: baseUrl,
      CRM_DATA_SOURCE: "bitable", CRM_ALLOW_FIXTURE: "0", CRM_TRUST_PROXY: baseUrl.startsWith("https:") ? "1" : "0",
    },
  });
  const end = () => { child.kill("SIGTERM"); outside?.child.kill(); };
  process.on("SIGINT", end);
  process.on("SIGTERM", end);
  child.on("exit", (code) => { outside?.child.kill(); process.exit(code ?? 0); });
}

if (isMain(import.meta.url))
  main(process.argv.slice(2)).catch((e) => {
    // Only our own messages are printed: another error's text may quote file contents.
    console.error(e instanceof Stop ? "\n" + e.message : "\n出错了：" + (e?.code ?? e?.name ?? "Error"));
    process.exit(1);
  });
