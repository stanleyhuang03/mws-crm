// `npm run connect`: the live field check against a base served by a fake
// Feishu API. All people, customers and figures are invented.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkKingdee, parseBaseLink, plan } from "../scripts/connect.mjs";
import { validateMapping } from "../server/data/sources/bitable.mjs";

const template = JSON.parse(await readFile(new URL("../config/bitable-mapping.example.json", import.meta.url), "utf8"));
const kingdeeTemplate = JSON.parse(await readFile(new URL("../config/kingdee.example.json", import.meta.url), "utf8"));
const SCRIPT = fileURLToPath(new URL("../scripts/connect.mjs", import.meta.url));

const ou = (id) => [{ id, name: "虚构人员" }];
const today = new Date().toISOString().slice(0, 10);
const base = () => ({
  员工管理: { 编码: ["E1", "E2"], 员工名称: ["虚构甲", "虚构乙"], 人员: [ou("ou_1"), ou("ou_2")], "人员.职务": ["业务员", "大区经理"] },
  销售人员管理: {
    "人员 2": [ou("ou_1"), ou("ou_2")], 所属区域: ["华南", "华南"], 在职状态: ["在职", "在职"],
    Q1目标: [3, 0], Q2目标: [3, 0], Q3目标: [3, 0], Q4目标: [3, 0],
  },
  客户基础资料表: { 金蝶客户编码: ["C1", "C2"], 客户名称: ["虚构客户甲", "虚构客户乙"], 客户类别: ["甜味-经销商", "咸味-工业"], 业务员姓名: [ou("ou_1"), ou("ou_1")] },
  产品管理: { 产品编码: ["P1"], 产品名称: ["虚构产品"], 成本价: [1] },
  销售订单1: { 订单内码: ["1"], 订单日期: [today], 金蝶客户编码: ["C1"], 订单状态: ["已审核"] },
  订单明细表1: { 订单内码: ["1"], 产品编码: ["P1"], 销售金额: [98765] },
});
const schemaOf = (b, options = {}) =>
  Object.entries(b).map(([name, columns], i) => ({
    id: "tbl" + i, name, columns: Object.keys(columns).map((c) => ({ name: c, options: options[c] ?? [] })),
  }));

test("connect: 完整的底座得到可用映射，缺的可选表列为建议补", () => {
  const r = plan(schemaOf(base()), template, "bascnTEST");
  assert.equal(r.blocked, false);
  assert.deepEqual(r.missing.map((m) => m.table), ["商机记录", "样品管理", "拜访跟进记录"]);
  const m = validateMapping(r.mapping);
  assert.equal(m.tables.customers.tableId, "tbl2");
  assert.equal(m.tables.staff.join.tableId, "tbl1");
  assert.equal(m.tables.samples, undefined);
});

test("connect: 缺列、改名的表、没对上的选项分别报告", () => {
  const b = base();
  delete b.客户基础资料表.业务员姓名;
  b.客户基础资料表.业务员 = [ou("ou_1")];
  delete b.销售人员管理.Q3目标;
  b.订单分录 = b.订单明细表1;
  delete b.订单明细表1;
  const r = plan(schemaOf(b, { 客户类别: ["甜味-经销商", "新渠道"] }), template, "bascnTEST");
  assert.equal(r.blocked, true);
  const owner = r.missing.find((m) => m.column === "业务员姓名");
  assert.deepEqual([owner.blocks, owner.similar], [true, ["业务员"]]);
  // A target is optional: the rest of the staff table stays usable.
  assert.equal(r.missing.find((m) => m.column === "Q3目标").blocks, false);
  assert.equal(r.mapping.tables.staff.join.fields.monthlyTarget, undefined);
  assert.deepEqual(r.guessed, [{ expected: "订单明细表1", actual: "订单分录" }]);
  assert.deepEqual(r.options, [{ table: "客户基础资料表", column: "客户类别", values: ["新渠道"] }]);
});

test("connect: 表格链接", () => {
  assert.deepEqual(parseBaseLink("https://x.feishu.cn/base/AbCdEf1234567?table=tbl1&view=v"), { kind: "base", token: "AbCdEf1234567" });
  assert.deepEqual(parseBaseLink("https://x.feishu.cn/wiki/AbCdEf1234567"), { kind: "wiki", token: "AbCdEf1234567" });
  assert.equal(parseBaseLink("https://x.feishu.cn/docx/AbCdEf1234567"), null);
});

