// Normalized CRM model keyed by stable source-system codes, plus validation.
// Pure: no I/O. validateDataset() never throws on bad rows; it reports every
// problem as {table, key, field, reason}, excludes the row and counts it.
// Reasons never echo cell values, so reports can be logged safely.
//
// Conventions (read before adding a field):
// - Optional text defaults to "" (the UI treats "" as "nothing recorded").
// - Optional numbers, booleans and dates marked `omit` stay ABSENT when empty:
//   an absent field means "the source cannot supply this" and the UI shows 暂无.
// - `nullable` fields are emitted as null when empty (the UI distinguishes null).
// - Nested records are flat child tables keyed by stable codes; the view-model
//   assembles them. Only single-row groups (settings.features) use `record`.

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
/** Policy gates (types.mjs Features). Missing in master data = off. */
export const FEATURES = ["downstreamNames", "keyContacts", "walletShare", "customerStrategy", "betRanking"];
export const SIGNAL_POLICY = [
  "minOrdersForInterval", "lateRatio", "severeRatio", "stockUpMinRatio", "stockUpCap", "declinePct", "declineWindows", "monthToDateFromDay", "declineOrderSlack",
  "sampleStallDays", "rdReplyDays", "dealerMinAnnualWan", "terminalMinAnnualWan", "visitQuietDays",
];

const f = (type, opts = {}) => ({ type, required: true, ...opts });
const opt = (type, value, opts = {}) => f(type, { required: false, default: value, ...opts });
const code = f("code");
const text = f("text");
const nonNeg = f("number", { min: 0 });
const count = f("int", { min: 0 });
const enumOf = (values, labels, opts = {}) => f("enum", { values, labels, ...opts });
const note = opt("text", "");
const maybe = (type, opts = {}) => opt(type, undefined, { omit: true, ...opts });
const ref = (table, opts = {}) => f("ref", { table, ...opts });

/**
 * key: field (or fields, for composite keys) holding the stable key;
 * null = single-record table. Fields with `only` exist on some engagement
 * types only; `need` lists the types on which they are mandatory.
 */
