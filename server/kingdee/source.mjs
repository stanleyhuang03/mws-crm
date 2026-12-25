// Optional overlay. Only the configured Feishu book defines which customers,
// products, roles and scopes exist. Never pass source credentials to a browser.
import { readFile } from "node:fs/promises";
import { createKingdeeClient, KingdeeError } from "./client.mjs";

const masterKeys = ["id", "org", "code", "name"];
const shipmentKeys = [
  "id",
  "line",
  "org",
  "status",
  "cancel",
  "date",
  "customer",
  "product",
  "amount",
];
const units = new Map([
  ["元", 0.001],
  ["千元", 1],
  ["万元", 10],
]);
const clean = (v) =>
  typeof v === "string" || Number.isSafeInteger(v) ? String(v).trim() : "";
// Customer/material business codes are not numeric internal IDs. A number
// reaching this boundary may have lost leading zeroes and cannot be repaired.
function businessCode(v) {
  if (typeof v !== "string")
    bad("客户及物料编码须为文本，请核对金蝶和飞书的编码列");
  return v.trim();
}
const field = (v) =>
  typeof v === "string" &&
  /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(v) &&
  v.length <= 255;
const value = (v) =>
  typeof v === "string" && /^[\p{L}\p{N}._-]{1,64}$/u.test(v);
