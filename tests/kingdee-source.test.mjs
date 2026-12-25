import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import template from "../config/kingdee.example.json" with { type: "json" };
import { cell } from "../server/data/sources/bitable.mjs";
import { indexShipments } from "../server/data/signals.mjs";
import { withKingdee, readKingdeeMapping } from "../server/kingdee/source.mjs";

function input() {
  return {
    stats: { base: 1 },
    tenantKeys: ["tenant-example"],
    tables: {
      settings: [{ asOf: "2026-12-15" }],
      customers: [
        { code: "C01", name: "待核对客户", ownerCode: "S1", channel: 2 },
        { code: "C02", name: "第二客户", ownerCode: "S2", channel: 1 },
      ],
      products: [
        { code: "M01", name: "待核对物料", need: "汤底", reported: true },
        { code: "M02", name: "物料二" },
      ],
      shipments: [
        {
          month: "2026-11",
          amount: 9,
          orders: 1,
          customerCode: "C01",
          productCode: "M01",
        },
      ],
    },
  };
}
function mapping() {
  const m = structuredClone(template);
  for (const t of [m.customers, m.products, m.shipments])
    Object.assign(t, { enabled: true, organization: "ORG1" });
  for (const t of [m.shipments, m.shipments.returns]) {
    Object.assign(t, {
      organization: "ORG1",
      approved: "C",
      notCancelled: "N",
    });
    t.fields.amount = "FExampleNet";
  }
  Object.assign(m.shipments, {
    unit: "元",
    amountBasis: "net-ex-tax-local",
    fromDate: "2025-01-01",
    returnMode: "signed-inclusive",
  });
  return m;
}
async function file(t, m) {
  const dir = await mkdtemp(join(tmpdir(), "crm-source-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "mapping.json");
  await writeFile(path, JSON.stringify(m));
  return path;
}
function fixtures() {
  return {
    customers: [
      [1, "ORG1", "C01", "示例客户"],
      [2, "ORG2", "C02", "跨组织名称"],
      [3, "ORG1", "C99", "外部客户"],
    ],
    products: [
      [10, "ORG1", "M01", "示例产品"],
      [11, "ORG1", "M99", "外部产品"],
    ],
    shipments: [
      [1, 1, "ORG1", "C", "N", "2026-12-12", "C01", "M01", "2000.25"],
      [1, 2, "ORG1", "C", "N", "2026-12-12", "C01", "M01", 1500],
      [1, 3, "ORG1", "C", "N", "2026-12-12", "C01", "M02", 100],
      [2, 1, "ORG1", "C", "N", "2026-12-13T00:00:00", "C01", "M01", 500],
      [3, 1, "ORG1", "C", "N", "2026-12-14", "C01", "M01", -250],
      [4, 1, "ORG2", "C", "N", "2026-12-15", "C01", "M01", 2000],
      [5, 1, "ORG1", "A", "N", "2026-12-15", "C01", "M01", 2000],
      [6, 1, "ORG1", "C", "Y", "2026-12-15", "C01", "M01", 2000],
      [7, 1, "ORG1", "C", "N", "2026-12-16", "C01", "M01", 2000],
      [8, 1, "ORG1", "C", "N", "2026-12-15", "C99", "M01", 2000],
    ],
    returns: [[9, 1, "ORG1", "C", "N", "2026-12-15", "C01", "M01", 750]],
  };
}
async function setup(t, m, rows = fixtures()) {
  const base = input();
  const calls = [];
  const fetchImpl = async (url, { body }) => {
    if (url.includes("ValidateUser"))
      return Response.json(
        { LoginResultType: 1 },
        { headers: { "Set-Cookie": "mockSession=x; Path=/; Secure" } },
      );
    const q = JSON.parse(JSON.parse(JSON.parse(body).parameters)[0]);
    calls.push(q);
    const key =
      ["customers", "products", "shipments"].find(
        (k) => m[k].formId === q.FormId,
      ) ?? "returns";
    return Response.json(rows[key].slice(q.StartRow, q.StartRow + q.Limit));
  };
  const source = await withKingdee(
    { name: "bitable", load: async () => base },
    {
      CRM_KINGDEE_MAPPING: await file(t, m),
      KINGDEE_BASE_URL: "https://mock.example.invalid/k3cloud",
      KINGDEE_USERNAME: "reader",
      KINGDEE_PASSWORD: "test-only",
      KINGDEE_ACCT_ID: "example",
    },
    { fetchImpl },
  );
  return { source, base, calls };
}
test("未确认组织、审核、作废、金额和退货口径均拒绝启动", async (t) => {
  const m = mapping();
  const variants = [template];
  for (const key of [
    "organization",
    "approved",
    "notCancelled",
    "fromDate",
    "amountBasis",
    "unit",
    "returnMode",
  ]) {
    variants.push({ ...m, shipments: { ...m.shipments, [key]: "" } });
  }
  variants.push({
    ...m,
    shipments: { ...m.shipments, returnMode: "separate", returns: null },
  });
  for (const v of variants)
    await assert.rejects(readKingdeeMapping(await file(t, v)), {
      config: true,
    });
});

test("按组织和编码关联名称，保留飞书归属及未知项目，不启用出库即保留飞书指标", async (t) => {
  const m = mapping();
  m.shipments.enabled = false;
  const { source, base, calls } = await setup(t, m);
  const result = await source.load();
  assert.equal(source.name, "bitable+kingdee");
  assert.equal(calls.length, 2);
  assert.deepEqual(result.tables.customers, [
    { ...base.tables.customers[0], name: "示例客户" },
    base.tables.customers[1],
  ]);
  assert.deepEqual(result.tables.products, [
    { ...base.tables.products[0], name: "示例产品" },
    base.tables.products[1],
  ]);
  assert.deepEqual(result.tables.shipments, base.tables.shipments);
  assert.deepEqual(base, input());
  assert.deepEqual(result.stats.kingdee.customers, {
    matched: 1,
    unmatched: 1,
  });
  assert.equal(result.stats.base, 1);
});
test("含负数的出库按客户、产品、月份汇总，跨页多行同单只计一次，退货不算复购", async (t) => {
  const m = mapping();
  m.limit = 2;
  const { source, calls } = await setup(t, m);
  const result = await source.load();
  assert.deepEqual(result.tables.shipments, [
    {
      customerCode: "C01",
      productCode: "M01",
      month: "2026-12",
      amount: 3.75025,
      orders: 2,
      lastOrderDate: "2026-12-13",
    },
    {
      customerCode: "C01",
      productCode: "M02",
      month: "2026-12",
      amount: 0.1,
      orders: 1,
      lastOrderDate: "2026-12-12",
    },
  ]);
  assert.deepEqual(result.stats.kingdee.shipments, {
    lines: 5,
    excluded: 1,
    returnLines: 1,
    positiveDocuments: 2,
  });
  const q = calls.find((x) => x.FormId === m.shipments.formId);
  assert.equal(q.OrderString, "FID ASC,FEntity_FEntryID ASC");
  assert.equal(
    q.FilterString,
    "FSaleOrgId.FNumber='ORG1' AND FDocumentStatus='C' AND FCancelStatus='N' AND FDate>='2025-01-01' AND FDate<'2026-12-16'",
  );
});
test("独立退货表按绝对值扣减，退货所属月份不虚构发货日期", async (t) => {
  const m = mapping(),
    rows = fixtures();
  m.shipments.returnMode = "separate";
  rows.shipments.splice(4, 1);
  rows.returns.push([
    10,
    1,
    "ORG1",
    "C",
    "N",
    "2026-11-14",
    "C02",
    "M02",
    -178,
  ]);
  const { source } = await setup(t, m, rows);
  const result = await source.load();
  assert.equal(result.tables.shipments[0].amount, 3.25025);
  assert.deepEqual(result.tables.shipments.at(-1), {
    customerCode: "C02",
    productCode: "M02",
    month: "2026-11",
    orders: 0,
    amount: -0.178,
  });
});
test("拒绝不完整或冲突数据，不泄露源记录且不改变飞书结果", async (t) => {
  for (const change of [
    (r) => (r.shipments = []),
    (r) => (r.shipments[0][7] = "M99"),
    (r) => (r.shipments[0][8] = "invalid"),
    (r) => (r.shipments[0][5] = "2026-02-30"),
    (r) => r.customers.push([7, "ORG1", "C01", "示例另名甲"]),
  ]) {
    const rows = fixtures();
    change(rows);
    const { base, source } = await setup(t, mapping(), rows);
    await assert.rejects(
      source.load(),
      (e) =>
        e.code === "DATA" && !/M99|C01|示例另名甲|test-only/.test(e.message),
    );
    assert.deepEqual(base, input());
  }
});

test("跨源编码保留前导零，0012 与 12 的客户和物料均不合并", async (t) => {
  const m = mapping(),
    rows = fixtures();
  rows.customers = [
    [1, "ORG1", "0012", "前导零客户"],
    [2, "ORG1", "12", "短编码客户"],
  ];
  rows.products = [
    [1, "ORG1", "0007", "前导零物料"],
    [2, "ORG1", "7", "短编码物料"],
  ];
  rows.shipments = [
    [1, 1, "ORG1", "C", "N", "2026-12-03", "0012", "0007", 1000],
    [1, 2, "ORG1", "C", "N", "2026-12-03", "0012", "7", 500],
    [2, 1, "ORG1", "C", "N", "2026-12-03", "12", "7", 1250],
  ];
  const { source, base } = await setup(t, m, rows);
  base.tables.customers[0].code = cell.text([{ text: "00" }, { text: "12" }]);
  base.tables.customers[1].code = cell.text("12");
  base.tables.products[0].code = cell.text({ text: "0007" });
  base.tables.products[1].code = cell.text("7");
  const { tables, stats } = await source.load();
  assert.deepEqual(
    tables.customers.map((r) => [r.code, r.name]),
    [
      ["0012", "前导零客户"],
      ["12", "短编码客户"],
    ],
  );
  assert.deepEqual(
    tables.products.map((r) => [r.code, r.name]),
    [
      ["0007", "前导零物料"],
      ["7", "短编码物料"],
    ],
  );
  assert.deepEqual(
    tables.shipments.map((r) => [r.customerCode, r.productCode, r.amount]),
    [
      ["0012", "0007", 1],
      ["0012", "7", 0.5],
      ["12", "7", 1.25],
    ],
  );
  assert.equal(stats.kingdee.shipments.positiveDocuments, 2);
  const month = 2026 * 12 + 11;
  const byCustomer = indexShipments(
    tables.shipments,
    Date.parse("2026-12-15") / 86400000,
    month,
  );
  assert.equal(
    byCustomer.get("0012").months.get(month).orders,
    1,
    "单据跨物料不可相加",
  );
});

test("金蝶业务编号若已变成数字则拒绝错误关联，不猜测补零长度", async (t) => {
  const rows = fixtures();
  rows.customers[0][2] = 12;
  const { source, base } = await setup(t, mapping(), rows);
  base.tables.customers[0].code = "12";
  await assert.rejects(source.load(), /编码须为文本/);
});

test("飞书事件触发的重读沿用上次金蝶提取，编码或数据日期变化及完整读取时重新提取", async (t) => {
  const { source, calls, base } = await setup(t, mapping());
  const names = (r) => r.tables.customers.map((c) => c.name);
  const run = async (request) => {
    calls.length = 0;
    const raw = await source.load(request);
    return { raw, calls: calls.length };
  };
  const event = { changes: [{ type: "bitable", tableId: "tblVISITS" }] };

  const first = await run(event);
  assert.ok(first.calls >= 3, "尚无可沿用的提取");
  assert.equal(first.raw.reused, undefined);

  base.tables.customers[0].ownerCode = "S9";
  const again = await run(event);
  assert.equal(again.calls, 0);
  assert.equal(again.raw.reused, true);
  assert.deepEqual(again.raw.tables.shipments, first.raw.tables.shipments);
  assert.deepEqual(again.raw.stats, first.raw.stats);
  assert.deepEqual(names(again.raw), names(first.raw));
  assert.equal(again.raw.tables.customers[0].ownerCode, "S9", "飞书侧的归属即时生效");

  base.tables.customers.push({ code: "C99", name: "新客户", ownerCode: "S1", channel: 2 });
  const added = await run(event);
  assert.ok(added.calls >= 3, "新增客户须有自己的出库");
  assert.deepEqual(names(added.raw).at(-1), "外部客户");
  assert.ok(added.raw.tables.shipments.some((s) => s.customerCode === "C99"));

  base.tables.settings[0].asOf = "2026-12-16";
  assert.ok((await run(event)).calls >= 3, "数据日期变化");
  assert.equal((await run(event)).calls, 0);
  assert.ok((await run()).calls >= 3, "完整读取");
});