export const TABLES = {
  settings: {
    key: null,
    fields: {
      asOf: f("date"),
      // The date the shipment data runs to, when the sync job reports it. Absent:
      // the signal rules use the latest shipment date in the load.
      dataThrough: maybe("date"),
      keyAccountWan: nonNeg,
      // Set by management: true only when a prior-year baseline exists in the
      // supplied metrics. Overridden by shipments when that table is present.
      priorYear: opt("bool", false),
      features: f("record", {
        required: false,
        fields: Object.fromEntries(FEATURES.map((k) => [k, opt("bool", false)])),
      }),
      signals: f("record", {
        required: false,
        omit: true,
        fields: Object.fromEntries(SIGNAL_POLICY.map((k) => [k, maybe("number", { min: 0 })])),
      }),
    },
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
    fields: { code, name: text, need: note, reported: opt("bool", true) },
  },
  // Purchase-matrix product families (sales.newFamily[j] etc.); j = order by code.
  families: { key: "code", fields: { code, name: text } },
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
      // Absent or not in the staff table: the customer is kept as unassigned
      // (null) and counted as pending. No rep sees it; a region manager sees it
      // only when the customer row carries that manager's region.
      ownerCode: opt("ref", null, { table: "staff" }),
      // Absent: the owner's region (the pilot base has no customer region).
      regionCode: maybe("ref", { table: "regions" }),
      // Absent: the top product by shipments over the last 12 months.
      productCode: maybe("ref", { table: "products" }),
      // Absent: derived from shipments; otherwise omitted.
      priorYearNetWan: maybe("number", { min: 0 }),
      isNew: opt("bool", false),
      engineerCode: maybe("ref", { table: "staff" }),
      sponsor: opt("text", null),
      mainFamilyCode: maybe("ref", { table: "families" }),
      monthTarget: maybe("number", { min: 0 }),
      quarterTarget: maybe("number", { min: 0 }),
      annualTarget: maybe("number", { min: 0 }),
    },
  },
  customerMetrics: {
    key: "customerCode",
    fields: {
      customerCode: ref("customers"),
      monthNow: nonNeg,
      quarterNow: nonNeg,
      monthPrior: nonNeg,
      quarterPrior: nonNeg,
      ageDays: maybe("int", { min: 0 }),
      intervalDays: maybe("int", { min: 0 }),
      lateDays: maybe("int"),
      guidePrice: maybe("number", { min: 0 }),
      price: maybe("number", { min: 0 }),
    },
  },
  // Customer × family: all families or none (the UI needs complete arrays).
  customerFamilies: {
    key: ["customerCode", "familyCode"],
    fields: {
      customerCode: ref("customers"),
      familyCode: ref("families"),
      isNewFamily: opt("bool", false),
      firstPurchase: opt("bool", false),
      referringTeam: opt("text", null),
      monthNow: nonNeg,
      monthPrior: nonNeg,
      quarterNow: nonNeg,
      quarterPrior: nonNeg,
      // Assessment per period: month (m*) and quarter (q*).
      ...Object.fromEntries(
        ["m", "q"].flatMap((p) => ["State", "Kind", "Evidence", "Action", "App", "Owner"].map((k) => [p + k, note])),
      ),
    },
  },
  customerTasks: {
    key: "customerCode",
    fields: {
      customerCode: ref("customers"),
      reason: note,
      next: note,
      due: f("date"),
      done: opt("bool", false),
      // Absent: the customer's owner.
      assignee: maybe("assignee"),
      priority: opt("bool", false),
      exec: opt("bool", false),
      impact: opt("number", 0, { min: 0 }),
    },
  },
  downstream: {
    key: "code",
    fields: {
      code,
      customerCode: ref("customers"),
      factory: note,
      app: note,
      product: note,
      usage: note,
      status: note,
      action: note,
    },
  },
  dealerPlans: {
    key: "customerCode",
    fields: {
      customerCode: ref("customers"),
      area: note, market: note, focus: note, policy: note, reviewPartner: note,
      priorQuarterTotal: maybe("number", { min: 0 }),
      quarterlyOrders: maybe("list", { of: "number" }),
      activeOutlets: maybe("int", { min: 0 }), launchOutlets: maybe("int", { min: 0 }),
      shopGoal: maybe("int", { min: 0 }), launchGoal: maybe("int", { min: 0 }),
      activeItems: maybe("int", { min: 0 }), restoredItems: maybe("int", { min: 0 }),
      itemGoal: maybe("int", { min: 0 }), restoreGoal: maybe("int", { min: 0 }),
      launchProduct: note,
      firstBuyers: maybe("int", { min: 0 }), repeatBuyers: maybe("int", { min: 0 }), thirdBuyers: maybe("int", { min: 0 }),
      promotionBudget: maybe("number", { min: 0 }), promotionSpend: maybe("number", { min: 0 }),
      visitFactory: note, visitAction: note,
      visitDue: note, coverageDue: note, reviewDue: note,
    },
  },
  dealerGrowth: {
    key: "code",
    fields: {
      code,
      customerCode: ref("customers"),
      source: text,
      planned: maybe("number"),
      credited: maybe("number"),
      action: note,
      due: note,
    },
  },
  terminalPlans: {
    key: "customerCode",
    fields: {
      customerCode: ref("customers"),
      direction: note, focus: note, proposal: note, hypothesis: note, risk: note,
      categoryPurchasesWan: opt("number", null, { min: 0 }),
    },
  },
  terminalContacts: {
    key: "code",
    fields: { code, customerCode: ref("customers"), role: text, topic: note, liaison: note, status: note },
  },
  terminalMilestones: {
    key: "code",
    fields: { code, customerCode: ref("customers"), action: text, owner: note, status: note, due: note },
  },
  engagements: {
    key: "code",
    fields: {
      code,
      // Absent: 1 (经销商开发) for dealers, 3 (终端项目) for terminals.
      type: enumOf([0, 1, 2, 3], ENGAGEMENT_TYPES, { required: false, omit: true }),
      customerCode: ref("customers"),
      prospectName: maybe("text", { only: [1] }),
      productCode: maybe("ref", { table: "products" }),
      stage: f("int", { min: 0, max: 6 }),
      // Absent: days since stageSince.
      age: maybe("int", { min: 0 }),
      stageSince: maybe("date"),
      impact: opt("number", 0, { min: 0 }),
      base: maybe("number", { min: 0 }),
      usage: maybe("number", { min: 0 }),
      cause: note,
      launch: maybe("int", { min: 0 }),
      stores: maybe("int", { min: 0 }),
      app: note,
      due: maybe("date"),
      // Absent: the customer's owner.
      assignee: maybe("assignee"),
      done: opt("bool", false),
      shortName: note,
      norm: opt("number", null, { min: 0, only: [0], need: [0] }),
      sold: opt("number", null, { min: 0, only: [0] }),
      stock: opt("number", null, { min: 0, only: [0] }),
      transit: opt("number", null, { min: 0, only: [0], need: [0] }),
      gap: opt("int", null, { only: [0], need: [0] }),
      interval: opt("int", null, { min: 0, only: [0], need: [0] }),
      elapsed: opt("int", null, { min: 0, only: [0], need: [0] }),
      days: maybe("int", { min: 0, only: [1, 3] }),
      coverageArea: opt("text", "", { only: [1] }),
      // Project milestones: present only once reached, absent (not null) before.
      incrementWan: maybe("number", { min: 0, only: [3] }),
      supportDays: maybe("int", { min: 0, only: [3] }),
      production: maybe("date", { only: [3] }),
      amount: maybe("number", { min: 0, only: [3] }),
      growth: opt("text", "", { only: [3] }),
      source: opt("text", "", { only: [3] }),
      proposer: opt("text", "", { only: [3] }),
      proactive: maybe("bool", { only: [3] }),
      adopted: maybe("bool", { only: [3] }),
      failure: opt("text", "", { only: [3] }),
      followUpFlow: opt("text", "", { only: [3] }),
    },
  },
  // At most one per existing-dealer stock case; none = explicit null.
  dealerBets: {
    key: "engagementCode",
    fields: {
      engagementCode: ref("engagements"),
      name: text,
      proof: note,
      gain: maybe("number", { min: 0 }),
      days: maybe("number", { min: 0 }),
      next: note,
      due: note,
    },
  },
  caseTasks: {
    key: "code",
    fields: {
      code,
      engagementCode: ref("engagements"),
      // The case's own task: shown with the case id. At most one per case.
      primary: opt("bool", false),
      due: f("date"),
      bucket: f("int", { min: 0, max: 2 }),
      title: text,
      assignee: note,
      flow: note,
      next: note,
    },
  },
  samples: {
    key: "code",
    fields: {
      code,
      customerCode: ref("customers"),
      // Actual assignee only. Leave unset until the assignment source is verified.
      engineerCode: maybe("ref", { table: "staff" }),
      productCode: maybe("ref", { table: "products" }),
      date: f("date"),
      group: f("int", { min: 0, max: 4 }),
      won: opt("bool", false),
      days: maybe("int", { min: 0 }),
      hours: maybe("number", { min: 0 }),
      impact: opt("number", 0, { min: 0 }),
      reason: note,
      next: note,
      due: maybe("date"),
      done: opt("bool", false),
      sampleNumber: maybe("int", { min: 0 }),
      focusCategory: note,
      firstOrderDate: opt("date", null),
      repeatOrderDate: opt("date", null),
      firstShipment: maybe("number", { min: 0 }),
      repeatShipment: maybe("number", { min: 0 }),
    },
  },
  catalogLinks: {
    key: "code",
    fields: {
      code,
      customerCode: ref("customers"),
      subject: note,
      finishedProduct: text,
      productCode: ref("products"),
      status: enumOf(Object.keys(LINK_STATUS), Object.values(LINK_STATUS)),
      basis: note,
      question: note,
      next: note,
      source: note,
      branch: opt("bool", false),
    },
  },
  // Order trend series computed by the sync job for each selectable scope.
  trendSeries: {
    key: "code",
    fields: { code, customerCodes: f("list", { of: "code" }) },
  },
  trendPoints: {
    key: ["seriesCode", "period", "offset"],
    fields: {
      seriesCode: ref("trendSeries"),
      period: enumOf([0, 1], ["月", "季"]),
      offset: f("int", { min: 1, max: 92 }),
      now: f("number"),
      old: f("number"),
    },
  },
  // 拜访记录 the rep filed through the 飞书 form (a system record: one row per
  // submitted form). Read by the signal rules only, to quieten a card that has
  // been followed up; never sent to the browser.
  visits: {
    key: "code",
    fields: { code, customerCode: ref("customers"), date: f("date") },
  },
  // 金蝶出库 aggregated per customer × product × month, net of returns, 千元.
  shipments: {
    key: ["customerCode", "productCode", "month"],
    fields: {
      customerCode: ref("customers"),
      productCode: ref("products"),
      month: f("month"),
      amount: f("number"),
      orders: count,
      lastOrderDate: maybe("date"),
    },
  },
};
export const TABLE_NAMES = Object.keys(TABLES);
// Absent tables are treated as empty (shipments: absent = not used at all).
export const OPTIONAL_TABLES = new Set(
  TABLE_NAMES.filter((t) => !["settings", "regions", "staff", "products", "customers"].includes(t)),
);

