// Behaviour lock for refactors: every reachable demo screen must render the
// same HTML as the recorded baseline. Regenerate deliberately with
// `UPDATE_GOLDEN=1 npm test` and review the diff of tests/golden.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { derive } from "../demo/derive.mjs";
import { assemble, snapshot } from "../scripts/build.mjs";

const file = new URL("./golden.json", import.meta.url);
const meta = JSON.parse(
  await readFile(new URL("../demo/masterdata.json", import.meta.url)),
);
const raw = JSON.parse(
  await readFile(new URL("../demo/fixtures.json", import.meta.url)),
);
const data = derive(raw, meta);
const code = await assemble();
const digest = (html) =>
  createHash("sha256").update(html).digest("hex").slice(0, 16);

async function screens(role) {
  const root = {
    dataset: { view: "static" },
    addEventListener() {},
    querySelector: () => null,
    getBoundingClientRect: () => ({ top: 0 }),
  };
  const env = {
    document: { getElementById: () => root },
    URL,
    location: { hash: "", origin: "http://localhost" },
    fetch: async () => ({ ok: true, json: async () => snapshot(data, role, meta) }),
  };
  runInNewContext(
    code.replace(
      "boot().catch",
      "globalThis.ready=boot().then(()=>{globalThis.app={S,freshPage,openPage,draw,root,actions,sales:()=>sales,portfolio:()=>portfolio,samples:()=>samples}}).catch",
    ),
    env,
  );
  await env.ready;
  const { app } = env,
    out = {};
  const shot = (name) => {
    assert.doesNotMatch(root.innerHTML, /undefined|NaN/, name);
    out[name] = digest(root.innerHTML);
  };
  shot("home");
  if (role === 0) {
    for (const track of [1, 2])
      for (const page of ["home", "plans", "inbox", "analysis", "funnel", "new"]) {
        app.openPage(page, track);
        shot(`t${track}/${page}`);
        for (const q of [1, 0]) {
          app.S.q = q;
          app.draw();
          shot(`t${track}/${page}/q${q}`);
        }
        if (page === "inbox")
          for (const bucket of [1, 2, 0]) {
            app.S.bucket = bucket;
            app.draw();
            shot(`t${track}/inbox/b${bucket}`);
          }
        if (page === "home")
          for (let queue = 0; queue < 13; queue++) {
            app.S.queue = queue;
            app.draw();
            shot(`t${track}/home/queue${queue}`);
          }
      }
    for (const r of app.sales()) {
      app.openPage("plans", r.ch === 1 ? 1 : 2, r.id);
      shot("plan/" + r.id);
    }
    for (const r of app.portfolio()) {
      Object.assign(app.S, app.freshPage(), {
        track: r.ch === 1 ? 1 : 2,
        channel: r.ch === 1 ? 1 : 0,
        detail: r,
      });
      app.draw();
      shot("case/" + r.id);
    }
  } else {
    for (const track of [0, 1, 2])
      for (const page of [
        "home",
        ...(role !== 3 ? ["growth"] : []),
        ...(role !== 1 ? ["commercial"] : []),
      ])
        for (const q of [0, 1]) {
          app.openPage(page, track);
          app.S.q = q;
          app.draw();
          shot(`t${track}/${page}/q${q}`);
        }
    const rows = role === 3 ? app.samples() : app.sales();
    for (const r of rows.slice(0, 40)) {
      Object.assign(app.S, app.freshPage(), { track: 0, channel: 0, detail: r });
      app.draw();
      shot("detail/" + r.id);
    }
    app.openPage("home", 0);
    app.S.info = true;
    app.draw();
    shot("guide");
  }
  return out;
}

test("各岗位全部演示界面与基线一致", async () => {
  const now = {};
  for (const role of [0, 1, 2, 3]) now["role" + role] = await screens(role);
  if (process.env.UPDATE_GOLDEN) {
    await writeFile(file, JSON.stringify(now, null, 1) + "\n");
    return;
  }
  const want = JSON.parse(await readFile(file));
  for (const [role, shots] of Object.entries(want)) {
    const changed = Object.keys(shots).filter((k) => shots[k] !== now[role][k]);
    assert.deepEqual(changed, [], role + " 界面与基线不一致");
    assert.equal(Object.keys(now[role]).length, Object.keys(shots).length);
  }
});
