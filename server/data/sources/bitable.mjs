// Normalized tables read from Feishu Bitable (多维表格). Kingdee master data,
// orders and shipments reach these tables through the sync job; Feishu-native
// records (tasks, visits, samples) live there directly. Read-only.
//
// Cell shapes follow open.feishu.cn「多维表格记录数据结构」and the
// records/search response: text -> [{type:"text", text}], number -> number,
// single select -> string, multi select -> string[], date -> ms timestamp,
// checkbox -> boolean, person -> [{id, name, ...}] (id is open_id by default),
// url -> {link, text}, link -> {link_record_ids: [...]}, formula/lookup ->
// {type, value: [...]}, auto number -> string.
import { readFile } from "node:fs/promises";
import { TABLES, TABLE_NAMES, OPTIONAL_TABLES, keyOf } from "../schema.mjs";

export class BitableConfigError extends Error {
  constructor(problems) {
    super("多维表格映射无效：\n" + problems.map((p) => "  - " + p).join("\n"));
    this.name = "BitableConfigError";
    this.problems = problems;
    this.config = true;
  }
}

// Feishu codes that mean the mapping, not the network, is wrong.
const CONFIG_CODES = new Set([1254003, 1254004, 1254005, 1254024, 1254040, 1254041, 1254042, 1254045]);
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_ROWS = 200_000;

class CellError extends Error {}
const bad = (reason) => {
  throw new CellError(reason);
};
const isEmpty = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const unwrap = (v) =>
  v && typeof v === "object" && !Array.isArray(v) && typeof v.type === "number" && Array.isArray(v.value)
    ? v.value
    : v;
const single = (v) => (Array.isArray(v) ? (v.length === 1 ? v[0] : bad("单元格应只有一个值")) : v);

