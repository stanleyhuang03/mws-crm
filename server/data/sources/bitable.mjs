// Normalized tables read from Feishu Bitable (多维表格). Kingdee master data
// and orders reach the base through the sync job; Feishu-native records
// (opportunities, visits, samples) live there directly. Read-only.
//
// The mapping file (config/bitable-mapping.example.json, docs/data-contract.md)
// says which base table and column feeds each model field, so a pilot base is
// connected by configuration only. Mapping options per field:
//   "列名"                              the cell, coerced to the model type
//   {column, from: "person"}            a person cell, resolved to a staff code via open_id
//   {column, from: "link"}              a link cell, resolved via the linked model table's key
//   {column, map: {选项: 值}, skip?: [选项], else?}
//                                       option text -> value; options in `skip` drop the row on
//                                       purpose (counted, not an error); any other unlisted
//                                       option takes `else`, or without `else` excludes the row
//   {column, unit: "元"|"千元"|"万元"}  a number converted to 千元
//   {quarterColumns: [Q1..Q4], unit,    the asOf quarter's target / 3 (monthly, 千元). The columns carry no
//    year: 2026 | yearColumn: "列名"}    year, so the mapping must say which year they hold. Without it, or
//                                       when it is not the asOf year, the target is left out (暂无).
//   {const: 值}                          a constant
//   {recordId: true}                    the Bitable record id (tables without a code column)
// Per table: tableId, viewId?, appToken?, fields, join?, latestBy?, excludeStatuses? (orders).
//
// Cell shapes follow open.feishu.cn「多维表格记录数据结构」and the
// records/search response: text -> [{type:"text", text}], number -> number,
// single select -> string, multi select -> string[], date -> ms timestamp,
// checkbox -> boolean, person -> [{id, name, ...}] (id is open_id by default),
// url -> {link, text}, link -> {link_record_ids: [...]}, formula/lookup ->
// {type, value: [...]}, auto number -> string.
//
// Never-read guard: a column whose name matches DENIED_COLUMN (成本、毛利、利润、
// 红线…) is rejected when the mapping loads, and every request lists its
// columns explicitly (field_names), so such columns are never fetched.
import { readFile } from "node:fs/promises";
import { TABLES, TABLE_NAMES, OPTIONAL_TABLES, keyOf, isDate } from "../schema.mjs";
import { buildShipments, ORDER_UNITS, UNIT_TO_THOUSANDS, DEFAULT_EXCLUDED_ORDER_STATUSES } from "../shipments.mjs";

export class BitableConfigError extends Error {
  constructor(problems) {
    super("多维表格映射无效：\n" + problems.map((p) => "  - " + p).join("\n"));
    this.name = "BitableConfigError";
    this.problems = problems;
    this.config = true;
  }
}

/** Column names that must never be read (cost and margin data). */
export const DENIED_COLUMN = /成本|毛利|利润|红线|cost|profit|margin/i;

// Feishu codes that mean the mapping, not the network, is wrong.
const CONFIG_CODES = new Set([1254003, 1254004, 1254005, 1254024, 1254040, 1254041, 1254042, 1254045]);
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_ROWS = 200_000;

// Source-only tables: aggregated into `shipments` here, never passed on.
export const ORDER_TABLES = {
  orders: {
    key: "id",
    fields: {
      id: { type: "code", required: true },
      date: { type: "date", required: true },
      customerCode: { type: "code", required: true },
      status: { type: "text", required: false },
    },
  },
  orderLines: {
    key: null,
    fields: {
      orderId: { type: "code", required: true },
      productCode: { type: "code", required: true },
      amount: { type: "number", required: true },
    },
  },
};
// Events that are not about a base table (feishu/events.mjs, flows.mjs).
const NOT_A_TABLE_EVENT = new Set(["approval", "task", "user.updated", "user.deleted", "flow"]);
const specOf = (table) => TABLES[table] ?? ORDER_TABLES[table];
// Model tables the pilot base may lack; the source fills them.
const SOURCE_FILLED = new Set(["settings", "regions"]);

class CellError extends Error {}
const bad = (reason) => {
  throw new CellError(reason);
};
const SKIP = Symbol("skip");
const PROSPECT = "尚未开户（无金蝶客户编码）";
const isEmpty = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const unwrap = (v) =>
  v && typeof v === "object" && !Array.isArray(v) && typeof v.type === "number" && Array.isArray(v.value)
    ? v.value
    : v;
const single = (v) => (Array.isArray(v) ? (v.length === 1 ? v[0] : bad("单元格应只有一个值")) : v);
const pad = (n) => String(n).padStart(2, "0");
const DATE_TEXT = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

