// Demo fixtures -> normalized tables with synthetic stable codes, so tests and
// local staff-mode rehearsal run the same validate -> view-model pipeline as
// production. Everything produced here is fictional.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCatalog } from "../../../demo/catalog.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const pad = (n, width) => String(n).padStart(width, "0");
export const regionCode = (i) => "R" + pad(i + 1, 2);
export const productCode = (i) => "M" + pad(i + 1, 2);
export const customerCode = (id) => "K" + pad(id, 4);

/**
 * @param {{fixtures: {sales:object[], portfolio:object[], samples:object[]},
 *          masterdata: object, directory: {tenantKey:string, staff:object[]}}} input
 */
export function fixtureTables({ fixtures, masterdata, directory }) {
  const { sales, portfolio, samples } = fixtures;
  const catalog = createCatalog(fixtures);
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

  const pick = (row, names) => Object.fromEntries(names.filter((k) => k in row).map((k) => [k, row[k]]));
  return {
    tenantKeys: [directory.tenantKey],
    flowHosts: [...masterdata.flowHosts],
    tables: {
      settings: [{ asOf: masterdata.asOf, keyAccountWan: masterdata.policy.keyAccountWan }],
      regions: masterdata.regions.map((name, i) => ({ code: regionCode(i), name })),
      staff,
      products: solutions.map((s, i) => ({
        code: productCode(i),
        name: s.name,
        need: s.need,
        reported: i < masterdata.products.length,
      })),
      flows: Object.entries(masterdata.flows).map(([name, f]) => ({ name, url: f.url, kind: f.kind })),
      customers: sales.map((r) => ({
        code: customerCode(r.id),
        name: r.client,
        channel: r.ch,
        ownerCode: staff.find((s) => s.role === 0 && s.name === masterdata.staff[r.p])?.code,
        regionCode: regionCode(r.area),
        productCode: productCode(r.product),
        priorYearNetWan: r.priorYearWan,
        isNew: r.isNew,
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
      customerTasks: sales.map((r) => ({
        customerCode: customerCode(r.id),
        ...pick(r, ["reason", "next", "due", "done", "priority", "exec", "impact"]),
        assignee: assignee(r.owner),
      })),
      engagements: portfolio.map((r, i) => ({
        code: "G" + pad(i, 4),
        ...pick(r, [
          "type", "stage", "age", "impact", "base", "usage", "cause", "launch", "stores",
          "app", "due", "done", "norm", "sold", "stock", "transit", "gap", "interval",
          "elapsed", "days", "incrementWan", "supportDays", "production", "amount",
        ]),
        customerCode: customerCode(r.baseId),
        prospectName: r.type === 1 ? r.client : undefined,
        productCode: productCode(r.product),
        assignee: assignee(r.owner),
      })),
      samples: samples.map((r, i) => ({
        code: "Y" + pad(i, 4),
        ...pick(r, ["date", "group", "won", "days", "hours", "impact", "reason", "next", "due", "done"]),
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
