// Shared by the number regression tests: builds a dataset through the REAL
// server pipeline (source tables -> validate -> shipment derivation ->
// view-model -> signals -> role scope) and renders the built front end on the
// resulting snapshot in node:vm, the way golden.test.mjs renders the demo.
// All data comes from the seeded synthetic generator: every name is invented.
import { runInNewContext } from "node:vm";
import { assemble } from "../../scripts/build.mjs";
import { createDataService } from "../../server/data/service.mjs";
import { generate } from "../../server/data/sources/synthetic.mjs";
import { principalFor } from "../../server/data/scope.mjs";

let code;

/**
 * @param {object} options generator options (customers, months, asOf, seed)
 * @param {(tables: object) => void} [mutate] edits the raw source tables before the pipeline runs
 * @returns {Promise<{tables: object, snapshot: (staffCode: string) => Promise<object>, first: (role: number) => string}>}
 */
export async function world(options = {}, mutate = () => {}) {
  const generated = generate(options);
  const tables = structuredClone(generated.tables);
  mutate(tables);
  const service = await createDataService({
    env: { CRM_ALLOW_FIXTURE: "1" },
    source: { name: "synthetic", load: async () => ({ tenantKeys: generated.tenantKeys, flowHosts: [], tables }) },
  });
  const directory = { staff: tables.staff, regions: tables.regions, customers: tables.customers };
  return {
    tables,
    snapshot: (staffCode) => service.snapshot(principalFor(staffCode, directory)),
    first: (role) => tables.staff.find((s) => s.role === role && s.active !== false && !s.engineer).code,
  };
}

/** Visible text of a screen: cells and blocks separated by " | ". */
export const strip = (html) =>
  html
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .replace(/<option[^>]*>[\s\S]*?<\/option>/g, "")
    .replace(/<(?:br|\/p|\/div|\/tr|\/h\d|\/section|\/article|\/li|\/summary|\/button|\/th|\/td|\/small|\/strong|\/span|\/dt|\/dd)[^>]*>/g, " | ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/(\s*\|\s*)+/g, " | ")
    .replace(/[ \t\u3000]+/g, " ")
    .trim();

/** Boots the built front end in staff mode on one snapshot. */
export async function mount(snapshot) {
  code ??= await assemble();
  const root = {
    dataset: { view: "staff" },
    addEventListener() {},
    querySelector: () => null,
    getBoundingClientRect: () => ({ top: 0 }),
    setAttribute() {},
    removeAttribute() {},
  };
  const env = {
    document: { getElementById: (id) => (id === "mws" ? root : null) },
    URL,
    location: { hash: "", origin: "http://localhost", replace() {} },
    history: { replaceState() {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => snapshot }),
  };
  runInNewContext(
    code.replace(
      "boot().catch",
      "globalThis.ready=boot().then(()=>{globalThis.app={S,freshPage,openPage,draw,root,actions,sales:()=>sales,portfolio:()=>portfolio,samples:()=>samples}}).catch",
    ),
    env,
  );
  await env.ready;
  const { app } = env;
  if (!app) throw Error("front end did not boot: " + root.innerHTML);
  app.html = () => root.innerHTML;
  app.text = () => strip(root.innerHTML);
  app.buttons = () =>
    [...root.innerHTML.matchAll(/<button[^>]*data-do="(\d+)"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => ({
      index: Number(m[1]), label: strip(m[2]), cls: /class="([^"]*)"/.exec(m[0])?.[1] ?? "",
    }));
  app.click = (label, n = 0) => {
    const b = app.buttons().filter((x) => x.label.includes(label))[n];
    if (!b) throw Error("no button: " + label);
    app.actions[b.index]();
    return b;
  };
  return app;
}

/**
 * Walks every page a role can reach (both periods; for a rep both channels,
 * customer pages and case details) and yields [name, text, html] per screen.
 */
export function* screens(app, role, { details = 12 } = {}) {
  const shot = (name) => [name, app.text(), app.html()];
  if (role === 0) {
    for (const track of [1, 2])
      for (const page of ["home", "plans", "inbox", "analysis", "funnel", "new"])
        for (const q of [0, 1]) {
          app.openPage(page, track);
          app.S.q = q;
          app.draw();
          yield shot(`t${track}/${page}/q${q}`);
        }
    for (const r of app.sales().slice(0, details)) {
      app.openPage("plans", r.ch === 1 ? 1 : 2, r.id);
      yield shot("plan/" + r.id);
    }
    for (const r of app.portfolio().slice(0, details)) {
      Object.assign(app.S, app.freshPage(), { track: r.ch === 1 ? 1 : 2, channel: r.ch === 1 ? 1 : 0, detail: r });
      app.draw();
      yield shot("case/" + r.id);
    }
    return;
  }
  for (const track of [0, 1, 2])
    for (const page of ["home", ...(role !== 3 ? ["growth"] : []), ...(role !== 1 ? ["commercial"] : [])])
      for (const q of [0, 1]) {
        app.openPage(page, track);
        app.S.q = q;
        if (role !== 3) app.S.expandSales = page === "home";
        app.draw();
        yield shot(`t${track}/${page}/q${q}`);
      }
  for (const r of (role === 3 ? app.samples() : app.sales()).slice(0, details)) {
    Object.assign(app.S, app.freshPage(), { track: 0, channel: 0, detail: r });
    app.draw();
    yield shot("detail/" + r.id);
  }
  app.openPage("home", 0);
  app.S.info = true;
  app.draw();
  yield shot("guide");
}