// Codes may be option texts (e.g. a region 华东), so letters are Unicode.
const CODE = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_TEXT = 2000;

export function isDate(value) {
  const m = typeof value === "string" && DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

const empty = (v) => v === undefined || v === null || v === "";

// Returns [value] or [undefined, reason, field-suffix].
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
    case "month":
      return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? [value] : [undefined, "月份应为 YYYY-MM"];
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
    case "list": {
      if (!Array.isArray(value)) return [undefined, "应为列表"];
      const out = [];
      for (const [i, item] of value.entries()) {
        const [v, reason] = check({ type: spec.of }, item, ctx);
        if (reason) return [undefined, reason, `[${i}]`];
        out.push(v);
      }
      return [out];
    }
    case "record": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return [undefined, "应为记录"];
      const { out, errors } = validateFields(spec.fields, value, ctx);
      return errors.length ? [undefined, errors[0].reason, "." + errors[0].field] : [out];
    }
    default:
      throw TypeError("unknown field type " + spec.type);
  }
}

function validateFields(fields, raw, ctx, type) {
  const errors = [];
  const out = {};
  for (const [name, spec] of Object.entries(fields)) {
    if (spec.only && type !== undefined && !spec.only.includes(type)) continue;
    const value = raw[name];
    if (empty(value)) {
      const needed = spec.need ? type !== undefined && spec.need.includes(type) : spec.required;
      if (needed) errors.push({ field: name, reason: "必填" });
      else if (spec.type === "record" && !spec.omit) out[name] = validateFields(spec.fields, {}, ctx).out;
      else if (!spec.omit) out[name] = spec.default ?? null;
      continue;
    }
    const [v, reason, suffix = ""] = check(spec, value, ctx);
    if (reason) errors.push({ field: name + suffix, reason });
    else out[name] = v;
  }
  return { out, errors };
}