function invalid(message) {
  throw new KingdeeError("CONFIG", message);
}
function bad(message) {
  throw new KingdeeError("DATA", message);
}
function isDay(s) {
  return (
    typeof s === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
function checkSource(src, keys) {
  if (
    !src ||
    !field(src.formId) ||
    src.formId.includes(".") ||
    !value(src.organization)
  )
    invalid("须配置金蝶表单、组织编码和字段");
  if (
    !keys.every((k) => field(src.fields?.[k])) ||
    new Set(keys.map((k) => src.fields[k].toLowerCase())).size !== keys.length
  )
    invalid("金蝶字段映射缺失或重复");
  if (
    keys === shipmentKeys &&
    (!value(src.approved) || !value(src.notCancelled))
  )
    invalid("须明确已审核和未作废状态值");
}

export async function readKingdeeMapping(path) {
  let m;
  try {
    m = JSON.parse(await readFile(path, "utf8"));
  } catch {
    invalid("金蝶映射文件无法读取或格式错误");
  }
  if (!m || typeof m !== "object" || Array.isArray(m))
    invalid("金蝶映射须为对象");
  const sections = ["customers", "products", "shipments"];
  if (
    Object.keys(m).some((k) => ![...sections, "limit", "maxRows"].includes(k))
  )
    invalid("金蝶映射包含未知配置，凭据只能来自环境变量");
  for (const k of sections) {
    if (m[k] !== undefined && typeof m[k]?.enabled !== "boolean")
      invalid("金蝶映射需显式启用或关闭");
    if (m[k]?.enabled)
      checkSource(m[k], k === "shipments" ? shipmentKeys : masterKeys);
  }
  if (!sections.some((k) => m[k]?.enabled)) invalid("至少启用一项金蝶映射");
  for (const [k, max] of [
    ["limit", 2000],
    ["maxRows", 1000000],
  ]) {
    if (
      m[k] !== undefined &&
      !(Number.isInteger(m[k]) && m[k] > 0 && m[k] <= max)
    )
      invalid("金蝶提取行数配置不合法");
  }
  const s = m.shipments;
  if (s?.enabled) {
    if (
      !isDay(s.fromDate) ||
      !units.has(s.unit) ||
      s.amountBasis !== "net-ex-tax-local"
    )
      invalid("须明确统计起始日期、金额单位及本位币不含税净额口径");
    if (s.returnMode === "separate") {
      checkSource(s.returns, shipmentKeys);
      if (
        s.returns.organization !== s.organization ||
        s.returns.formId.toLowerCase() === s.formId.toLowerCase()
      )
        invalid("退货须映射同组织下独立的退货单");
    } else if (s.returnMode !== "signed-inclusive")
      invalid("须确认同源含负数退货或独立退货单口径");
  }
  return m;
}

async function rows(client, mapping, src, dateRange, { sample = false } = {}) {
  const f = src.fields;
  // All interpolated identifiers/values are validated configuration. No raw
  // filter, field or arbitrary expression comes from the web request.
  const predicates = [f.org + "='" + src.organization + "'"];
  const keys = dateRange ? shipmentKeys : masterKeys;
  if (dateRange) {
    const after = new Date(Date.parse(dateRange.end) + 86400000)
      .toISOString()
      .slice(0, 10);
    predicates.push(
      f.status + "='" + src.approved + "'",
      f.cancel + "='" + src.notCancelled + "'",
      f.date + ">='" + dateRange.start + "'",
      f.date + "<'" + after + "'",
    );
  }
  const options = {
    formId: src.formId,
    fields: keys.map((k) => f[k]),
    order: f.id + " ASC" + (dateRange ? "," + f.line + " ASC" : ""),
    filter: predicates.join(" AND "),
    limit: mapping.limit,
    maxRows: mapping.maxRows,
  };
  const result = sample
    ? await client.sample(options)
    : await client.query(options);
  const matched = result.filter(
    (row) =>
      clean(row[f.org]) === src.organization &&
      (!dateRange ||
        (clean(row[f.status]) === src.approved &&
          clean(row[f.cancel]) === src.notCancelled)),
  );
  if (sample && (result.length > 1 || matched.length !== result.length))
    bad("抽样结果超量或与配置的组织和单据状态不符");
  return matched;
}

function masterName(input) {
  const name = clean(input);
  if (!name || /[<>\u0000-\u001f]/.test(name)) bad("金蝶主数据名称无效");
  return name;
}

// Code -> Kingdee name for the authorised codes of one table.
async function names(client, mapping, src, base, stats) {
  const known = new Set(base.map((r) => businessCode(r.code)));
  if (!known.size) {
    Object.assign(stats, { matched: 0, unmatched: 0 });
    return new Map();
  }
  const f = src.fields,
    updates = new Map();
  for (const row of await rows(client, mapping, src)) {
    const code = businessCode(row[f.code]);
    if (!known.has(code) || !code) continue;
    const name = masterName(row[f.name]);
    if (updates.has(code) && updates.get(code) !== name)
      bad("金蝶同一编码存在冲突名称");
    updates.set(code, name);
  }
  if (known.size && !updates.size)
    bad("金蝶主数据未命中任何授权编码，请核对组织及编码");
  stats.matched = updates.size;
  stats.unmatched = known.size - updates.size;
  return updates;
}

function businessDate(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(
      value,
    ) ||
    !isDay(value.slice(0, 10))
  )
    bad("金蝶单据业务日期无效");
  return value.slice(0, 10);
}
function money(v) {
  if (
    (typeof v !== "number" &&
      !(typeof v === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(v.trim()))) ||
    !Number.isFinite(Number(v))
  )
    bad("金蝶出库净额无效");
  return Number(v);
}

async function shipments(client, mapping, tables, stats) {
  const src = mapping.shipments,
    asOf = tables.settings?.[0]?.asOf;
  if (!isDay(asOf) || asOf < src.fromDate)
    bad("飞书数据日期缺失或早于金蝶提取起点");
  const customers = new Set(tables.customers.map((r) => businessCode(r.code)));
  const products = new Set(tables.products.map((r) => businessCode(r.code)));
  const groups = new Map(),
    headers = new Map(),
    positiveDocuments = new Set(),
    factor = units.get(src.unit);
  Object.assign(stats, { lines: 0, excluded: 0, returnLines: 0 });
  async function collect(spec, returnDocument) {
    const f = spec.fields,
      range = { start: src.fromDate, end: asOf };
    for (const row of await rows(client, mapping, spec, range)) {
      const customerCode = businessCode(row[f.customer]);
      if (!customerCode) bad("金蝶出库客户编码缺失");
      if (!customers.has(customerCode)) {
        stats.excluded++;
        continue;
      }
      const date = businessDate(row[f.date]);
      if (date < range.start || date > asOf) continue;
      const productCode = businessCode(row[f.product]);
      if (!productCode || !products.has(productCode))
        bad("授权客户存在未匹配的物料，拒绝不完整汇总");
      const id = clean(row[f.id]),
        line = clean(row[f.line]);
      if (!id || !line) bad("金蝶出库单据或分录内码缺失");
      const documentId = JSON.stringify([spec.formId, spec.organization, id]);
      const header = JSON.stringify([customerCode, date]);
      if (headers.has(documentId) && headers.get(documentId) !== header)
        bad("同一金蝶单据的客户或日期不一致");
      headers.set(documentId, header);
      // The client already enforces uniqueness of (id,line) across pages.
      const amount = money(row[f.amount]);
      if (!returnDocument && src.returnMode === "separate" && amount < 0)
        bad("独立退货口径下出库额不能为负数");
      const month = date.slice(0, 7),
        key = JSON.stringify([customerCode, productCode, month]);
      if (!groups.has(key))
        groups.set(key, {
          customerCode,
          productCode,
          month,
          amount: 0,
          ids: new Set(),
        });
      const group = groups.get(key);
      group.amount += (returnDocument ? -Math.abs(amount) : amount) * factor;
      if (!returnDocument && amount > 0) {
        // A shipment may contain several materials. Its ID contributes
        // once to each material and only once to the overall diagnostic.
        group.ids.add(documentId);
        positiveDocuments.add(documentId);
        if (!group.lastOrderDate || date > group.lastOrderDate)
          group.lastOrderDate = date;
      } else if (returnDocument || amount < 0) stats.returnLines++;
      stats.lines++;
    }
  }
  await collect(src, false);
  if (src.returnMode === "separate") await collect(src.returns, true);
  if (!groups.size) bad("金蝶出库未命中有效记录，拒绝覆盖订单数据");
  stats.positiveDocuments = positiveDocuments.size;
  return Array.from(groups.values(), ({ ids, amount, ...rest }) => {
    const cents = Math.round(amount * 100000);
    if (!Number.isSafeInteger(cents)) bad("金蝶出库净额超出范围");
    return { ...rest, amount: cents / 100000, orders: ids.size };
  });
}

function connectionOptions(env, fetchImpl) {
  return {
    baseUrl: env.KINGDEE_BASE_URL,
    acctId: env.KINGDEE_ACCT_ID,
    username: env.KINGDEE_USERNAME,
    password: env.KINGDEE_PASSWORD || undefined,
    appId: env.KINGDEE_APP_ID || undefined,
    appSecret: env.KINGDEE_APP_SECRET || undefined,
    expectedDataCenterName: env.KINGDEE_EXPECTED_DATA_CENTER_NAME || undefined,
    lcid: Number(env.KINGDEE_LCID || 2052),
    timeoutMs: Number(env.KINGDEE_TIMEOUT_MS || 15000),
    fetchImpl,
  };
}

export function clientFromEnv(env = process.env, { fetchImpl } = {}) {
  return createKingdeeClient(connectionOptions(env, fetchImpl));
}

// A failed logout must not hide an earlier identity, query or validation error.
export async function withSession(client, run) {
  let completed = false;
  try {
    const result = await run(client);
    completed = true;
    return result;
  } finally {
    try {
      await client.logout();
    } catch (error) {
      if (completed) throw error;
    }
  }
}

// Probe the exact configured projection, without loading a Feishu book or
// returning row contents. Empty is inconclusive, not proof of a valid mapping.
export async function sampleKingdee(env = process.env, { fetchImpl } = {}) {
  const mapping = await readKingdeeMapping(env.CRM_KINGDEE_MAPPING);
  const s = mapping.shipments;
  const end = env.CRM_AS_OF;
  if (s?.enabled && (!isDay(end) || end < s.fromDate))
    invalid("抽样出库须配置有效的 CRM_AS_OF，且不能早于提取起点");
  return withSession(clientFromEnv(env, { fetchImpl }), async (client) => {
    await client.verifyAccount();
    const checks = {};
    async function probe(key, src, range) {
      const data = await rows(client, mapping, src, range, { sample: true });
      checks[key] = { count: data.length, verified: data.length === 1 };
      if (!data.length) return;
      const row = data[0],
        f = src.fields;
      const validId = (id) => /^[1-9]\d*$/.test(clean(id));
      if (!validId(row[f.id])) bad("抽样记录内码无效");
      if (!range) {
        if (!businessCode(row[f.code]) || typeof row[f.name] !== "string")
          bad("抽样主数据缺少编码或名称");
        masterName(row[f.name]);
        return;
      }
      if (
        !validId(row[f.line]) ||
        !businessCode(row[f.customer]) ||
        !businessCode(row[f.product])
      )
        bad("抽样明细缺少分录内码、客户或物料编码");
      const date = businessDate(row[f.date]);
      if (date < range.start || date > range.end) bad("抽样日期超出范围");
      const amount = money(row[f.amount]);
      if (key === "shipments" && s.returnMode === "separate" && amount < 0)
        bad("独立退货口径下出库额不能为负数");
    }
    for (const key of ["customers", "products"])
      if (mapping[key]?.enabled) await probe(key, mapping[key]);
    if (s?.enabled) {
      const range = { start: s.fromDate, end };
      await probe("shipments", s, range);
      if (s.returnMode === "separate") await probe("returns", s.returns, range);
    }
    return { verified: Object.values(checks).every((c) => c.verified), checks };
  });
}

const masters = ["customers", "products"];

/** Everything Kingdee supplies for the codes and data date in `tables`. */
async function extract(client, mapping, tables) {
  const got = { names: {}, stats: {} };
  for (const key of masters) {
    if (mapping[key]?.enabled) {
      got.stats[key] = {};
      got.names[key] = await names(
        client,
        mapping,
        mapping[key],
        tables[key],
        got.stats[key],
      );
    }
  }
  if (mapping.shipments?.enabled) {
    got.stats.shipments = {};
    got.shipments = await shipments(
      client,
      mapping,
      tables,
      got.stats.shipments,
    );
  }
  return got;
}

function overlay(raw, got) {
  const tables = { ...raw.tables };
  for (const [key, updates] of Object.entries(got.names))
    tables[key] = tables[key].map((r) => {
      const code = businessCode(r.code);
      return updates.has(code) ? { ...r, name: updates.get(code) } : r;
    });
  if (got.shipments) tables.shipments = got.shipments;
  return { ...raw, tables, stats: { ...raw.stats, kingdee: got.stats } };
}

// What an extraction depends on besides Kingdee itself.
const coverage = (tables) =>
  JSON.stringify([
    tables.settings?.[0]?.asOf,
    ...masters.map((key) => (tables[key] ?? []).map((r) => r.code).sort()),
  ]);

export async function withKingdee(
  baseSource,
  env = process.env,
  { fetchImpl } = {},
) {
  const mapping = await readKingdeeMapping(env.CRM_KINGDEE_MAPPING);
  const options = connectionOptions(env, fetchImpl);
  // Validate at startup. Each app refresh owns its session, including when
  // two loads overlap. Legacy password clients retain their cookie reuse.
  let prepared = createKingdeeClient(options);
  // A Feishu event says nothing about Kingdee. Until the data service asks for
  // a complete read (TTL), such a reload reuses the last extraction, unless a
  // customer, a product or the data date it was made for has changed.
  let last = null; // {key, got}
  return {
    name: "bitable+kingdee",
    async load(request) {
      const raw = await baseSource.load(request);
      const key = coverage(raw.tables);
      if (request?.changes && last?.key === key)
        return { ...overlay(raw, last.got), reused: true };
      let got;
      if (!options.appId) got = await extract(prepared, mapping, raw.tables);
      else {
        const client = prepared ?? createKingdeeClient(options);
        prepared = null;
        got = await withSession(client, (c) => extract(c, mapping, raw.tables));
      }
      last = { key, got };
      return overlay(raw, got);
    },
  };
}
