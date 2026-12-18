// Normalized CRM model keyed by stable source-system codes, plus validation.
// Pure: no I/O. validateDataset() never throws on bad rows; it reports every
// problem as {table, key, field, reason}, excludes the row and counts it.
// Reasons never echo cell values, so reports can be logged safely.

export const ROLES = ["一线业务", "大区经理", "项目负责人", "研发总监"];
// Index 0 is the "all channels" filter of the UI, not a real channel.
export const CHANNELS = ["全部渠道", "经销商", "工业终端", "餐饮终端"];
export const ENGAGEMENT_TYPES = ["经销商存量", "经销商开发", "终端存量", "终端项目"];
export const LINK_STATUS = {
  supplied: "已供货",
  need: "需求已确认",
  testing: "验证中",
  lead: "待核实",
  hold: "暂不推进",
};
export const FLOW_KINDS = { form: "表单", approval: "审批", task: "任务" };
// Task assignees are a staff code or one of these role queues (the UI routes
// on the literal labels).
export const ASSIGNEE_ROLES = ["区域经理", "项目负责人"];

const f = (type, opts = {}) => ({ type, required: true, ...opts });
const opt = (type, value, opts = {}) => f(type, { required: false, default: value, ...opts });
const code = f("code");
const text = f("text");
const nonNeg = f("number", { min: 0 });
const count = f("int", { min: 0 });
const enumOf = (values, labels, opts = {}) => f("enum", { values, labels, ...opts });

/**
 * key: field holding the stable key (null = single-record table).
 * Fields with `only` exist on some engagement types only; `need` lists the
 * types on which they are mandatory; `omit` fields stay absent when empty.
 */