/** Shape-validates one record. Unknown properties are dropped. */
export function validateRecord(table, raw, ctx = { flowHosts: [] }) {
  const { fields } = TABLES[table];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { errors: [{ field: "*", reason: "记录格式无效" }] };
  const type = table === "engagements" ? check(fields.type, raw.type, ctx)[0] : undefined;
  const { out, errors } = validateFields(fields, raw, ctx, type);
  return errors.length ? { errors } : { value: out };
}

function daysBetween(from, to) {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000);
}

// Engagements without a type take it from the customer: terminals → 3
// (终端项目); dealers → 1 (经销商开发) only while the dealer has never been
// shipped to. A dealer with shipment history is not a new dealer, so its
// opportunity is a project (3). Done on the raw rows because the type decides
// which fields the row must carry.
function withDefaults(tables) {
  const rows = tables.engagements;
  if (!Array.isArray(rows) || !rows.some((e) => e && empty(e.type))) return tables;
  const channels = new Map();
  for (const c of Array.isArray(tables.customers) ? tables.customers : []) {
    if (c && typeof c.code === "string") channels.set(c.code.trim(), check(TABLES.customers.fields.channel, c.channel)[0]);
  }
  const buyers = new Set();
  for (const s of Array.isArray(tables.shipments) ? tables.shipments : [])
    if (s && typeof s.customerCode === "string" && s.amount > 0) buyers.add(s.customerCode.trim());
  const engagements = rows.map((e) => {
    if (!e || typeof e !== "object" || !empty(e.type)) return e;
    const ch = typeof e.customerCode === "string" ? channels.get(e.customerCode.trim()) : undefined;
    return ch === undefined ? e : { ...e, type: ch === 1 && !buyers.has(e.customerCode.trim()) ? 1 : 3 };
  });
  return { ...tables, engagements };
}

