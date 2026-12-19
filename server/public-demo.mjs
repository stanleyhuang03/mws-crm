// Public, fictional release data only. The caller must provide the dedicated
// demo binding and the current build's asset allow-list. No auth tables,
// employee snapshots, filesystem access or Node dependencies are used here.
const createTable = `CREATE TABLE IF NOT EXISTS crm_public_v3 (
  revision TEXT NOT NULL,
  space TEXT NOT NULL CHECK (space IN ('demo', 'test')),
  key TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  PRIMARY KEY (revision, space, key)
) WITHOUT ROWID`;
const read = "SELECT payload FROM crm_public_v3 WHERE revision=? AND space=? AND key=?";
const insert = "INSERT OR IGNORE INTO crm_public_v3 (revision,space,key,payload) VALUES (?,?,?,?)";
const identifier = /^(?:0|[1-9]\d{0,9})$/;
const statuses = new Set(["supplied", "need", "testing", "lead", "hold"]);
const filters = new Set(["customer", "status", "product", "page"]);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function select(db, args) {
  const stmt = db.prepare(read);
  return typeof stmt.bind === "function" ? stmt.bind(...args).first() : stmt.get(...args);
}

async function write(db, sql, args = []) {
  const stmt = db.prepare(sql);
  const result = args.length && typeof stmt.bind === "function"
    ? await stmt.bind(...args).run()
    : await stmt.run(...args);
  if (result?.success === false) throw Error("write failed");
}

export async function loadPublic(db, bundle, space, key) {
  if (space !== "demo" && space !== "test") fail(400, "数据空间无效");
  if (typeof key !== "string" || !/^(?:role-[0-3]|account-(?:0|[1-9]\d{0,9}))$/.test(key))
    fail(400, "查询条件无效");
  const revision = bundle?.revision;
  const files = bundle?.spaces?.[space];
  if (!db?.prepare || !files || typeof revision !== "string" || !/^[a-f0-9]{16}$/i.test(revision))
    fail(503, "演示数据服务未就绪");
  if (!Object.hasOwn(files, key)) fail(404, "数据不存在");

  const args = [revision, space, key];
  try {
    // The warm path is always one indexed lookup. DDL is restricted to
    // initial table creation; an outage must not trigger a file fallback.
    let row;
    try {
      row = await select(db, args);
    } catch (error) {
      if (!/no such table:\s*(?:main\.)?crm_public_v3\b/i.test(String(error?.message))) throw error;
      await write(db, createTable);
    }
    if (!row) {
      const payload = files[key];
      if (typeof payload !== "string") throw Error("missing snapshot");
      // Binding the entire value keeps even a large JSON body outside SQL.
      // A competing request may already have created this immutable row.
      await write(db, insert, [...args, payload]);
      row = await select(db, args);
    }
    if (typeof row?.payload !== "string") throw Error("missing row");
    return row.payload;
  } catch {
    fail(503, "演示数据暂不可用");
  }
}

export function matchPage(record, params) {
  if (!record) fail(404, "客户不存在");
  for (const key of params.keys())
    if (!filters.has(key) || params.getAll(key).length !== 1) fail(400, "查询条件无效");
  const customer = params.get("customer") ?? "";
  const page = params.get("page") ?? "0";
  const product = params.get("product") ?? "";
  const status = params.get("status") ?? "";
  if (!identifier.test(customer) || !identifier.test(page) || Number(page) > 10000 ||
      (status && !statuses.has(status)) ||
      (product && !record.solutions.some((s) => s.id === product))) fail(400, "查询条件无效");

  // Page distinct applications after filtering; links for a single
  // application must stay together. Do not mutate any shared source row.
  const offset = Number(page) * 5;
  const rows = [];
  let total = 0;
  for (const row of record.rows) {
    const links = row.links.filter((edge) =>
      (!status || edge.status === status) && (!product || edge.product === product));
    if (!links.length) continue;
    if (total >= offset && rows.length < 5) rows.push({ ...row, links });
    total++;
  }
  return { customer: record.customer, channel: record.channel, solutions: record.solutions,
    rows, total, offset, demo: true };
}