export const TABLES = {
  settings: {
    key: null,
    fields: { asOf: f("date"), keyAccountWan: nonNeg },
  },
  regions: { key: "code", fields: { code, name: text } },
  staff: {
    key: "code",
    fields: {
      code,
      name: text,
      openId: opt("text", null),
      role: enumOf([0, 1, 2, 3], ROLES, { required: false, default: null }),
      regionCode: opt("ref", null, { table: "regions" }),
      monthlyTarget: opt("number", 0, { min: 0 }),
      active: opt("bool", true),
      engineer: opt("bool", false),
    },
  },
  products: {
    key: "code",
    fields: { code, name: text, need: opt("text", ""), reported: opt("bool", true) },
  },
  flows: {
    key: "name",
    fields: {
      name: text,
      url: f("url"),
      kind: enumOf(Object.keys(FLOW_KINDS), Object.values(FLOW_KINDS)),
    },
  },
  customers: {
    key: "code",
    fields: {
      code,
      name: text,
      channel: enumOf([1, 2, 3], CHANNELS.slice(1)),
      ownerCode: f("ref", { table: "staff" }),
      regionCode: f("ref", { table: "regions" }),
      productCode: f("ref", { table: "products" }),
      priorYearNetWan: nonNeg,
      isNew: opt("bool", false),
    },
  },
  customerMetrics: {
    key: "customerCode",
    fields: {
      customerCode: f("ref", { table: "customers" }),
      monthNow: nonNeg,
      quarterNow: nonNeg,
      monthPrior: nonNeg,
      quarterPrior: nonNeg,
      ageDays: count,
      intervalDays: count,
      lateDays: f("int"),
      guidePrice: nonNeg,
      price: nonNeg,
    },
  },
  customerTasks: {
    key: "customerCode",
    fields: {
      customerCode: f("ref", { table: "customers" }),
      reason: opt("text", ""),
      next: opt("text", ""),
      due: f("date"),
      done: opt("bool", false),
      assignee: f("assignee"),
      priority: opt("bool", false),
      exec: opt("bool", false),
      impact: opt("number", 0, { min: 0 }),
    },
  },
  engagements: {
    key: "code",
    fields: {
      code,
      type: enumOf([0, 1, 2, 3], ENGAGEMENT_TYPES),
      customerCode: f("ref", { table: "customers" }),
      prospectName: opt("text", null, { only: [1], need: [1] }),
      productCode: f("ref", { table: "products" }),
      stage: f("int", { min: 0, max: 6 }),
      age: count,
      impact: opt("number", 0, { min: 0 }),
      base: nonNeg,
      usage: nonNeg,
      cause: opt("text", ""),
      launch: count,
      stores: count,
      app: opt("text", ""),
      due: f("date"),
      assignee: f("assignee"),
      done: opt("bool", false),
      norm: opt("number", null, { min: 0, only: [0], need: [0] }),
      sold: opt("number", null, { min: 0, only: [0], nullable: true }),
      stock: opt("number", null, { min: 0, only: [0], nullable: true }),
      transit: opt("number", null, { min: 0, only: [0], need: [0] }),
      gap: opt("int", null, { only: [0], need: [0] }),
      interval: opt("int", null, { min: 0, only: [0], need: [0] }),
      elapsed: opt("int", null, { min: 0, only: [0], need: [0] }),
      days: opt("int", null, { min: 0, only: [1, 3], need: [1, 3] }),
      // Project milestones: present only once reached, absent (not null) before.
      incrementWan: opt("number", undefined, { min: 0, only: [3], omit: true }),
      supportDays: opt("int", undefined, { min: 0, only: [3], omit: true }),
      production: opt("date", undefined, { only: [3], omit: true }),
      amount: opt("number", undefined, { min: 0, only: [3], omit: true }),
    },
  },
  samples: {
    key: "code",
    fields: {
      code,
      customerCode: f("ref", { table: "customers" }),
      engineerCode: f("ref", { table: "staff" }),
      productCode: f("ref", { table: "products" }),
      date: f("date"),
      group: f("int", { min: 0, max: 4 }),
      won: opt("bool", false),
      days: count,
      hours: nonNeg,
      impact: opt("number", 0, { min: 0 }),
      reason: opt("text", ""),
      next: opt("text", ""),
      due: f("date"),
      done: opt("bool", false),
    },
  },
  catalogLinks: {
    key: "code",
    fields: {
      code,
      customerCode: f("ref", { table: "customers" }),
      subject: opt("text", ""),
      finishedProduct: text,
      productCode: f("ref", { table: "products" }),
      status: enumOf(Object.keys(LINK_STATUS), Object.values(LINK_STATUS)),
      basis: opt("text", ""),
      question: opt("text", ""),
      next: opt("text", ""),
      source: opt("text", ""),
      branch: opt("bool", false),
    },
  },
};
export const TABLE_NAMES = Object.keys(TABLES);
// Absent tables are treated as empty; every other table must be supplied.
export const OPTIONAL_TABLES = new Set(["flows", "customerTasks", "catalogLinks"]);

const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_TEXT = 2000;

