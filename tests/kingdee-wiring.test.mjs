import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import template from "../config/kingdee.example.json" with { type: "json" };
import {
  clientFromEnv,
  sampleKingdee,
  withKingdee,
  withSession,
} from "../server/kingdee/source.mjs";

const env = {
  KINGDEE_BASE_URL: "https://example.invalid/k3cloud",
  KINGDEE_ACCT_ID: "example-id",
  KINGDEE_EXPECTED_DATA_CENTER_NAME: "示例账套",
  KINGDEE_USERNAME: "example-reader",
  KINGDEE_APP_ID: "example/app",
  KINGDEE_APP_SECRET: "example-secret",
  KINGDEE_PASSWORD: "",
};
const context = { DBid: "example-id", DataCenterName: "示例账套" };

async function mapping(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), "crm-app-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "mapping.json");
  const customers = {
    ...template.customers,
    enabled: true,
    organization: "ORG1",
  };
  await writeFile(path, JSON.stringify({ customers, ...overrides }));
  return path;
}

test("应用凭据不完整、账套名缺失或混合密码时拒绝，空白占位符兼容原密码配置", () => {
  for (const override of [
    { KINGDEE_EXPECTED_DATA_CENTER_NAME: "" },
    { KINGDEE_APP_SECRET: "" },
    { KINGDEE_APP_ID: "" },
    { KINGDEE_PASSWORD: "example-password" },
  ])
    assert.throws(() => clientFromEnv({ ...env, ...override }), {
      code: "CONFIG",
    });
  assert.doesNotThrow(() =>
    clientFromEnv({
      ...env,
      KINGDEE_APP_ID: "",
      KINGDEE_APP_SECRET: "",
      KINGDEE_EXPECTED_DATA_CENTER_NAME: "",
      KINGDEE_PASSWORD: "example-password",
    }),
  );
});

test("员工服务每次刷新单独登录、按飞书授权编码交集返回、失败时也注销", async (t) => {
  const calls = [];
  let id = 0;
  const fetchImpl = async (url, { headers, body }) => {
    if (url.includes("LoginByAppSecret")) {
      const session = "mock-" + ++id;
      calls.push("login/" + session);
      return Response.json({
        LoginResultType: 1,
        Context: context,
        KDSVCSessionId: session,
      });
    }
    const session = new Headers(headers).get("kdservice-sessionid");
    if (url.includes("Logout")) {
      calls.push("logout/" + session);
      return Response.json(true);
    }
    assert.match(url, /ExecuteBillQuery/);
    calls.push("query/" + session);
    const q = JSON.parse(JSON.parse(JSON.parse(body).parameters)[0]);
    assert.equal(q.FilterString, "FUseOrgId.FNumber='ORG1'");
    return Response.json([
      [1, "ORG1", "0001", session === "mock-3" ? "" : "已校对名称"],
      [2, "ORG1", "0002", "范围外客户"],
    ]);
  };
  const base = {
    load: async () => ({
      tables: {
        customers: [{ code: "0001", name: "旧名称", ownerCode: "S1" }],
      },
    }),
  };
  const source = await withKingdee(
    base,
    {
      ...env,
      CRM_KINGDEE_MAPPING: await mapping(t),
    },
    { fetchImpl },
  );
  for (const raw of await Promise.all([source.load(), source.load()])) {
    assert.deepEqual(raw.tables.customers, [
      { code: "0001", name: "已校对名称", ownerCode: "S1" },
    ]);
    assert.deepEqual(raw.stats.kingdee.customers, { matched: 1, unmatched: 0 });
    assert.doesNotMatch(JSON.stringify(raw), /example-secret|mock-|范围外客户/);
  }
  await assert.rejects(source.load(), { code: "DATA" });
  for (const session of ["mock-1", "mock-2", "mock-3"]) {
    assert.deepEqual(
      calls.filter((call) => call.endsWith(session)),
      ["login/", "query/", "logout/"].map((step) => step + session),
    );
  }
});

test("主错误优先，正常读取后注销失败仍报错", async () => {
  const client = {
    async logout() {
      throw Error("logout");
    },
  };
  await assert.rejects(
    withSession(client, async () => {
      throw Error("primary");
    }),
    /primary/,
  );
  await assert.rejects(
    withSession(client, async () => true),
    /logout/,
  );
});

