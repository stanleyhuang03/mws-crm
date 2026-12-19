// Rehearsal data is produced exclusively from the bundled, fictional records.
// Never transform, cache or pass an employee's business rows into this module.
import raw from "../demo/fixtures.json" with { type: "json" };
import { testFixtures } from "../demo/testspace.mjs";
import { demoData, snapshot } from "../scripts/build.mjs";
import { createCatalog } from "../demo/catalog.mjs";
import { FEATURES } from "./data/schema.mjs";
import { shapesFor, project } from "./data/viewmodel.mjs";
import { DataError, scopeSnapshot, authorizeCustomer, filterMatches } from "./data/scope.mjs";

async function buildRehearsal() {
  const fixtures = testFixtures(raw);
  const data = await demoData(fixtures);
  const catalogByCustomer = createCatalog(data);
  const staffRegion = [];
  for (const row of data.sales) staffRegion[row.p] = row.area;
  return { data, catalogByCustomer, staffRegion };
}

let ready;
function rehearsal() {
  return ready ??= buildRehearsal().catch((err) => {
    ready = undefined;
    throw err;
  });
}

// Reuse the staff view's field gates, regional scope, matrix authorization,
// filtering and paging. The first fictional person / region stands in for
// the authenticated role. Real dense indexes never identify test records.
export async function staffTestSpace(role, policy, query = null) {
  if (![0, 1, 2, 3].includes(role)) throw new DataError(403, "无测试权限");
  const features = Object.fromEntries(FEATURES.map((key) => [key, policy?.[key] === true]));
  const shapes = shapesFor(features);
  const { data, catalogByCustomer, staffRegion } = await rehearsal();
  const viewer = { role, person: 0, region: 0 };
  if (query) {
    const record = authorizeCustomer(viewer, query.customer, { sales: data.sales, catalogByCustomer });
    if (!record) throw new DataError(404, "客户不存在或不在你的负责范围内");
    const page = filterMatches(record, query);
    // Raw matrix identifiers can contain the downstream business name.
    page.rows = page.rows.map((row, i) =>
      project(features.downstreamNames ? row : { ...row, id: String(page.offset + i) }, shapes.catalogRow),
    );
    return { ...page, space: "staff-test" };
  }
  const vm = snapshot(data, role);
  const scoped = scopeSnapshot(viewer, { ...vm, staffRegion }, vm.signals);
  scoped.sales = scoped.sales.map((row) => project(row, shapes.sales));
  scoped.portfolio = scoped.portfolio.map((row) => {
    const copy = project(row, shapes.portfolio[row.type]);
    if (!features.customerStrategy && copy.tasks)
      copy.tasks = copy.tasks.filter((task) => task.title !== "经营计划节点");
    return copy;
  });
  scoped.trends = scoped.trends.map((row) => project(row, shapes.trend));
  scoped.samples = scoped.samples.map((row) => project(row, shapes.samples));
  scoped.meta = { ...scoped.meta, features, flows: {}, flowHosts: [] };
  return { ...scoped, canTest: true, space: "staff-test" };
}
