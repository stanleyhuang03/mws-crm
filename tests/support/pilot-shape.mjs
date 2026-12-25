// Test support: a synthetic dataset cut down to what the pilot base supplies
// (staff, customers, products, monthly shipments, opportunities, samples and
// customer follow-ups), and a headless renderer for the built front end.
// Everything here is invented data from the seeded synthetic source.
import { runInNewContext } from "node:vm";
import { assemble as buildApp } from "../../scripts/build.mjs";
import { createSyntheticSource, SYNTHETIC_TENANT } from "../../server/data/sources/synthetic.mjs";
import { createDataService } from "../../server/data/service.mjs";

const ABSENT_TABLES = [
  "caseTasks", "catalogLinks", "customerFamilies", "families", "trendSeries", "trendPoints", "dealerPlans",
  "dealerGrowth", "terminalPlans", "terminalContacts", "terminalMilestones", "downstream", "dealerBets",
  "customerMetrics",
];
const drop = (row, fields) => { for (const f of fields) delete row[f]; };

/** Synthetic tables reduced to the pilot's shape. `months` of shipment history are kept. */
export function pilotTables(tables, { months = 5 } = {}) {
  const t = structuredClone(tables);
  for (const name of ABSENT_TABLES) delete t[name];
  const asOf = t.settings[0].asOf;
  const first = new Date(Date.UTC(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)) - months, 1)).toISOString().slice(0, 7);
  t.shipments = t.shipments.filter((s) => s.month >= first);
  t.settings[0].features = Object.fromEntries(Object.keys(t.settings[0].features ?? {}).map((k) => [k, false]));
  for (const c of t.customers) drop(c, ["mainFamilyCode", "monthTarget", "quarterTarget", "annualTarget", "engineerCode", "sponsor"]);
  // 商机记录 only yields 经销商开发 (1) and 终端项目 (3); nothing is self-reported.
  t.engagements = t.engagements.filter((e) => e.type === 1 || e.type === 3);
  for (const e of t.engagements) drop(e, ["days", "production", "incrementWan", "supportDays", "amount", "launch", "stores"]);
  for (const s of t.samples) drop(s, ["hours", "firstShipment", "repeatShipment", "firstOrderDate", "repeatOrderDate", "engineerCode"]);
  return t;
}

/** { service, tables } for a pilot-shaped book; `shape: false` keeps the full synthetic book. */
export async function pilotService({ customers = 80, months = 5, seed = 3, shape = true, env = {} } = {}) {
  const base = createSyntheticSource({
    env: { CRM_ALLOW_FIXTURE: "1", CRM_SYNTHETIC_SEED: String(seed), CRM_SYNTHETIC_CUSTOMERS: String(customers), CRM_SYNTHETIC_MONTHS: "36" },
  });
  const raw = await base.load();
  const tables = shape ? pilotTables(raw.tables, { months }) : raw.tables;
  const service = await createDataService({
    source: { name: "synthetic", load: async () => ({ ...raw, tables }) }, env,
  });
  const principalOf = (role, pick = (rows) => rows[0]) => {
    const who = pick(tables.staff.filter((s) => s.role === role && s.openId && s.active !== false));
    return service.principal({ openId: who.openId, tenantKey: SYNTHETIC_TENANT });
  };
  return { service, tables, principalOf };
}

let built;
/** Boots the built front end on a staff snapshot; returns { app, html() }. */
export async function renderStaff(snapshot) {
  built ??= await buildApp();
  const json = JSON.stringify(snapshot);
  const root = {
    dataset: { view: "staff" },
    addEventListener() {},
    querySelector: () => null,
    getBoundingClientRect: () => ({ top: 0 }),
    setAttribute() {},
    removeAttribute() {},
  };
  const env = {
    document: { getElementById: () => root },
    URL,
    location: { hash: "", origin: "http://localhost" },
    history: { replaceState() {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => JSON.parse(json) }),
  };
  runInNewContext(
    built.replace(
      "boot().catch",
      "globalThis.ready=boot().then(()=>{globalThis.app={S,freshPage,openPage,draw,detail,chooseTrack,root,actions,sales:()=>sales,portfolio:()=>portfolio,samples:()=>samples}}).catch",
    ),
    env,
  );
  await env.ready;
  if (!env.app) throw Error("front end did not boot: " + root.innerHTML);
  return { app: env.app, html: () => root.innerHTML };
}