// The subprocess inherits neither a live environment nor a network transport.
function cli(args, settings = env) {
  const stub = `
    globalThis.fetch = async (url, { body }) => {
      if (String(url).includes("LoginByAppSecret")) return Response.json({
        LoginResultType: 1, Context: { ...${JSON.stringify(context)}, CurrentOrganizationInfo: { ID: 22 } }, KDSVCSessionId: "example-session"
      });
      if (String(url).includes("Logout")) return Response.json(true);
      if (process.env.MOCK_SAMPLE && String(url).includes("ExecuteBillQuery")) {
        const q = JSON.parse(JSON.parse(JSON.parse(body).parameters)[0]);
        if (q.TopRowCount !== 1 || q.Limit !== 1 || q.StartRow !== 0) throw Error("unbounded");
        return Response.json(JSON.parse(process.env.MOCK_SAMPLE));
      }
      if (process.argv.includes("--schema")) {
        if (url.includes("ExecuteBillQuery")) return Response.json([[22, "example-org"]]);
        if (url.includes("QueryBusinessInfo")) return Response.json({
          Result: { ResponseStatus: { IsSuccess: true },
            NeedReturnData: { Entrys: [{ Key: "FExample", Fields: [{ Key: "FSecret" }] }] } }
        });
      }
      if (process.env.FEISHU_APP_ID) {
        if (String(url).includes("tenant_access_token"))
          return Response.json({ code: 0, tenant_access_token: "example-token", expire: 7200 });
        if (String(url).includes("records/search")) {
          const person = [{ id: "ou_example" }];
          const fields = {
            tblEXAMPLESTAFF: { 编码: "S1", 员工名称: "示例员工", 人员: person, "人员.职务": "业务员" },
            tblEXAMPLESALESREPS: { "人员 2": person, 所属区域: "R1", 在职状态: "在职" },
            tblEXAMPLECUSTOMERS: { 金蝶客户编码: "0001", 客户名称: "旧名称", 客户类别: "咸味-工业", 业务员姓名: person },
            tblEXAMPLEPRODUCTS: { 产品编码: "P1", 产品名称: "示例产品" }
          }[String(url).split("/tables/")[1].split("/")[0]];
          const items = fields ? [{ record_id: "recExample", fields }] : [];
          return Response.json({ code: 0, data: { items, has_more: false } });
        }
        if (String(url).includes("ExecuteBillQuery"))
          return Response.json([[1, "ORG1", "0001", "已校对名称"]]);
      }
      throw Error("unexpected request");
    };
  `;
  return spawnSync(
    process.execPath,
    [
      "--import=data:text/javascript," + encodeURIComponent(stub),
      "scripts/kingdee-check.mjs",
      ...args,
    ],
    { env: settings, encoding: "utf8" },
  );
}

test("独立账套核验只打印核验结果，既不需要映射也不访问飞书", () => {
  const result = cli(["--account"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    stage: "account",
    verified: true,
  });
  assert.equal(result.stderr, "");
  const mismatch = cli(["--account"], {
    ...env,
    KINGDEE_EXPECTED_DATA_CENTER_NAME: "备用示例",
  });
  assert.equal(mismatch.status, 1);
  assert.deepEqual(JSON.parse(mismatch.stderr), {
    ok: false,
    reason: "ACCOUNT",
  });
  assert.equal(mismatch.stdout, "");
});

test("默认只校验映射，混用或拼错参数不会启动在线读取", async (t) => {
  const result = cli([], { CRM_KINGDEE_MAPPING: await mapping(t) });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    stage: "mapping",
    enabled: ["customers"],
  });
  for (const args of [["--account", "--live"], ["--lve"]]) {
    const bad = cli(args);
    assert.equal(bad.status, 1);
    assert.equal(JSON.parse(bad.stderr).reason, "invalid_arguments");
  }
});

test("双源核对支持仅应用授权，输出计数不含客户和凭据", async (t) => {
  const result = cli(["--live"], {
    ...env,
    CRM_KINGDEE_MAPPING: await mapping(t),
    CRM_BITABLE_MAPPING: "config/bitable-mapping.example.json",
    FEISHU_APP_ID: "example-feishu",
    FEISHU_APP_SECRET: "example-feishu-secret",
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const report = JSON.parse(result.stdout.trim().split("\n").at(-1));
  assert.equal(report.stage, "reconciliation");
  assert.deepEqual(report.kingdee.customers, { matched: 1, unmatched: 0 });
  assert.doesNotMatch(result.stdout, /example|旧名称|已校对名称|0001/);
});

test("独立抽样只返回校验状态，无样本非成功，错组织、空编码和数字业务编码均失败", async (t) => {
  const settings = { ...env, CRM_KINGDEE_MAPPING: await mapping(t) };
  const sample = (rows, override) =>
    cli(["--sample"], {
      ...settings,
      MOCK_SAMPLE: JSON.stringify(rows),
      ...override,
    });
  const row = [1, "ORG1", "0001", "示例客户"];
  for (const count of [0, 1]) {
    const checked = sample(count ? [row] : []);
    const verified = count === 1;
    assert.equal(checked.status, verified ? 0 : 1, checked.stderr);
    assert.deepEqual(JSON.parse(checked.stdout), {
      stage: "sample",
      verified,
      checks: { customers: { count, verified } },
    });
  }
  // One bad row through the CLI for its output, the rest in this process.
  const fail = sample([row.with(2, 1)]);
  assert.equal(fail.status, 1);
  assert.deepEqual(JSON.parse(fail.stderr), {
    stage: "sample",
    ok: false,
    reason: "DATA",
  });
  assert.equal(fail.stdout, "");
  for (const [col, invalid] of [
    [0, null],
    [1, "ORG2"],
    [2, ""],
    [3, ""],
  ]) {
    const fetchImpl = async (url) => {
      if (url.includes("LoginByAppSecret"))
        return Response.json({
          LoginResultType: 1,
          Context: context,
          KDSVCSessionId: "example-session",
        });
      if (url.includes("Logout")) return Response.json(true);
      return Response.json([row.with(col, invalid)]);
    };
    await assert.rejects(sampleKingdee(settings, { fetchImpl }), {
      code: "DATA",
    });
  }
  const missing = sample([row], { KINGDEE_EXPECTED_DATA_CENTER_NAME: "" });
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stderr).reason, "CONFIG");
});