/** "2026-12-03", "2026/12/3", optionally with " 14:30[:00]"; anything else is invalid. */
export function parseDateText(text) {
  const m = DATE_TEXT.exec(text.trim());
  if (!m) return undefined;
  const date = `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  if (!isDate(date)) return undefined;
  if (m[4] !== undefined && (+m[4] > 23 || +m[5] > 59 || +(m[6] ?? 0) > 59)) return undefined;
  return date;
}

const dayFormats = new Map();
/** Calendar date of an instant in a time zone. */
export function dateIn(ms, timeZone = "Asia/Shanghai") {
  // Building a formatter costs far more than using it, and a refresh formats
  // every date cell: keep one per zone (the mapping has a single zone).
  let format = dayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormats.set(timeZone, format);
  }
  return format.format(ms);
}

/** Typed coercers. Return undefined for an empty cell; throw on a wrong shape. */
export const cell = {
  text(raw) {
    const v = unwrap(raw);
    if (isEmpty(v)) return undefined;
    if (typeof v === "string") return v;
    if (typeof v === "number") return String(v);
    if (Array.isArray(v) && v.every((s) => s && typeof s === "object" && typeof s.text === "string"))
      return v.map((s) => s.text).join("");
    if (Array.isArray(v) && v.length === 1 && (typeof v[0] === "string" || typeof v[0] === "number")) return String(v[0]);
    if (v && typeof v === "object" && typeof v.text === "string") return v.text;
    return bad("应为文本");
  },
  number(raw) {
    const v = single(unwrap(raw));
    if (isEmpty(v)) return undefined;
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
    return bad("应为数字");
  },
  bool(raw) {
    const v = single(unwrap(raw));
    if (isEmpty(v)) return undefined;
    return typeof v === "boolean" ? v : bad("应为复选框");
  },
  date(raw, timeZone = "Asia/Shanghai") {
    const v = single(unwrap(raw));
    if (isEmpty(v)) return undefined;
    // Text dates (synced columns such as 订单日期) are parsed strictly.
    const text = typeof v === "string" ? v : v && typeof v === "object" && typeof v.text === "string" ? v.text : undefined;
    if (text !== undefined) return parseDateText(text) ?? bad("日期无效");
    if (typeof v !== "number" || !Number.isFinite(v)) return bad("应为日期");
    // Date-only cells are midnight in the tenant's zone; format in that zone.
    return dateIn(v, timeZone);
  },
  url(raw) {
    const v = unwrap(raw);
    if (isEmpty(v)) return undefined;
    if (typeof v === "string") return v;
    const o = single(v);
    if (o && typeof o === "object" && typeof o.link === "string") return o.link;
    return bad("应为超链接");
  },
  person(raw) {
    const v = unwrap(raw);
    if (isEmpty(v)) return undefined;
    const p = single(v);
    return p && typeof p === "object" && typeof p.id === "string" && p.id ? p.id : bad("应为人员");
  },
  link(raw) {
    const v = unwrap(raw);
    if (isEmpty(v)) return undefined;
    let ids;
    if (v && typeof v === "object" && Array.isArray(v.link_record_ids)) ids = v.link_record_ids;
    // Older responses list linked records as [{record_ids:[...]}].
    else if (Array.isArray(v) && v.every((x) => x && Array.isArray(x.record_ids))) ids = v.flatMap((x) => x.record_ids);
    else return bad("应为关联记录");
    if (ids.length === 0) return undefined;
    return ids.length === 1 && typeof ids[0] === "string" ? ids[0] : bad("应只关联一条记录");
  },
  /** Multi-select ["a","b"], or text "a, b" / "a、b" / one per line. */
  list(raw, of = "text") {
    const v = unwrap(raw);
    if (isEmpty(v)) return undefined;
    let items;
    if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) items = v;
    else items = cell.text(raw).split(/[,，、\n]/).map((x) => x.trim()).filter(Boolean);
    if (of !== "number") return items.map(String);
    return items.map((x) => (typeof x === "number" ? x : /^-?\d+(\.\d+)?$/.test(x) ? Number(x) : bad("列表应为数字")));
  },
  /** "YYYY-MM" text, or a date cell (any day of the month). */
  month(raw, timeZone) {
    const v = single(unwrap(raw));
    if (isEmpty(v)) return undefined;
    if (typeof v === "string" && /^\d{4}-\d{2}$/.test(v.trim())) return v.trim();
    return cell.date(raw, timeZone).slice(0, 7);
  },
};

const COERCE = {
  code: cell.text, ref: cell.text, assignee: cell.text, text: cell.text,
  number: cell.number, int: cell.number, bool: cell.bool, date: cell.date, url: cell.url,
  month: cell.month,
  enum: (raw) => {
    const v = single(unwrap(raw));
    return typeof v === "number" ? v : cell.text(raw);
  },
};
const STAFF_TARGETS = (table, field) =>
  field === "assignee" || (specOf(table).fields[field].type === "ref" && specOf(table).fields[field].table === "staff");

function mandatory(spec) {
  return (spec.required && spec.default === undefined) || Boolean(spec.need);
}

const isObject = (v) => v && typeof v === "object" && !Array.isArray(v);

/** Normalizes one field mapping; pushes problems. Returns undefined when invalid. */
function fieldMapping(where, spec, m, problems, { allowFrom = true } = {}) {
  const has = (k) => isObject(m) && Object.hasOwn(m, k);
  if (spec.type === "record") {
    // A record maps each of its sub-fields to a column of the same row.
    const sub = {};
    for (const [k, c] of Object.entries(isObject(m) ? m : {})) {
      if (!spec.fields[k]) problems.push(`${where}.${k} 不是模型字段`);
      else if (typeof c !== "string" || !c.trim()) problems.push(`${where}.${k} 缺少列名`);
      else sub[k] = c;
    }
    if (!Object.keys(sub).length) problems.push(`${where} 应为子字段到列名的映射`);
    return { record: sub, columns: Object.values(sub) };
  }
  if (typeof m === "string") m = { column: m };
  if (!isObject(m)) {
    problems.push(`${where} 应为列名或映射对象`);
    return undefined;
  }
  const out = { columns: [] };
  if (has("const")) {
    out.const = m.const;
    return out;
  }
  if (m.recordId === true) {
    if (spec.type !== "code") problems.push(`${where}.recordId 只能用于编码字段`);
    out.recordId = true;
    return out;
  }
  if (has("unit") && !ORDER_UNITS.includes(m.unit)) problems.push(`${where}.unit 只能是 ${ORDER_UNITS.join("/")}`);
  if (has("unit") && spec.type !== "number") problems.push(`${where}.unit 只能用于数字字段`);
  out.factor = has("unit") ? UNIT_TO_THOUSANDS[m.unit] : undefined;
  if (has("quarterColumns")) {
    const q = m.quarterColumns;
    if (!Array.isArray(q) || q.length !== 4 || !q.every((c) => typeof c === "string" && c.trim()))
      problems.push(`${where}.quarterColumns 应为 4 个列名（第 1 至 4 季度）`);
    else if (!has("unit")) problems.push(`${where}.quarterColumns 需要 unit`);
    else if (spec.type !== "number") problems.push(`${where}.quarterColumns 只能用于数字字段`);
    else if (has("year") && !(Number.isInteger(m.year) && m.year >= 2000 && m.year <= 2100))
      problems.push(`${where}.year 应为四位年份`);
    else if (has("yearColumn") && (typeof m.yearColumn !== "string" || !m.yearColumn.trim()))
      problems.push(`${where}.yearColumn 缺少列名`);
    else if (has("year") && has("yearColumn")) problems.push(`${where} 的 year 和 yearColumn 只能填一个`);
    else {
      out.quarterColumns = [...q];
      out.columns = [...q, ...(has("yearColumn") ? [m.yearColumn] : [])];
      out.year = m.year;
      out.yearColumn = m.yearColumn;
    }
    return out;
  }
  if (typeof m.column !== "string" || !m.column.trim()) {
    problems.push(`${where} 缺少列名`);
    return undefined;
  }
  // Ignore just this optional legacy field. Keep loading the other sample data.
  if (where === "samples.fields.engineerCode" && m.column.trim() === "申请人")
    return undefined;
  out.column = m.column;
  out.columns = [m.column];
  if (has("from")) {
    if (!allowFrom) problems.push(`${where}.from 在 join 中不可用`);
    else if (m.from !== "person" && m.from !== "link") problems.push(`${where}.from 只能是 person 或 link`);
    out.from = m.from;
  }
  if (has("map")) {
    if (!isObject(m.map) || !Object.keys(m.map).length) problems.push(`${where}.map 应为「选项: 值」对象`);
    else out.map = new Map(Object.entries(m.map));
    if (out.from) problems.push(`${where} 不能同时使用 from 和 map`);
  }
  if (has("skip")) {
    if (!Array.isArray(m.skip) || !m.skip.every((x) => typeof x === "string")) problems.push(`${where}.skip 应为选项数组`);
    else out.skip = new Set(m.skip);
    if (!has("map")) problems.push(`${where}.skip 需要 map`);
  }
  if (has("else")) {
    if (!has("map")) problems.push(`${where}.else 需要 map`);
    out.hasElse = true;
    out.else = m.else;
  }
  return out;
}

function checkFrom(name, field, fm, problems) {
  const spec = specOf(name).fields[field];
  if (fm.from === "person" && !(field === "openId" || STAFF_TARGETS(name, field)))
    problems.push(`${name}.fields.${field} 不能使用人员列`);
  else if (fm.from === "link" && !(spec.type === "ref" || field === "assignee"))
    problems.push(`${name}.fields.${field} 不能使用关联列`);
}

function tableIds(where, t, problems) {
  if (!SAFE_ID.test(t.tableId ?? "")) problems.push(`${where}.tableId 缺失或格式无效`);
  if (t.viewId !== undefined && !SAFE_ID.test(t.viewId)) problems.push(`${where}.viewId 格式无效`);
  if (t.appToken !== undefined && !SAFE_ID.test(t.appToken)) problems.push(`${where}.appToken 格式无效`);
}

/** Validates the mapping file and lists every problem at once. */
export function validateMapping(json, { externalShipments = false } = {}) {
  const problems = [];
  if (!isObject(json)) throw new BitableConfigError(["映射文件必须是 JSON 对象"]);
  if (!SAFE_ID.test(json.appToken ?? "")) problems.push("appToken 缺失或格式无效");
  const flowHosts = json.flowHosts ?? [];
  if (!Array.isArray(flowHosts) || !flowHosts.every((h) => typeof h === "string" && /^[a-z0-9.-]+$/.test(h)))
    problems.push("flowHosts 必须是域名数组");
  const timeZone = json.timezone ?? "Asia/Shanghai";
  try {
    new Intl.DateTimeFormat("en", { timeZone });
  } catch {
    problems.push("timezone 无效");
  }
  const known = [...TABLE_NAMES, ...Object.keys(ORDER_TABLES)];
  // Keys starting with "_" are comments for the person filling the mapping.
  const note = (k) => k.startsWith("_");
  for (const name of Object.keys(json.tables ?? {}))
    if (!note(name) && !known.includes(name)) problems.push(`未知数据表 ${name}`);

  const tables = {};
  for (const name of known) {
    const t = json.tables?.[name];
    if (!t) continue;
    if (!isObject(t)) {
      problems.push(`${name} 应为对象`);
      continue;
    }
    tableIds(name, t, problems);
    const specs = specOf(name).fields;
    const fields = {};
    for (const [field, m] of Object.entries(t.fields ?? {})) {
      if (note(field)) continue;
      if (!specs[field]) {
        problems.push(`${name}.fields.${field} 不是模型字段`);
        continue;
      }
      const fm = fieldMapping(`${name}.fields.${field}`, specs[field], m, problems);
      if (!fm) continue;
      if (fm.from) checkFrom(name, field, fm, problems);
      fields[field] = fm;
    }
    let join;
    if (t.join !== undefined) {
      const j = t.join;
      if (!isObject(j)) problems.push(`${name}.join 应为对象`);
      else {
        tableIds(`${name}.join`, j, problems);
        const on = j.on ?? {};
        if (on.field !== "openId" && on.field !== "code") problems.push(`${name}.join.on.field 只能是 openId 或 code`);
        else if (!fields[on.field]) problems.push(`${name}.join.on.field 须先在 fields 中映射`);
        if (typeof on.column !== "string" || !on.column.trim()) problems.push(`${name}.join.on.column 缺少列名`);
        if (on.from !== undefined && on.from !== "person") problems.push(`${name}.join.on.from 只能是 person`);
        const jf = {};
        for (const [field, m] of Object.entries(j.fields ?? {})) {
          if (note(field)) continue;
          if (!specs[field]) problems.push(`${name}.join.fields.${field} 不是模型字段`);
          else {
            const fm = fieldMapping(`${name}.join.fields.${field}`, specs[field], m, problems, { allowFrom: false });
            if (fm) jf[field] = fm;
          }
        }
        join = {
          tableId: j.tableId, viewId: j.viewId, appToken: j.appToken ?? json.appToken,
          on: { field: on.field, column: on.column, from: on.from }, fields: jf,
        };
      }
    }
    if (t.latestBy !== undefined && (typeof t.latestBy !== "string" || !t.latestBy.trim()))
      problems.push(`${name}.latestBy 应为列名`);
    if (t.latestBy !== undefined && !specOf(name).key) problems.push(`${name}.latestBy 只能用于有主键的表`);
    if (t.excludeStatuses !== undefined && (name !== "orders" || !Array.isArray(t.excludeStatuses) || !t.excludeStatuses.every((s) => typeof s === "string")))
      problems.push(`${name}.excludeStatuses 只能用于 orders，且为选项数组`);
    const joined = new Set(Object.keys(join?.fields ?? {}));
    for (const [field, spec] of Object.entries(specs)) {
      if (!mandatory(spec) || fields[field] || joined.has(field)) continue;
      // Type-specific fields matter only when the type is mapped (else it is derived: 1 or 3).
      if (spec.need && !spec.required && !fields.type) continue;
      if (name === "samples" && field === "group") continue; // derived from the sample date
      problems.push(`${name}.fields.${field} 未映射（必填）`);
    }
    if (name === "orderLines" && fields.amount && fields.amount.factor === undefined && fields.amount.const === undefined)
      problems.push("orderLines.fields.amount 需要 unit（元/千元/万元）");
    tables[name] = {
      tableId: t.tableId, viewId: t.viewId, appToken: t.appToken ?? json.appToken, fields, join,
      latestBy: t.latestBy,
      ...(name === "orders" && { excludeStatuses: t.excludeStatuses ?? DEFAULT_EXCLUDED_ORDER_STATUSES }),
    };
  }

  // Minimal set: staff, customers, products, and orders + lines or shipments.
  for (const name of TABLE_NAMES)
    if (!tables[name] && !OPTIONAL_TABLES.has(name) && !SOURCE_FILLED.has(name)) problems.push(`缺少数据表映射 ${name}`);
  const orders = Boolean(tables.orders) + Boolean(tables.orderLines);
  if (orders === 1) problems.push("orders 与 orderLines 须同时映射");
  if (orders === 2 && tables.shipments) problems.push("shipments 与 orders/orderLines 只能二选一");
  if (!externalShipments && !orders && !tables.shipments && !tables.customerMetrics)
    problems.push("缺少订单数据：须映射 orders + orderLines，或 shipments");

  let settings;
  if (!tables.settings) {
    const s = json.settings;
    if (!isObject(s)) problems.push("缺少 settings（常量设置）或 settings 数据表映射");
    else {
      if (s.asOf !== undefined && !isDate(s.asOf)) problems.push("settings.asOf 应为 YYYY-MM-DD");
      if (typeof s.keyAccountWan !== "number" || s.keyAccountWan < 0) problems.push("settings.keyAccountWan 应为非负数字");
      settings = structuredClone(s);
    }
  }

  // Never-read guard over every column the mapping could fetch.
  for (const [name, t] of Object.entries(tables)) {
    const columns = [
      ...Object.values(t.fields).flatMap((f) => f.columns),
      ...(t.latestBy ? [t.latestBy] : []),
      ...(t.join ? [t.join.on.column, ...Object.values(t.join.fields).flatMap((f) => f.columns)] : []),
    ];
    for (const c of columns)
      if (typeof c === "string" && DENIED_COLUMN.test(c)) problems.push(`${name} 映射了禁读列（成本/毛利/利润/红线类），不允许读取`);
  }
  if (problems.length) throw new BitableConfigError([...new Set(problems)]);
  return { appToken: json.appToken, flowHosts: [...flowHosts], timeZone, settings, tables };
}

export async function readMapping(path, options) {
  if (!path) throw new BitableConfigError(["未设置 CRM_BITABLE_MAPPING（多维表格映射文件路径）"]);
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new BitableConfigError(["无法读取映射文件 CRM_BITABLE_MAPPING"]);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BitableConfigError(["映射文件不是有效 JSON"]);
  }
  if (options?.externalShipments && isObject(json?.tables)) {
    // Do not request the same transactions a second time from Feishu.
    for (const name of ["orders", "orderLines", "shipments"]) delete json.tables[name];
  }
  return validateMapping(json, options);
}

/** Columns one table read requests; never empty, never a denied column. */
export function columnsOf(t) {
  return [...new Set([...Object.values(t.fields).flatMap((f) => f.columns), ...(t.latestBy ? [t.latestBy] : [])])];
}

/** Key for error reports: the model key, else the order id, else the record id. */
function rowKey(name, row, recordId) {
  const k = TABLES[name] ? keyOf(name, row) : typeof row.id === "string" && row.id ? row.id : "#";
  return k.startsWith("#") ? recordId : k;
}

function coerceRecord(spec, columns, fields) {
  const out = {};
  for (const [k, column] of Object.entries(columns)) {
    const sub = spec.fields[k];
    const v = COERCE[sub.type](fields[column]);
    if (v !== undefined) out[k] = v;
    else if (sub.type === "bool") out[k] = false; // mapped, unchecked
  }
  return out;
}

/** One mapped field of one record. Returns SKIP to drop the row on purpose. */
function coerceField(spec, fm, record, ctx) {
  const fields = record.fields ?? {};
  if (fm.record) return coerceRecord(spec, fm.record, fields);
  if (Object.hasOwn(fm, "const")) return fm.const;
  if (fm.recordId) return record.record_id;
  if (fm.quarterColumns) {
    const v = cell.number(fields[fm.quarterColumns[ctx.quarter]]);
    if (v === undefined) return undefined;
    // Q1..Q4 columns are reused every year. A target is used only when the
    // mapping (or a column of the row) says it belongs to the asOf year;
    // last year's figure is never carried into this year.
    const year = fm.yearColumn ? Number(cell.text(fields[fm.yearColumn])) : fm.year;
    if (year !== ctx.year) {
      ctx.staleTarget?.();
      return undefined;
    }
    return (v / 3) * fm.factor;
  }
  const raw = fields[fm.column];
  if (fm.from) return cell[fm.from](raw);
  if (fm.map) {
    const option = cell.text(raw);
    if (option === undefined) return fm.hasElse ? fm.else : undefined;
    const key = option.trim();
    if (fm.skip?.has(key)) return SKIP;
    if (fm.map.has(key)) return fm.map.get(key);
    return fm.hasElse ? fm.else : bad("选项未映射");
  }
  const v = spec.type === "list" ? cell.list(raw, spec.of) : COERCE[spec.type](raw, ctx.timeZone);
  // A mapped checkbox column with no value is unchecked, never "default".
  if (spec.type === "bool" && v === undefined) return false;
  return v !== undefined && fm.factor !== undefined ? v * fm.factor : v;
}

/** Comparable value of a latestBy cell (timestamp, text date or number). */
function latestValue(raw, timeZone) {
  const v = single(unwrap(raw));
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (isEmpty(v)) return -Infinity;
  const d = cell.date(raw, timeZone);
  return Date.parse(d + "T00:00:00Z");
}

/** Cohort month 0..4 of a sample in the five-month window ending at asOf's month. */
export function sampleCohort(date, asOf) {
  const idx = (s) => Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7));
  const g = idx(date) - (idx(asOf) - 4);
  return g >= 0 && g <= 4 ? g : undefined;
}

/**
 * @param {{feishu: import("../../types.mjs").FeishuClient, mapping: ReturnType<typeof validateMapping>,
 *   clock?: () => number, asOf?: string}} opts
 *   asOf: fixed data date (CRM_AS_OF) for rehearsals; default today in the mapping's time zone.
 */
export function createBitableSource({ feishu, mapping, clock = Date.now, asOf: fixedAsOf } = {}) {
  if (fixedAsOf !== undefined && !isDate(fixedAsOf)) throw new BitableConfigError(["CRM_AS_OF 应为 YYYY-MM-DD"]);

  // Orders and their lines are most of the pages of a read, and no other table
  // feeds them. A reload caused by events elsewhere (a visit record, an
  // approval) takes the aggregate of the last complete read; the data service
  // still reads everything when its TTL ends.
  let lastOrders = null; // {rows, stats, amountSource, errors, excluded, skipped}
  const touchesOrders = (e) =>
    e.tableId
      ? Object.keys(ORDER_TABLES).some((n) => mapping.tables[n]?.tableId === e.tableId)
      : !NOT_A_TABLE_EVENT.has(e.type); // a table event that names no table: assume the worst

  async function read(where, t, columns) {
    if (!columns.length) throw new BitableConfigError([`${where} 没有可读取的列`]);
    const rows = [];
    for await (const record of feishu.bitableRecords(t.appToken, t.tableId, { fieldNames: columns, viewId: t.viewId })) {
      rows.push(record);
      if (rows.length > MAX_ROWS) throw Error(`数据表 ${where} 超过 ${MAX_ROWS} 行`);
    }
    return rows;
  }

  /** @param {{changes?: {type:string, tableId?:string}[]}} [options]
   *   changes: the events since the last read; absent for a complete read. */
  async function load({ changes } = {}) {
    const reused = changes && lastOrders && !changes.some(touchesOrders) ? lastOrders : null;
    const asOf = fixedAsOf ?? mapping.settings?.asOf ?? dateIn(clock(), mapping.timeZone);
    const ctx = { timeZone: mapping.timeZone, quarter: Math.floor((Number(asOf.slice(5, 7)) - 1) / 3), year: Number(asOf.slice(0, 4)) };
    const names = Object.keys(mapping.tables).filter((n) => !(reused && ORDER_TABLES[n]));
    const jobs = names.flatMap((name) => {
      const t = mapping.tables[name];
      const own = { name, where: name, run: () => read(name, t, columnsOf(t)) };
      if (!t.join) return [own];
      const jc = [...new Set([t.join.on.column, ...Object.values(t.join.fields).flatMap((f) => f.columns)])];
      return [own, { name, join: true, where: name + ".join", run: () => read(name + ".join", t.join, jc) }];
    });
    const settled = await Promise.allSettled(jobs.map((j) => j.run()));
    const problems = [];
    let transient;
    settled.forEach((s, i) => {
      if (s.status === "fulfilled") return;
      if (s.reason instanceof BitableConfigError) problems.push(...s.reason.problems);
      else if (CONFIG_CODES.has(s.reason?.code)) problems.push(`数据表 ${jobs[i].where}：飞书错误码 ${s.reason.code}，请核对 appToken、tableId、viewId 和列名`);
      else transient ??= s.reason;
    });
    if (problems.length) throw new BitableConfigError(problems);
    if (transient) throw transient;
    const rawOf = (name, join = false) => settled[jobs.findIndex((j) => j.name === name && Boolean(j.join) === join)].value;

    // A settings table carries the data date. The quarter of the targets and
    // the sample window follow it, not today, so it is read before any row is
    // coerced. Without exactly one dated record validation rejects the load.
    let dataDate = asOf;
    const dated = mapping.tables.settings?.fields.asOf;
    if (dated && !fixedAsOf) {
      const dates = rawOf("settings").flatMap((record) => {
        try {
          const v = coerceField(specOf("settings").fields.asOf, dated, record, ctx);
          return isDate(v) ? [v] : [];
        } catch (e) {
          if (!(e instanceof CellError)) throw e;
          return [];
        }
      });
      if (dates.length === 1) dataDate = dates[0];
    }
    ctx.quarter = Math.floor((Number(dataDate.slice(5, 7)) - 1) / 3);
    ctx.year = Number(dataDate.slice(0, 4)); // the target year follows the data date too

    const errors = [];
    const excluded = {};
    const skipped = {};
    const coerced = {};
    const keyByRecordId = {};
    const skippedIds = new Set(); // record ids are unique across a base
    const pending = {};
    const exclude = (name) => (excluded[name] = (excluded[name] ?? 0) + 1);
    const skip = (name, reason) => {
      skipped[name] ??= {};
      skipped[name][reason] = (skipped[name][reason] ?? 0) + 1;
    };

    ctx.staleTarget = () => skip("staff", "季度目标未标明年度或不是数据日期所在年度，目标按暂无处理（行保留）");

    // Coerces every mapped field; returns {out, problems, skippedBy}.
    const coerceRow = (name, fieldsMap, record) => {
      const out = {};
      const problems = [];
      let skippedBy;
      for (const [field, fm] of Object.entries(fieldsMap)) {
        try {
          const v = coerceField(specOf(name).fields[field], fm, record, ctx);
          if (v === SKIP) skippedBy ??= field;
          else {
            out[field] = v;
            if (fm.from) out["$" + field] = fm.from;
          }
        } catch (e) {
          if (!(e instanceof CellError)) throw e;
          problems.push({ field, reason: e.message });
        }
      }
      return { out, problems, skippedBy };
    };

    for (const name of names) {
      const t = mapping.tables[name];
      const spec = specOf(name);
      const keyField = spec.key;
      keyByRecordId[name] = new Map();
      coerced[name] = [];

      // Joined table (e.g. 销售人员管理 into staff): fills fields per person.
      let joinIndex;
      if (t.join) {
        joinIndex = new Map();
        const dup = new Set();
        for (const record of rawOf(name, true)) {
          let k;
          try {
            const rawKey = record.fields?.[t.join.on.column];
            k = t.join.on.from === "person" ? cell.person(rawKey) : cell.text(rawKey)?.trim();
          } catch (e) {
            if (!(e instanceof CellError)) throw e;
          }
          if (!k) {
            skip(name, "关联表记录缺少匹配列");
            continue;
          }
          const { out, problems } = coerceRow(name, t.join.fields, record);
          if (problems.length) {
            for (const p of problems) errors.push({ table: name, key: "join:" + record.record_id, ...p });
            continue;
          }
          if (joinIndex.has(k)) dup.add(k);
          joinIndex.set(k, out);
        }
        for (const k of dup) {
          joinIndex.delete(k);
          errors.push({ table: name, key: "join", field: t.join.on.field, reason: "关联表中同一人有多条记录，已忽略" });
        }
      }

      for (const record of rawOf(name)) {
        const { record_id: recordId } = record;
        const { out, problems, skippedBy } = coerceRow(name, t.fields, record);
        out.$recordId = recordId;
        if (name === "staff" && t.join?.fields.active) out.active = false;
        if (joinIndex && out[t.join.on.field] !== undefined) {
          const j = joinIndex.get(String(out[t.join.on.field]).trim());
          if (j) for (const [f, v] of Object.entries(j)) if (v !== undefined) out[f] = v;
        }
        const key = rowKey(name, out, recordId);
        // Links to an excluded row still resolve, so validation reports the
        // dependants as "referenced row excluded" instead of a broken link.
        if (typeof keyField === "string" && key !== recordId) keyByRecordId[name].set(recordId, key);
        if (skippedBy) {
          skip(name, `${skippedBy} 选项按映射跳过`);
          skippedIds.add(recordId);
          continue;
        }
        // A customer row without an account code is a prospect that has not
        // been opened in Kingdee yet (e.g. filed through a registration form):
        // set aside and counted as pending, not as corrupt data.
        if (name === "customers" && out.code === undefined && !problems.some((p) => p.field === "code")) {
          skip(name, PROSPECT);
          skippedIds.add(recordId);
          pending.customers = (pending.customers ?? 0) + 1;
          continue;
        }
        if (problems.length) {
          for (const p of problems) errors.push({ table: name, key, ...p });
          exclude(name);
          continue;
        }
        if (t.latestBy) {
          try {
            out.$latest = latestValue(record.fields?.[t.latestBy], ctx.timeZone);
          } catch (e) {
            if (!(e instanceof CellError)) throw e;
            errors.push({ table: name, key, field: "latestBy", reason: e.message });
            exclude(name);
            continue;
          }
        }
        coerced[name].push(out);
      }
    }

    // Person and link cells point at Feishu ids; translate them to stable codes.
    const staffByOpenId = new Map();
    for (const s of coerced.staff ?? []) if (s.openId) staffByOpenId.set(s.openId, s.code);
    const tables = {};
    for (const name of names) {
      const spec = specOf(name);
      const rows = [];
      for (const row of coerced[name]) {
        const clean = {};
        let failed = false;
        let dropped = false;
        const key = rowKey(name, row, row.$recordId);
        for (const [field, value] of Object.entries(row)) {
          if (field.startsWith("$")) continue;
          const from = row["$" + field];
          if (!from || value === undefined || field === "openId") {
            clean[field] = value;
            continue;
          }
          const target = field === "assignee" ? "staff" : spec.fields[field].table;
          const resolved = from === "person" ? staffByOpenId.get(value) : keyByRecordId[target]?.get(value);
          if (from === "link" && skippedIds.has(value)) {
            // Rows linked to a row the mapping skips on purpose are skipped too.
            dropped = true;
          } else if (resolved === undefined && from === "person" && (field === "assignee" || (name === "customers" && field === "ownerCode"))) {
            // A leaver's row was removed from the directory. The record stays:
            // a customer becomes unassigned, a follow-up falls to the customer's owner.
            errors.push({ table: name, key, field, reason: "人员不在员工目录，按未分配保留" });
          } else if (resolved === undefined) {
            errors.push({ table: name, key, field, reason: from === "person" ? "人员不在员工目录" : "关联记录不存在或已跳过" });
            failed = true;
          } else clean[field] = resolved;
        }
        if (dropped && !failed) skip(name, "关联记录已按映射跳过");
        else if (failed) exclude(name);
        else {
          if (row.$latest !== undefined) clean.$latest = row.$latest;
          rows.push(clean);
        }
      }
      tables[name] = rows;
    }

    // latestBy: keep the most recent row per key (e.g. the last visit per customer).
    for (const name of names) {
      const t = mapping.tables[name];
      if (!t.latestBy) continue;
      const k = specOf(name).key;
      const best = new Map();
      const keyless = [];
      for (const row of tables[name]) {
        const id = Array.isArray(k) ? k.map((f) => row[f]).join("/") : row[k];
        if (id === undefined) {
          keyless.push(row);
          continue;
        }
        const cur = best.get(id);
        if (!cur || row.$latest > cur.$latest) {
          if (cur) skip(name, "同一主键保留最新一条");
          best.set(id, row);
        } else skip(name, "同一主键保留最新一条");
      }
      tables[name] = [...best.values(), ...keyless];
      // The newest visit decides. One without a next date means nothing is
      // pending for that customer: set aside, not reported as a bad row.
      if (name === "customerTasks")
        tables[name] = tables[name].filter((row) => row.due !== undefined || (skip(name, "最新一条未填下次跟进日期（视为没有待办）"), false));
    }
    for (const rows of Object.values(tables)) for (const row of rows) delete row.$latest;

    // Orders + lines -> monthly shipments (千元; the unit is applied when reading).
    const stats = {};
    if (tables.orders) {
      const req = (name) => (r) => {
        for (const [f, s] of Object.entries(ORDER_TABLES[name].fields)) {
          if (s.required && (r[f] === undefined || r[f] === "")) {
            errors.push({ table: name, key: r.id ?? r.orderId ?? "#", field: f, reason: "必填" });
            exclude(name);
            return false;
          }
        }
        return true;
      };
      const orders = tables.orders.filter(req("orders")).map((o) => ({ ...o, id: o.id.trim(), customerCode: o.customerCode.trim(), status: o.status?.trim() }));
      const lines = tables.orderLines.filter(req("orderLines")).map((l) => ({ ...l, orderId: l.orderId.trim(), productCode: l.productCode.trim() }));
      const built = buildShipments(orders, lines, { unit: "千元", excludeStatuses: mapping.tables.orders.excludeStatuses });
      for (const e of built.errors) {
        errors.push(e);
        exclude(e.table);
      }
      stats.orders = built.stats;
      // The amounts are sales orders by order date, not shipments: wording follows.
      stats.amountSource = { basis: "orders", excludedStatuses: [...(mapping.tables.orders.excludeStatuses ?? [])].sort() };
      tables.shipments = built.rows;
      delete tables.orders;
      delete tables.orderLines;
      const own = (o) => Object.fromEntries(Object.entries(o).filter(([name]) => ORDER_TABLES[name]));
      lastOrders = {
        rows: built.rows, stats: built.stats, amountSource: stats.amountSource, errors: errors.filter((e) => ORDER_TABLES[e.table]),
        excluded: own(excluded), skipped: own(skipped),
      };
    } else if (reused) {
      stats.orders = reused.stats;
      stats.amountSource = reused.amountSource; // still sales orders: the wording must not flip on a partial read
      tables.shipments = reused.rows;
      errors.push(...reused.errors);
      Object.assign(excluded, reused.excluded);
      Object.assign(skipped, reused.skipped);
    }

    // Samples without a mapped cohort: derive it from the sample date; older
    // samples fall outside the five-month analysis window and are skipped.
    if (tables.samples && !mapping.tables.samples.fields.group) {
      tables.samples = tables.samples.filter((s) => {
        const g = typeof s.date === "string" ? sampleCohort(s.date, dataDate) : undefined;
        if (g === undefined && typeof s.date === "string") {
          skip("samples", "早于寄样分析窗口（近 5 个月）或晚于数据日期");
          return false;
        }
        s.group = g;
        return true;
      });
    }

    // Constant settings when the base has no settings table.
    if (!tables.settings) {
      const s = mapping.settings ?? {};
      tables.settings = [{
        asOf, keyAccountWan: s.keyAccountWan, priorYear: false,
        features: { ...(s.features ?? {}) },
        ...(s.signals && { signals: { ...s.signals } }),
      }];
    } else if (fixedAsOf) tables.settings = tables.settings.map((s) => ({ ...s, asOf: fixedAsOf }));

    // Regions from option texts (所属区域) when the base has no region table.
    if (!tables.regions) {
      const codes = new Set();
      for (const r of [...(tables.staff ?? []), ...(tables.customers ?? [])])
        if (typeof r.regionCode === "string" && r.regionCode.trim()) codes.add(r.regionCode.trim());
      tables.regions = [...codes].sort().map((code) => ({ code, name: code }));
    }

    return { flowHosts: mapping.flowHosts, tables, errors, excluded, skipped, pending, stats, reused: Boolean(reused) };
  }

  return { name: "bitable", load };
}