export function isDate(value) {
  const m = typeof value === "string" && DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

const empty = (v) => v === undefined || v === null || v === "";

// Returns [value] or [undefined, reason].
function check(spec, value, ctx) {
  switch (spec.type) {
    case "code":
    case "ref":
      return typeof value === "string" && CODE.test(value.trim())
        ? [value.trim()]
        : [undefined, "编码格式无效"];
    case "assignee":
      if (typeof value !== "string") return [undefined, "应为员工编码或岗位"];
      return ASSIGNEE_ROLES.includes(value.trim()) || CODE.test(value.trim())
        ? [value.trim()]
        : [undefined, "应为员工编码或岗位"];
    case "text":
      if (typeof value !== "string") return [undefined, "应为文本"];
      if (value.length > MAX_TEXT) return [undefined, "文本过长"];
      return [value.trim()];
    case "number":
    case "int": {
      if (typeof value !== "number" || !Number.isFinite(value)) return [undefined, "应为数字"];
      if (spec.type === "int" && !Number.isInteger(value)) return [undefined, "应为整数"];
      if (spec.min !== undefined && value < spec.min) return [undefined, "不能小于 " + spec.min];
      if (spec.max !== undefined && value > spec.max) return [undefined, "不能大于 " + spec.max];
      return [value];
    }
    case "bool":
      return typeof value === "boolean" ? [value] : [undefined, "应为是/否"];
    case "date":
      return isDate(value) ? [value] : [undefined, "日期应为 YYYY-MM-DD"];
    case "url": {
      let url;
      try {
        url = new URL(value);
      } catch {
        return [undefined, "网址无效"];
      }
      if (url.protocol !== "https:" || url.username || url.password) return [undefined, "只允许 https 网址"];
      if (!ctx.flowHosts.includes(url.hostname)) return [undefined, "网址域名不在 flowHosts 白名单"];
      return [url.href];
    }
    case "enum": {
      const v = typeof value === "string" ? value.trim() : value;
      if (spec.values.includes(v)) return [v];
      const i = spec.labels.indexOf(v);
      if (i >= 0) return [spec.values[i]];
      // Integer codes may arrive as text from spreadsheets.
      if (typeof v === "string" && /^\d+$/.test(v) && spec.values.includes(+v)) return [+v];
      return [undefined, "取值不在允许范围"];
    }
    default:
      throw TypeError("unknown field type " + spec.type);
  }
}

/** Shape-validates one record. Unknown properties are dropped. */
export function validateRecord(table, raw, ctx = { flowHosts: [] }) {
  const { fields } = TABLES[table];
  const errors = [];
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { errors: [{ field: "*", reason: "记录格式无效" }] };
  const type = table === "engagements" ? check(fields.type, raw.type, ctx)[0] : undefined;
  for (const [name, spec] of Object.entries(fields)) {
    if (spec.only && type !== undefined && !spec.only.includes(type)) continue;
    const value = raw[name];
    if (empty(value)) {
      const needed = spec.need ? type !== undefined && spec.need.includes(type) : spec.required;
      if (needed) errors.push({ field: name, reason: "必填" });
      else if (!spec.omit) out[name] = spec.default ?? null;
      continue;
    }
    const [v, reason] = check(spec, value, ctx);
    if (reason) errors.push({ field: name, reason });
    else out[name] = v;
  }
  return errors.length ? { errors } : { value: out };
}

const keyOf = (table, record, index) => {
  const k = TABLES[table].key;
  const v = k && record && record[k];
  return typeof v === "string" && v ? v.trim() : "#" + (index + 1);
};

/**
 * @param {{tables: Record<string, object[]>, flowHosts?: string[], tenantKeys?: string[],
 *          errors?: object[], excluded?: Record<string, number>}} raw
 * @returns {{dataset: object, errors: object[], counts: Record<string,{loaded:number, valid:number, excluded:number}>, fatal: boolean}}
 */
export function validateDataset(raw) {
  const errors = [...(raw.errors ?? [])];
  const counts = {};
  const flowHosts = [...new Set((raw.flowHosts ?? []).filter((h) => typeof h === "string" && h))];
  const ctx = { flowHosts };
  const valid = {};
  const fail = (table, key, field, reason) => {
    errors.push({ table, key, field, reason });
    counts[table].excluded++;
  };

  for (const table of TABLE_NAMES) {
    const rows = raw.tables?.[table];
    const pre = raw.excluded?.[table] ?? 0;
    counts[table] = { loaded: pre, valid: 0, excluded: pre };
    if (!Array.isArray(rows)) {
      if (!OPTIONAL_TABLES.has(table)) errors.push({ table, key: "*", field: "*", reason: "缺少数据表" });
      valid[table] = [];
      continue;
    }
    counts[table].loaded += rows.length;
    const ok = [];
    rows.forEach((row, i) => {
      const { value, errors: errs } = validateRecord(table, row, ctx);
      if (errs) {
        for (const e of errs) errors.push({ table, key: keyOf(table, row, i), ...e });
        counts[table].excluded++;
      } else ok.push(value);
    });
    // Ambiguous keys are excluded entirely rather than picking a winner.
    const k = TABLES[table].key;
    if (k) {
      const seen = new Map();
      for (const r of ok) seen.set(r[k], (seen.get(r[k]) ?? 0) + 1);
      valid[table] = ok.filter((r) => {
        if (seen.get(r[k]) === 1) return true;
        fail(table, r[k], k, "编码重复");
        return false;
      });
    } else valid[table] = ok;
  }

  const keep = (table, predicate) => {
    valid[table] = valid[table].filter((r) => {
      const problem = predicate(r);
      if (!problem) return true;
      fail(table, keyOf(table, r, 0), problem[0], problem[1]);
      return false;
    });
  };
  const index = (table) => new Map(valid[table].map((r) => [r[TABLES[table].key], r]));

  let fatal = false;
  if (valid.settings.length !== 1) {
    fatal = true;
    errors.push({ table: "settings", key: "*", field: "*", reason: "必须恰好有一条有效设置记录" });
  }

  const regions = index("regions");
  keep("staff", (s) =>
    s.regionCode !== null && !regions.has(s.regionCode)
      ? ["regionCode", "区域不存在"]
      : (s.role === 0 || s.role === 1) && s.regionCode === null
        ? ["regionCode", "一线业务和大区经理必须有区域"]
        : null,
  );
  // A shared login would make two people indistinguishable: disable login for
  // both instead of excluding their records (their customers stay valid).
  const logins = new Map();
  for (const s of valid.staff) if (s.openId) logins.set(s.openId, (logins.get(s.openId) ?? 0) + 1);
  valid.staff = valid.staff.map((s) => {
    if (!s.openId || logins.get(s.openId) === 1) return s;
    errors.push({ table: "staff", key: s.code, field: "openId", reason: "登录身份重复，已停用登录" });
    return { ...s, openId: null };
  });
  const staff = index("staff");
  const products = index("products");
  const reported = (codeValue) =>
    !products.has(codeValue)
      ? "产品不存在"
      : products.get(codeValue).reported
        ? null
        : "产品未纳入经营汇总";

  keep("customers", (c) => {
    const owner = staff.get(c.ownerCode);
    if (!owner) return ["ownerCode", "负责人不存在"];
    if (owner.role !== 0 || owner.engineer) return ["ownerCode", "负责人不是一线业务"];
    if (!regions.has(c.regionCode)) return ["regionCode", "区域不存在"];
    const p = reported(c.productCode);
    return p ? ["productCode", p] : null;
  });
  let customers = index("customers");
  keep("customerMetrics", (m) => (customers.has(m.customerCode) ? null : ["customerCode", "客户不存在或已排除"]));
  const metrics = index("customerMetrics");
  keep("customers", (c) => (metrics.has(c.code) ? null : ["customerMetrics", "缺少期间指标"]));
  customers = index("customers");

  const assignee = (a) => ASSIGNEE_ROLES.includes(a) || staff.has(a);
  keep("customerTasks", (t) =>
    !customers.has(t.customerCode)
      ? ["customerCode", "客户不存在或已排除"]
      : assignee(t.assignee)
        ? null
        : ["assignee", "负责人不存在"],
  );
  keep("engagements", (e) => {
    if (!customers.has(e.customerCode)) return ["customerCode", "客户不存在或已排除"];
    const p = reported(e.productCode);
    if (p) return ["productCode", p];
    return assignee(e.assignee) ? null : ["assignee", "负责人不存在"];
  });
  keep("samples", (s) => {
    if (!customers.has(s.customerCode)) return ["customerCode", "客户不存在或已排除"];
    if (!staff.get(s.engineerCode)?.engineer) return ["engineerCode", "应用工程师不存在"];
    const p = reported(s.productCode);
    return p ? ["productCode", p] : null;
  });
  const pairs = new Set();
  keep("catalogLinks", (l) => {
    if (!customers.has(l.customerCode)) return ["customerCode", "客户不存在或已排除"];
    if (!products.has(l.productCode)) return ["productCode", "产品不存在"];
    const pair = [l.customerCode, l.subject, l.finishedProduct, l.productCode].join("\u0000");
    if (pairs.has(pair)) return ["productCode", "同一成品与产品的关联重复"];
    pairs.add(pair);
    return null;
  });

  for (const table of TABLE_NAMES) counts[table].valid = valid[table].length;
  const settings = valid.settings[0];
  return {
    fatal,
    errors,
    counts,
    dataset: {
      asOf: settings?.asOf ?? null,
      policy: { keyAccountWan: settings?.keyAccountWan ?? 0 },
      tenantKeys: [...(raw.tenantKeys ?? [])],
      flowHosts,
      ...Object.fromEntries(TABLE_NAMES.filter((t) => t !== "settings").map((t) => [t, valid[t]])),
    },
  };
}
