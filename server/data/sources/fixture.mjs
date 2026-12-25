// Demo fixtures -> normalized tables with synthetic stable codes, so tests and
// local staff-mode rehearsal run the same validate -> view-model pipeline as
// production. Everything produced here is fictional. The demo's derived fields
// come from demo/derive.mjs (see demo/DERIVED.md) and are split back into the
// normalized child tables a production source would supply.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCatalog } from "../../../demo/catalog.mjs";
import { derive } from "../../../demo/derive.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const pad = (n, width) => String(n).padStart(width, "0");
export const regionCode = (i) => "R" + pad(i + 1, 2);
export const productCode = (i) => "M" + pad(i + 1, 2);
export const familyCode = (j) => "F" + pad(j + 1, 2);
export const customerCode = (id) => "K" + pad(id, 4);
export const engagementCode = (i) => "G" + pad(i, 4);
// Purchase-matrix families, in the order src/views/analytics.js lists them.
export const DEMO_FAMILIES = ["鲜香", "鸡类", "肉香", "高弹肉弹", "卤类", "食味研", "甜味香精", "其他"];

const pick = (row, names) => Object.fromEntries(names.filter((k) => k in row).map((k) => [k, row[k]]));
const OPPORTUNITY = ["state", "kind", "evidence", "action", "app", "owner"];
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const DEALER_PLAN = [
  "area", "market", "focus", "policy", "reviewPartner", "priorQuarterTotal", "quarterlyOrders",
  "activeOutlets", "launchOutlets", "shopGoal", "launchGoal", "activeItems", "restoredItems",
  "itemGoal", "restoreGoal", "launchProduct", "firstBuyers", "repeatBuyers", "thirdBuyers",
  "promotionBudget", "promotionSpend", "visitFactory", "visitAction", "visitDue", "coverageDue", "reviewDue",
];
const TERMINAL_PLAN = ["direction", "focus", "proposal", "hypothesis", "risk", "categoryPurchasesWan"];
const CASE = [
  "type", "stage", "age", "impact", "base", "usage", "cause", "launch", "stores", "app", "due", "done",
  "norm", "sold", "stock", "transit", "gap", "interval", "elapsed", "days", "incrementWan", "supportDays",
  "production", "amount", "shortName", "coverageArea", "growth", "source", "proposer", "proactive",
  "adopted", "failure", "followUpFlow",
];
const SAMPLE = [
  "date", "group", "won", "days", "hours", "impact", "reason", "next", "due", "done",
  "sampleNumber", "focusCategory", "firstOrderDate", "repeatOrderDate", "firstShipment", "repeatShipment",
];

/**
 * @param {{fixtures: {sales:object[], portfolio:object[], samples:object[]},
 *          masterdata: object, directory: {tenantKey:string, staff:object[]}}} input
 */