async function fakeFeishu(t, b, { denied = false } = {}) {
  const schema = schemaOf(b);
  const server = createServer((req, res) => {
    const reply = (data, code = 0) => res.end(JSON.stringify({ code, data }));
    const path = req.url.split("?")[0];
    req.resume();
    if (path.endsWith("/tenant_access_token/internal")) return res.end(JSON.stringify({ code: 0, tenant_access_token: "t-fake", expire: 7200 }));
    if (denied) return reply({}, 99991672);
    if (path.endsWith("/tables")) return reply({ items: schema.map((s) => ({ table_id: s.id, name: s.name })) });
    const s = schema.find((x) => path.includes("/" + x.id + "/"));
    if (path.endsWith("/fields")) return reply({ items: s.columns.map((c) => ({ field_name: c.name })) });
    const columns = Object.entries(b[s.name]);
    return reply({ items: columns[0][1].map((_, i) => ({ record_id: "rec" + i, fields: Object.fromEntries(columns.map(([k, v]) => [k, v[i]])) })) });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  return "http://127.0.0.1:" + server.address().port;
}
async function run(t, api, extra = "") {
  const dir = await mkdtemp(join(tmpdir(), "crm-connect-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "crm.env"), `FEISHU_BASE_LINK=https://x.feishu.cn/base/AbCdEf1234567\nFEISHU_APP_ID=cli_fake\nFEISHU_APP_SECRET=never-print-me\nKINGDEE_BASE_URL=\nFEISHU_API_BASE=${api}\n${extra}`);
  const out = await new Promise((resolve) =>
    execFile(process.execPath, [SCRIPT], { env: { PATH: process.env.PATH, CRM_CONFIG_DIR: dir } }, (e, stdout, stderr) => resolve({ code: e?.code ?? 0, text: stdout + stderr })));
  return { dir, ...out };
}

test("connect: 整条命令跑通，报告没有数据内容、编号和密钥，配置文件只有本人可读", async (t) => {
  const { dir, code, text } = await run(t, await fakeFeishu(t, base()));
  assert.equal(code, 0, text);
  assert.match(text, /可以启动了/);
  assert.match(text, /结论：可以接入/);
  assert.match(text, /客户基础资料表（2 行）/);
  assert.match(text, /【金蝶】\n {2}未配置，跳过/);
  const report = await readFile(join(dir, "字段体检.txt"), "utf8");
  assert.doesNotMatch(text + report, /never-print-me|虚构|98765|tbl\d|ou_\d|AbCdEf/);
  for (const f of ["crm.env", "bitable-mapping.json", "字段体检.txt"]) assert.equal((await stat(join(dir, f))).mode & 0o077, 0, f);
  const { products } = JSON.parse(await readFile(join(dir, "bitable-mapping.json"), "utf8")).tables;
  assert.deepEqual(products.fields, { code: "产品编码", name: "产品名称" });
});

test("connect: 没有权限时说明怎么开通", async (t) => {
  const { code, text } = await run(t, await fakeFeishu(t, base(), { denied: true }));
  assert.equal(code, 1);
  assert.match(text, /bitable:app:readonly/);
});

test("connect: 金蝶只读核对字段名，失败时给出原因而不中断", async () => {
  const env = Object.fromEntries(["BASE_URL", "ACCT_ID", "USERNAME", "APP_ID", "APP_SECRET", "EXPECTED_DATA_CENTER_NAME"].map((k) => ["KINGDEE_" + k, "secret-" + k]));
  const names = (o) => Object.values(o).filter(Boolean).map((f) => ({ key: f.split(".")[0], label: "" }));
  const client = {
    verifyAccount: async () => {}, currentOrganization: async () => "100", logout: async () => true,
    describe: async (form) =>
      form === "SAL_OUTSTOCK" ? [...names(kingdeeTemplate.shipments.fields).filter((f) => f.key !== "FDate"), { key: "FAmount_LC", label: "金额（本位币）" }]
        : names((form === "BD_Customer" ? kingdeeTemplate.customers : form === "BD_MATERIAL" ? kingdeeTemplate.products : kingdeeTemplate.shipments.returns).fields),
  };
  const r = await checkKingdee(env, { client: () => client, template: kingdeeTemplate });
  assert.equal(r.ok, true);
  assert.match(r.lines.join("\n"), /SAL_OUTSTOCK：.*缺 FDate；金额候选 FAmount_LC（金额（本位币））/);
  assert.match(r.lines.join("\n"), /BD_Customer：.*所需字段齐全/);
  assert.equal(r.mapping.customers.organization, "100");
  assert.equal(r.mapping.shipments, undefined);
  const down = await checkKingdee(env, { client: () => ({ ...client, verifyAccount: async () => { throw Object.assign(Error("secret-APP_SECRET"), { code: "AUTH" }); } }), template: kingdeeTemplate });
  assert.equal(down.ok, false);
  assert.match(down.lines[0], /登录被拒绝/);
  assert.doesNotMatch(down.lines.join(), /secret-/);
  assert.match((await checkKingdee({ KINGDEE_BASE_URL: "https://x" }, { template: kingdeeTemplate })).lines[0], /缺少配置：KINGDEE_ACCT_ID/);
});