test("配置的出库和独立退货各限一条，核对日期、状态、分录、金额和注销", async (t) => {
  const map = structuredClone(template);
  map.customers.enabled = false;
  Object.assign(map.products, { enabled: true, organization: "ORG1" });
  Object.assign(map.shipments, {
    enabled: true,
    unit: "元",
    amountBasis: "net-ex-tax-local",
    fromDate: "2026-01-01",
    returnMode: "separate",
  });
  for (const src of [map.shipments, map.shipments.returns]) {
    Object.assign(src, {
      organization: "ORG1",
      approved: "C",
      notCancelled: "N",
    });
    src.fields.amount = "FExampleNet";
  }
  const settings = {
    ...env,
    CRM_KINGDEE_MAPPING: await mapping(t, map),
    CRM_AS_OF: "2026-02-28",
  };
  let line = [1, 2, "ORG1", "C", "N", "2026-02-28", "0001", "0002", 50.5];
  const calls = [];
  const fetchImpl = async (url, { body }) => {
    if (url.includes("LoginByAppSecret")) {
      calls.push("login");
      return Response.json({
        LoginResultType: 1,
        Context: context,
        KDSVCSessionId: "example-session",
      });
    }
    if (url.includes("Logout")) {
      calls.push("logout");
      return Response.json(true);
    }
    const q = JSON.parse(JSON.parse(JSON.parse(body).parameters)[0]);
    calls.push(q.FormId);
    assert.deepEqual([q.StartRow, q.Limit, q.TopRowCount], [0, 1, 1]);
    if (q.FormId === map.products.formId)
      return Response.json([[1, "ORG1", "0002", "示例物料"]]);
    assert.equal(q.OrderString, "FID ASC,FEntity_FEntryID ASC");
    assert.equal(
      q.FilterString,
      "FSaleOrgId.FNumber='ORG1' AND FDocumentStatus='C' AND FCancelStatus='N' AND FDate>='2026-01-01' AND FDate<'2026-03-01'",
    );
    return Response.json([line]);
  };
  await assert.rejects(
    sampleKingdee({ ...settings, CRM_AS_OF: "" }, { fetchImpl }),
    { code: "CONFIG" },
  );
  assert.deepEqual(calls, []);
  const checked = await sampleKingdee(settings, { fetchImpl });
  assert.deepEqual(calls, [
    "login",
    map.products.formId,
    map.shipments.formId,
    map.shipments.returns.formId,
    "logout",
  ]);
  const ok = { count: 1, verified: true };
  assert.deepEqual(checked, {
    verified: true,
    checks: { products: ok, shipments: ok, returns: ok },
  });
  const valid = line;
  for (const [col, invalid] of [
    [1, 0],
    [3, "A"],
    [4, "Y"],
    [5, "2026-03-01"],
    [6, 1],
    [7, ""],
    [8, "bad"],
    [8, -5],
  ]) {
    line = valid.with(col, invalid);
    calls.length = 0;
    await assert.rejects(sampleKingdee(settings, { fetchImpl }), {
      code: "DATA",
    });
    assert.deepEqual(calls, [
      "login",
      map.products.formId,
      map.shipments.formId,
      "logout",
    ]);
  }
});

test("字段核对仅显示各表计数，空授权名单不读取整张主档", async (t) => {
  const result = cli(["--schema"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    stage: "schema",
    organizationResolved: true,
    counts: {
      BD_Customer: 1,
      BD_MATERIAL: 1,
      SAL_OUTSTOCK: 1,
      SAL_RETURNSTOCK: 1,
    },
  });
  let calls = 0;
  const source = await withKingdee(
    { load: async () => ({ tables: { customers: [] } }) },
    { ...env, CRM_KINGDEE_MAPPING: await mapping(t) },
    {
      fetchImpl: async () => {
        calls++;
        throw Error("unexpected request");
      },
    },
  );
  const raw = await source.load();
  assert.equal(calls, 0);
  assert.deepEqual(raw.stats.kingdee.customers, { matched: 0, unmatched: 0 });
});