export function fixtureTables({ fixtures, masterdata, directory }) {
  const catalog = createCatalog(fixtures);
  const { sales, portfolio, samples, trends } = derive(fixtures, masterdata);
  const solutions = catalog.values().next().value?.solutions ?? [];
  masterdata.products.forEach((name, i) => {
    if (solutions[i]?.name !== name) throw Error("演示产品与应用矩阵方案不一致");
  });

  const regionOf = new Map();
  for (const r of sales) {
    if (regionOf.has(r.p) && regionOf.get(r.p) !== r.area) throw Error("演示业务员跨区域");
    regionOf.set(r.p, r.area);
  }
  const staff = directory.staff.map((d) => {
    if (Number.isInteger(d.sales))
      return {
        code: d.code,
        openId: d.openId ?? null,
        name: masterdata.staff[d.sales],
        role: 0,
        regionCode: regionOf.has(d.sales) ? regionCode(regionOf.get(d.sales)) : null,
        monthlyTarget: masterdata.monthlyTargets[d.sales],
        active: d.active ?? true,
        engineer: false,
      };
    if (Number.isInteger(d.engineer))
      return { code: d.code, openId: null, name: masterdata.engineers[d.engineer], role: null, active: true, engineer: true };
    return {
      code: d.code,
      openId: d.openId ?? null,
      name: d.name,
      role: d.role,
      regionCode: Number.isInteger(d.region) ? regionCode(d.region) : null,
      active: d.active ?? true,
      engineer: false,
    };
  });
  const staffByName = new Map(staff.map((s) => [s.name, s.code]));
  const assignee = (name) => staffByName.get(name) ?? name;
  const customerByName = new Map(sales.map((r) => [r.client, customerCode(r.id)]));
  const salesOwner = (r) => staff.find((s) => s.role === 0 && s.name === masterdata.staff[r.p])?.code;
  const child = (prefix, r, rows, map) =>
    (rows ?? []).map((x, k) => ({ code: prefix + pad(r.id, 4) + "-" + k, customerCode: customerCode(r.id), ...map(x) }));
  const dealers = sales.filter((r) => r.dealerPlan);
  const terminals = sales.filter((r) => r.terminalPlan);
  const cases = portfolio.map((r, i) => ({ r, code: engagementCode(i) }));

  return {
    tenantKeys: [directory.tenantKey],
    flowHosts: [...masterdata.flowHosts],
    tables: {
      settings: [{
        asOf: masterdata.asOf,
        keyAccountWan: masterdata.policy.keyAccountWan,
        priorYear: masterdata.dataQuality.priorYear,
        features: { ...masterdata.features },
        signals: { ...masterdata.policy.signals },
      }],
      regions: masterdata.regions.map((name, i) => ({ code: regionCode(i), name })),
      staff,
      products: solutions.map((s, i) => ({
        code: productCode(i),
        name: s.name,
        need: s.need,
        reported: i < masterdata.products.length,
      })),
      families: DEMO_FAMILIES.map((name, j) => ({ code: familyCode(j), name })),
      flows: Object.entries(masterdata.flows).map(([name, f]) => ({ name, url: f.url, kind: f.kind })),
      customers: sales.map((r) => ({
        code: customerCode(r.id),
        name: r.client,
        channel: r.ch,
        ownerCode: salesOwner(r),
        regionCode: regionCode(r.area),
        productCode: productCode(r.product),
        priorYearNetWan: r.priorYearWan,
        isNew: r.isNew,
        engineerCode: staffByName.get(r.engineer),
        sponsor: r.sponsor,
        mainFamilyCode: familyCode(r.mainFamily),
        monthTarget: r.targets[0],
        quarterTarget: r.targets[1],
        annualTarget: r.annualTarget,
      })),
      customerMetrics: sales.map((r) => ({
        customerCode: customerCode(r.id),
        monthNow: r.now[0],
        quarterNow: r.now[1],
        monthPrior: r.old[0],
        quarterPrior: r.old[1],
        ageDays: r.age,
        intervalDays: r.interval,
        lateDays: r.late,
        guidePrice: r.guide,
        price: r.price,
      })),
      customerFamilies: sales.flatMap((r) =>
        DEMO_FAMILIES.map((_, j) => ({
          customerCode: customerCode(r.id),
          familyCode: familyCode(j),
          isNewFamily: r.newFamily[j],
          firstPurchase: r.firstPurchase[j],
          referringTeam: r.referringTeam[j],
          monthNow: r.familyPeriods[0].now[j],
          monthPrior: r.familyPeriods[0].old[j],
          quarterNow: r.familyPeriods[1].now[j],
          quarterPrior: r.familyPeriods[1].old[j],
          ...Object.fromEntries(
            [["m", 0], ["q", 1]].flatMap(([p, q]) =>
              OPPORTUNITY.map((k) => [p + cap(k), r.familyPeriods[q].opportunities[j][k]]),
            ),
          ),
        })),
      ),
      customerTasks: sales.map((r) => ({
        customerCode: customerCode(r.id),
        ...pick(r, ["reason", "next", "due", "done", "priority", "exec", "impact"]),
        assignee: assignee(r.owner),
      })),
      downstream: dealers.flatMap((r) => child("D", r, r.downstream, (x) => ({ ...x }))),
      dealerPlans: dealers.map((r) => ({ customerCode: customerCode(r.id), ...pick(r.dealerPlan, DEALER_PLAN) })),
      dealerGrowth: dealers.flatMap((r) => child("DG", r, r.dealerPlan.growth, (x) => ({ ...x }))),
      terminalPlans: terminals.map((r) => ({ customerCode: customerCode(r.id), ...pick(r.terminalPlan, TERMINAL_PLAN) })),
      terminalContacts: terminals.flatMap((r) => child("TC", r, r.terminalPlan.contacts, (x) => ({ ...x }))),
      terminalMilestones: terminals.flatMap((r) => child("TM", r, r.terminalPlan.milestones, (x) => ({ ...x }))),
      // Demo follow-ups (masterdata.demo.visits): one filed 拜访记录 per entry.
      visits: (masterdata.demo?.visits ?? []).map((v, k) => ({ code: "V" + pad(k, 4), customerCode: customerCode(v.salesId), date: v.date })),
      engagements: cases.map(({ r, code }) => ({
        code,
        ...pick(r, CASE),
        customerCode: customerCode(r.baseId),
        prospectName: r.type === 1 ? r.client : undefined,
        productCode: productCode(r.product),
        assignee: assignee(r.owner),
      })),
      dealerBets: cases
        .filter(({ r }) => r.dealerBet)
        .map(({ r, code }) => ({ engagementCode: code, ...r.dealerBet })),
      caseTasks: cases.flatMap(({ r, code }) =>
        r.tasks.map((t) => ({
          ...t,
          code: t.id === r.id ? "T" + code : String(t.id),
          engagementCode: code,
          primary: t.id === r.id,
        })),
      ),
      samples: samples.map((r, i) => ({
        code: "Y" + pad(i, 4),
        ...pick(r, SAMPLE),
        customerCode: customerByName.get(r.client),
        engineerCode: staffByName.get(r.owner),
        productCode: productCode(r.product),
      })),
      catalogLinks: [...catalog].flatMap(([id, record]) =>
        record.rows.flatMap((row) =>
          row.links.map((l) => ({
            customerCode: customerCode(id),
            subject: row.subject,
            finishedProduct: row.name,
            source: row.source,
            productCode: productCode(Number(l.product)),
            status: l.status,
            basis: l.basis,
            question: l.question,
            next: l.next,
            branch: l.branch,
          })),
        ),
      ).map((l, i) => ({ code: "L" + pad(i, 5), ...l })),
      trendSeries: trends.map((t, i) => ({ code: "TS" + pad(i, 3), customerCodes: t.salesIds.map(customerCode) })),
      trendPoints: trends.flatMap((t, i) =>
        t.periods.flatMap((points, period) =>
          points.map((x) => ({ seriesCode: "TS" + pad(i, 3), period, offset: x.offset, now: x.now, old: x.old })),
        ),
      ),
    },
  };
}

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

export function createFixtureSource({ env = {} } = {}) {
  return {
    name: "fixture",
    async load() {
      const [fixtures, masterdata, directory] = await Promise.all([
        readJson(root + "demo/fixtures.json"),
        readJson(root + "demo/masterdata.json"),
        readJson(env.CRM_STAFF_DIRECTORY || root + "demo/staff-directory.json"),
      ]);
      return fixtureTables({ fixtures, masterdata, directory });
    },
  };
}