/** Stable key of a record as one string ("a/b" for composite keys). */
export function keyOf(table, record, index = 0) {
  const k = TABLES[table].key;
  if (!k || !record) return "#" + (index + 1);
  const parts = (Array.isArray(k) ? k : [k]).map((f) => record[f]);
  return parts.every((v) => (typeof v === "string" && v) || typeof v === "number") ? parts.join("/") : "#" + (index + 1);
}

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

  const tables = withDefaults(raw.tables ?? {});
  for (const table of TABLE_NAMES) {
    const rows = tables[table];
    const pre = raw.excluded?.[table] ?? 0;
    // Pending: rows that are not corrupt but wait for someone (prospects set
    // aside by the source, customers without a known owner).
    const waiting = raw.pending?.[table] ?? 0;
    counts[table] = { loaded: pre + waiting, valid: 0, excluded: pre, pending: waiting };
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
    if (TABLES[table].key) {
      const seen = new Map();
      for (const r of ok) seen.set(keyOf(table, r), (seen.get(keyOf(table, r)) ?? 0) + 1);
      const keyField = [TABLES[table].key].flat().join("/");
      valid[table] = ok.filter((r) => {
        if (seen.get(keyOf(table, r)) === 1) return true;
        fail(table, keyOf(table, r), keyField, "编码重复");
        return false;
      });
    } else valid[table] = ok;
  }

  const keep = (table, predicate) => {
    valid[table] = valid[table].filter((r) => {
      const problem = predicate(r);
      if (!problem) return true;
      fail(table, keyOf(table, r), problem[0], problem[1]);
      return false;
    });
  };
  const index = (table) => new Map(valid[table].map((r) => [r[TABLES[table].key], r]));

  let fatal = false;
  if (valid.settings.length !== 1) {
    fatal = true;
    errors.push({ table: "settings", key: "*", field: "*", reason: "必须恰好有一条有效设置记录" });
  }
  const settings = valid.settings[0];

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
  const families = index("families");
  const reported = (codeValue) =>
    !products.has(codeValue)
      ? "产品不存在"
      : products.get(codeValue).reported
        ? null
        : "产品未纳入经营汇总";

  // The pilot base has no customer region: a customer belongs to its owner's region.
  // A customer whose owner is missing (a leaver's row was removed, or the cell
  // is empty) is kept as unassigned rather than excluded: one leaver must not
  // look like a broken sync. Region comes from the owner, so without its own
  // region the customer has none and only the full-scope role sees it. A
  // customer row that carries a region stays in that region and its manager
  // still sees it (owner decision pending: see the PR text).
  valid.customers = valid.customers.map((c) => {
    if (staff.has(c.ownerCode)) return c.regionCode !== undefined ? c : { ...c, regionCode: staff.get(c.ownerCode).regionCode ?? undefined };
    errors.push({ table: "customers", key: c.code, field: "ownerCode", reason: "负责人不存在，按未分配保留" });
    counts.customers.pending++;
    return { ...c, ownerCode: null, regionCode: c.regionCode ?? null };
  });
  keep("customers", (c) => {
    if (staff.get(c.ownerCode)?.engineer) return ["ownerCode", "负责人不能是应用工程师"];
    if (c.regionCode === undefined) return ["regionCode", "客户与负责人都没有区域"];
    if (c.regionCode !== null && !regions.has(c.regionCode)) return ["regionCode", "区域不存在"];
    const p = c.productCode === undefined ? null : reported(c.productCode);
    if (p) return ["productCode", p];
    if (c.engineerCode !== undefined && !staff.get(c.engineerCode)?.engineer) return ["engineerCode", "应用工程师不存在"];
    if (c.mainFamilyCode !== undefined && !families.has(c.mainFamilyCode)) return ["mainFamilyCode", "产品族不存在"];
    return null;
  });
  let customers = index("customers");
  const known = (c) => (customers.has(c) ? null : ["customerCode", "客户不存在或已排除"]);
  keep("customerMetrics", (m) => known(m.customerCode));
  const metrics = index("customerMetrics");
  // With shipments, period metrics are derived (shipments.mjs); without, they must be supplied.
  const hasShipments = Array.isArray(tables.shipments);
  if (!hasShipments) keep("customers", (c) => (metrics.has(c.code) ? null : ["customerMetrics", "缺少期间指标"]));
  customers = index("customers");
  const dealer = (c) => known(c) ?? (customers.get(c).channel === 1 ? null : ["customerCode", "仅适用于经销商"]);
  const terminal = (c) => known(c) ?? (customers.get(c).channel !== 1 ? null : ["customerCode", "仅适用于终端客户"]);

  // null: follows the customer's owner, and that customer is unassigned.
  const assignee = (a) => a === null || ASSIGNEE_ROLES.includes(a) || staff.has(a);
  valid.customerTasks = valid.customerTasks.map((t) =>
    t.assignee !== undefined || !customers.has(t.customerCode) ? t : { ...t, assignee: customers.get(t.customerCode).ownerCode },
  );
  keep("customerTasks", (t) => known(t.customerCode) ?? (assignee(t.assignee) ? null : ["assignee", "负责人不存在"]));
  keep("customerFamilies", (r) => known(r.customerCode) ?? (families.has(r.familyCode) ? null : ["familyCode", "产品族不存在"]));
  // Arrays indexed by family must be complete; a partial set is dropped whole.
  const perCustomer = Map.groupBy(valid.customerFamilies, (r) => r.customerCode);
  keep("customerFamilies", (r) =>
    perCustomer.get(r.customerCode).length === families.size ? null : ["familyCode", "该客户的产品族数据不完整"],
  );
  keep("downstream", (r) => dealer(r.customerCode));
  keep("dealerPlans", (r) => dealer(r.customerCode));
  keep("dealerGrowth", (r) => dealer(r.customerCode));
  keep("terminalPlans", (r) => terminal(r.customerCode));
  keep("terminalContacts", (r) => terminal(r.customerCode));
  keep("terminalMilestones", (r) => terminal(r.customerCode));
  keep("visits", (v) => known(v.customerCode));

  const asOf = valid.settings[0]?.asOf;
  // Defaults for rows from bases that do not record them: the customer's owner
  // follows up; age counts from the last stage change.
  valid.engagements = valid.engagements.map((e) => {
    const c = customers.get(e.customerCode);
    if (!c) return e;
    const out = { ...e };
    if (out.assignee === undefined) out.assignee = c.ownerCode;
    if (out.age === undefined && out.stageSince && asOf) out.age = Math.max(0, daysBetween(out.stageSince, asOf));
    return out;
  });
  keep("engagements", (e) => {
    const k = known(e.customerCode);
    if (k) return k;
    if (e.type === undefined) return ["type", "无法确定跟进类型"];
    const p = e.productCode === undefined ? null : reported(e.productCode);
    if (p) return ["productCode", p];
    return assignee(e.assignee) ? null : ["assignee", "负责人不存在"];
  });
  const engagements = index("engagements");
  keep("dealerBets", (b) =>
    engagements.get(b.engagementCode)?.type === 0 ? null : ["engagementCode", "须关联经销商存量跟进"],
  );
  const primaries = new Set();
  keep("caseTasks", (t) => {
    if (!engagements.has(t.engagementCode)) return ["engagementCode", "跟进记录不存在或已排除"];
    if (!t.primary) return null;
    if (primaries.has(t.engagementCode)) return ["primary", "同一跟进只能有一个主任务"];
    primaries.add(t.engagementCode);
    return null;
  });
  keep("samples", (s) => {
    const k = known(s.customerCode);
    if (k) return k;
    if (s.engineerCode !== undefined && !staff.has(s.engineerCode)) return ["engineerCode", "人员不存在"];
    const p = s.productCode === undefined ? null : reported(s.productCode);
    return p ? ["productCode", p] : null;
  });
  const pairs = new Set();
  keep("catalogLinks", (l) => {
    const k = known(l.customerCode);
    if (k) return k;
    if (!products.has(l.productCode)) return ["productCode", "产品不存在"];
    const pair = [l.customerCode, l.subject, l.finishedProduct, l.productCode].join("\u0000");
    if (pairs.has(pair)) return ["productCode", "同一成品与产品的关联重复"];
    pairs.add(pair);
    return null;
  });
  keep("trendSeries", (s) =>
    s.customerCodes.length && s.customerCodes.every((c) => customers.has(c)) ? null : ["customerCodes", "客户不存在或已排除"],
  );
  const series = index("trendSeries");
  keep("trendPoints", (p) => (series.has(p.seriesCode) ? null : ["seriesCode", "趋势序列不存在或已排除"]));
  const asOfMonth = settings?.asOf.slice(0, 7);
  keep("shipments", (s) => {
    const k = known(s.customerCode);
    if (k) return k;
    if (!products.has(s.productCode)) return ["productCode", "产品不存在"];
    return asOfMonth && s.month > asOfMonth ? ["month", "月份晚于数据日期"] : null;
  });

  for (const table of TABLE_NAMES) counts[table].valid = valid[table].length;
  const features = Object.fromEntries(FEATURES.map((k) => [k, settings?.features?.[k] === true]));
  return {
    fatal,
    errors,
    counts,
    dataset: {
      asOf: settings?.asOf ?? null,
      ...(settings?.dataThrough && { dataThrough: settings.dataThrough }),
      policy: {
        keyAccountWan: settings?.keyAccountWan ?? 0,
        ...(settings?.signals && { signals: settings.signals }),
      },
      features,
      dataQuality: { priorYear: settings?.priorYear === true },
      tenantKeys: [...(raw.tenantKeys ?? [])],
      flowHosts,
      ...Object.fromEntries(TABLE_NAMES.filter((t) => t !== "settings").map((t) => [t, valid[t]])),
      // null = the source does not supply shipments; [] = supplied but empty.
      shipments: hasShipments ? valid.shipments : null,
    },
  };
}