/** Typed coercers. Return undefined for an empty cell; throw on a wrong shape. */
export const cell = {
  text(raw) {
    const v = unwrap(raw);
    if (isEmpty(v)) return undefined;
    if (typeof v === "string") return v;
    if (typeof v === "number") return String(v);
    if (Array.isArray(v) && v.every((s) => s && typeof s === "object" && typeof s.text === "string"))
      return v.map((s) => s.text).join("");
    if (Array.isArray(v) && v.length === 1 && typeof v[0] === "string") return v[0];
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
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    if (typeof v !== "number" || !Number.isFinite(v)) return bad("应为日期");
    // Date-only cells are midnight in the tenant's zone; format in that zone.
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(v);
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
  field === "assignee" || (TABLES[table].fields[field].type === "ref" && TABLES[table].fields[field].table === "staff");

function mandatory(spec) {
  return (spec.required && spec.default === undefined) || Boolean(spec.need);
}

/** Validates the mapping file and lists every problem at once. */
export function validateMapping(json) {
  const problems = [];
  if (!json || typeof json !== "object") throw new BitableConfigError(["映射文件必须是 JSON 对象"]);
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
  const tables = {};
  for (const name of Object.keys(json.tables ?? {}))
    if (!TABLES[name]) problems.push(`未知数据表 ${name}`);
  for (const name of TABLE_NAMES) {
    const t = json.tables?.[name];
    if (!t) {
      if (!OPTIONAL_TABLES.has(name)) problems.push(`缺少数据表映射 ${name}`);
      continue;
    }
    if (!SAFE_ID.test(t.tableId ?? "")) problems.push(`${name}.tableId 缺失或格式无效`);
    if (t.viewId !== undefined && !SAFE_ID.test(t.viewId)) problems.push(`${name}.viewId 格式无效`);
    if (t.appToken !== undefined && !SAFE_ID.test(t.appToken)) problems.push(`${name}.appToken 格式无效`);
    const specs = TABLES[name].fields;
    const fields = {};
    for (const [field, m] of Object.entries(t.fields ?? {})) {
      if (!specs[field]) {
        problems.push(`${name}.fields.${field} 不是模型字段`);
        continue;
      }
      if (specs[field].type === "record") {
        // A record maps each of its sub-fields to a column of the same row.
        const sub = {};
        for (const [k, c] of Object.entries(m && typeof m === "object" ? m : {})) {
          if (!specs[field].fields[k]) problems.push(`${name}.fields.${field}.${k} 不是模型字段`);
          else if (typeof c !== "string" || !c.trim()) problems.push(`${name}.fields.${field}.${k} 缺少列名`);
          else sub[k] = c;
        }
        if (!Object.keys(sub).length) problems.push(`${name}.fields.${field} 应为子字段到列名的映射`);
        fields[field] = { record: sub, columns: Object.values(sub) };
        continue;
      }
      const column = typeof m === "string" ? m : m?.column;
      const from = typeof m === "string" ? undefined : m?.from;
      if (typeof column !== "string" || !column.trim()) {
        problems.push(`${name}.fields.${field} 缺少列名`);
        continue;
      }
      if (from === "person" && !(field === "openId" || STAFF_TARGETS(name, field)))
        problems.push(`${name}.fields.${field} 不能使用人员列`);
      else if (from === "link" && !(specs[field].type === "ref" || field === "assignee"))
        problems.push(`${name}.fields.${field} 不能使用关联列`);
      else if (from !== undefined && from !== "person" && from !== "link")
        problems.push(`${name}.fields.${field}.from 只能是 person 或 link`);
      fields[field] = { column, from, columns: [column] };
    }
    for (const [field, spec] of Object.entries(specs))
      if (mandatory(spec) && !fields[field]) problems.push(`${name}.fields.${field} 未映射（必填）`);
    tables[name] = { tableId: t.tableId, viewId: t.viewId, appToken: t.appToken ?? json.appToken, fields };
  }
  if (problems.length) throw new BitableConfigError(problems);
  return { appToken: json.appToken, flowHosts: [...flowHosts], timeZone, tables };
}

export async function readMapping(path) {
  if (!path) throw new BitableConfigError(["未设置 CRM_BITABLE_MAPPING（多维表格映射文件路径）"]);
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new BitableConfigError(["无法读取映射文件 CRM_BITABLE_MAPPING"]);
  }
  try {
    return validateMapping(JSON.parse(text));
  } catch (e) {
    if (e instanceof BitableConfigError) throw e;
    throw new BitableConfigError(["映射文件不是有效 JSON"]);
  }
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

/**
 * @param {{feishu: import("../../types.mjs").FeishuClient, mapping: ReturnType<typeof validateMapping>}} opts
 */
export function createBitableSource({ feishu, mapping }) {
  async function readTable(name) {
    const t = mapping.tables[name];
    const fieldNames = [...new Set(Object.values(t.fields).flatMap((f) => f.columns))];
    const rows = [];
    for await (const record of feishu.bitableRecords(t.appToken, t.tableId, { fieldNames, viewId: t.viewId })) {
      rows.push(record);
      if (rows.length > MAX_ROWS) throw Error(`数据表 ${name} 超过 ${MAX_ROWS} 行`);
    }
    return rows;
  }

  async function load() {
    const names = TABLE_NAMES.filter((n) => mapping.tables[n]);
    const settled = await Promise.allSettled(names.map(readTable));
    const problems = [];
    let transient;
    settled.forEach((s, i) => {
      if (s.status === "fulfilled") return;
      if (CONFIG_CODES.has(s.reason?.code)) problems.push(`数据表 ${names[i]}：飞书错误码 ${s.reason.code}，请核对 appToken、tableId、viewId 和列名`);
      else transient ??= s.reason;
    });
    if (problems.length) throw new BitableConfigError(problems);
    if (transient) throw transient;

    const errors = [];
    const excluded = {};
    const coerced = {};
    const keyByRecordId = {};
    names.forEach((name, i) => {
      const t = mapping.tables[name];
      const keyField = TABLES[name].key;
      keyByRecordId[name] = new Map();
      coerced[name] = [];
      for (const { record_id: recordId, fields } of settled[i].value) {
        const out = { $recordId: recordId };
        const problems = [];
        for (const [field, { column, from, record }] of Object.entries(t.fields)) {
          try {
            const spec = TABLES[name].fields[field];
            if (record) {
              out[field] = coerceRecord(spec, record, fields ?? {});
              continue;
            }
            const raw = fields?.[column];
            out[field] = from
              ? cell[from](raw)
              : spec.type === "list"
                ? cell.list(raw, spec.of)
                : COERCE[spec.type](raw, mapping.timeZone);
            // A mapped checkbox column with no value is unchecked, never "default".
            if (spec.type === "bool" && out[field] === undefined) out[field] = false;
            if (from) out["$" + field] = from;
          } catch (e) {
            if (!(e instanceof CellError)) throw e;
            problems.push({ field, reason: e.message });
          }
        }
        const k = keyOf(name, out);
        const key = k.startsWith("#") ? recordId : k;
        // Links to an excluded row still resolve, so validation reports the
        // dependants as "referenced row excluded" instead of a broken link.
        if (typeof keyField === "string" && key !== recordId) keyByRecordId[name].set(recordId, key);
        if (problems.length) {
          for (const p of problems) errors.push({ table: name, key, ...p });
          excluded[name] = (excluded[name] ?? 0) + 1;
          continue;
        }
        coerced[name].push(out);
      }
    });

    // Person and link cells point at Feishu ids; translate them to stable codes.
    const staffByOpenId = new Map();
    for (const s of coerced.staff ?? []) if (s.openId) staffByOpenId.set(s.openId, s.code);
    const tables = {};
    for (const name of names) {
      tables[name] = [];
      for (const row of coerced[name]) {
        const clean = {};
        let failed = false;
        for (const [field, value] of Object.entries(row)) {
          if (field.startsWith("$")) continue;
          const from = row["$" + field];
          if (!from || value === undefined || field === "openId") {
            clean[field] = value;
            continue;
          }
          const spec = TABLES[name].fields[field];
          const target = field === "assignee" ? "staff" : spec.table;
          const resolved = from === "person" ? staffByOpenId.get(value) : keyByRecordId[target]?.get(value);
          if (resolved === undefined) {
            errors.push({
              table: name,
              key: keyOf(name, row).startsWith("#") ? row.$recordId : keyOf(name, row),
              field,
              reason: from === "person" ? "人员不在员工目录" : "关联记录不存在",
            });
            failed = true;
          } else clean[field] = resolved;
        }
        if (failed) excluded[name] = (excluded[name] ?? 0) + 1;
        else tables[name].push(clean);
      }
    }
    return { flowHosts: mapping.flowHosts, tables, errors, excluded };
  }

  return { name: "bitable", load };
}
