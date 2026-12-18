import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { derive } from "../demo/derive.mjs";
import { assemble, snapshot } from "../scripts/build.mjs";
import { createCatalog } from "../demo/catalog.mjs";
import { filterDemo } from "../src/catalog/matches.js";
const meta = JSON.parse(
  await readFile(new URL("../demo/masterdata.json", import.meta.url)),
);
const raw = JSON.parse(
  await readFile(new URL("../demo/fixtures.json", import.meta.url)),
);
const data = derive(raw, meta);
const catalog = createCatalog(data);
const code = await assemble();
test("前端不按编号构造业务事实，不依赖演示参数或固定日期", async () => {
  const src = new URL("../src/", import.meta.url);
  const files = await readdir(src, { recursive: true });
  for (const file of files.filter((f) => f.endsWith(".js"))) {
    const js = await readFile(new URL(file, src), "utf8");
    // Include (id * factor + offset) % n and (offset + id) % n.
    assert.doesNotMatch(js, /\.(?:id|baseId)\b(?:\s*[-+*/]\s*[\w.]+|\s*\))*\s*%\s*\w/, file);
    assert.doesNotMatch(js, /\bmeta\s*\??\.\s*demo\b|\bdemo\s*\?\./, file);
    assert.doesNotMatch(js, /["'`](?:\d{4}-\d{2}-|\d{1,2}[-/]\d{1,2}["'`])/, file);
  }
});

test("演示派生不修改输入，订单趋势只包含岗位可见客户", () => {
  const input = structuredClone(raw);
  const master = structuredClone(meta);
  const result = derive(input, master);
  assert.deepEqual(input, raw);
  assert.deepEqual(master, meta);
  assert.deepEqual(result, data);
  assert.notEqual(result, input);
  for (const role of [0, 1, 2, 3]) {
    const state = snapshot(result, role, master);
    assert.ok(!("demo" in state.meta));
    const visible = new Set(state.sales.map((r) => r.id));
    assert.equal(state.trends.length === 0, role === 3);
    for (const { salesIds, periods } of state.trends) {
      assert.ok(salesIds.length && salesIds.every((id) => visible.has(id)));
      const rows = state.sales.filter((r) => salesIds.includes(r.id));
      for (const [q, points] of periods.entries())
        for (const field of ["now", "old"])
          assert.equal(
            points.reduce((n, point) => n + point[field], 0),
            rows.reduce((n, r) => n + r[field][q], 0),
          );
    }
  }
});

test("岗位样本按需拆分，未知岗位被拒绝", () => {
  const first = snapshot(data, 0, meta);
  assert.ok([...first.sales, ...first.portfolio].every((r) => r.p === 0));
  assert.equal(first.samples.length, 0);
  assert.equal(snapshot(data, 1, meta).samples.length, 0);
  assert.equal(snapshot(data, 2, meta).samples.length, data.samples.length);
  assert.equal(snapshot(data, 3, meta).sales.length, 0);
  assert.throws(() => snapshot(data, 4, meta));
});
test("每个客户的矩阵行唯一，来源、产品和业务依据齐全", () => {
  assert.equal(catalog.size, data.sales.length);
  for (const r of data.sales) {
    const { customer, rows, solutions } = catalog.get(r.id);
    assert.equal(customer, r.client);
    assert.ok(rows.length);
    assert.equal(new Set(rows.map((x) => x.id)).size, rows.length);
    for (const x of rows) {
      assert.ok(x.name && x.source && (r.ch !== 1 || x.subject));
      for (const l of x.links)
        assert.ok(
          l.basis &&
            l.next &&
            l.question &&
            solutions.some((s) => s.id === l.product),
        );
    }
  }
});
test("矩阵先筛选再分页，空结果不回退全量", () => {
  const r = catalog.get(4);
  assert.equal(filterDemo(r, "", "", 0).rows.length, 5);
  assert.equal(filterDemo(r, "", "", 1).offset, 5);
  assert.equal(filterDemo(r, "hold", "6", 0).total, 0);
  const rows = filterDemo(r, "lead", "1", 0).rows;
  assert.ok(rows.some((x) => x.name.includes("水饺")));
  assert.ok(
    rows.every((r) =>
      r.links.every((l) => l.product === "1" && l.status === "lead"),
    ),
  );
});
function mount(role, state = snapshot(data, role, meta)) {
  const root = {
    dataset: { view: "static" },
    addEventListener() {},
    querySelector() {
      return null;
    },
    getBoundingClientRect() {
      return { top: 0 };
    },
  };
  const env = {
    document: { getElementById: () => root },
    URL,
    location: { hash: "", origin: "http://localhost" },
    fetch: async (url) => {
      assert.equal(url, "/crm/demo/role-0.json");
      return { ok: true, json: async () => state };
    },
  };
  return { env, root };
}
test("缺少主数据或必要数组为空时工作台加载失败", async () => {
  const missing = snapshot(data, 0, meta);
  delete missing.meta;
  for (const state of [missing, snapshot(data, 0, { ...meta, staff: [] })]) {
    const { env, root } = mount(0, state);
    runInNewContext(code, env);
    await new Promise(setImmediate);
    assert.match(root.innerHTML, /未能加载工作台/);
  }
});

test("流程只允许白名单中的 HTTPS 链接，其他地址保留说明按钮", async () => {
  for (const url of [
    "https://forms.example/start?a=1&b=2",
    "https://forms.example.invalid/start",
    "javascript:alert(1)",
    "http://forms.example/start",
  ]) {
    const state = snapshot(data, 0, {
      ...meta,
      flows: { 初次拜访登记: { url, kind: "form" } },
      flowHosts: ["forms.example"],
    });
    const { env, root } = mount(0, state);
    runInNewContext(
      code.replace("boot().catch", 'globalThis.ready=boot().then(()=>openPage("new",1)).catch'),
      env,
    );
    await env.ready;
    if (url.startsWith("https://forms.example/")) {
      assert.ok(root.innerHTML.includes(
        '<a class="link flowLink" href="https://forms.example/start?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">初次拜访登记 ↗</a>',
      ));
    } else {
      assert.match(root.innerHTML, /<button [^>]*class="link flowLink"[^>]*>初次拜访登记 ↗<\/button>/);
      assert.doesNotMatch(root.innerHTML, /<a class="link flowLink"/);
    }
  }
});

test("四个岗位可加载，首页仅保留一处演示说明", async () => {
  for (const role of [0, 1, 2, 3]) {
    const { env, root } = mount(role);
    runInNewContext(code, env);
    await new Promise(setImmediate);
    assert.match(
      root.innerHTML,
      [/今天要办/, /区域经营概览/, /产品经营概览/, /研发项目组合/][role],
    );
    assert.equal(root.innerHTML.match(/只读演示/g)?.length, 1);
    assert.doesNotMatch(root.innerHTML, /undefined|NaN|<form|<textarea/);
  }
});
test("没有演示参数和派生字段时，四个岗位仍可查看首页和明细", async () => {
  const { demo, ...master } = meta;
  for (const role of [0, 1, 2, 3]) {
    const state = snapshot(raw, role, master);
    delete state.trends;
    const { env, root } = mount(role, state);
    runInNewContext(
      code.replace(
        "boot().catch",
        "globalThis.ready=boot().then(()=>{globalThis.app={S,openPage,draw}}).catch",
      ),
      env,
    );
    await env.ready;
    const check = () => assert.doesNotMatch(root.innerHTML, /未能加载工作台|undefined|NaN/);
    check();
    assert.match(root.innerHTML, [/今天要办/, /区域经营概览/, /产品经营概览/, /研发项目组合/][role]);
    const { S, openPage, draw } = env.app;
    for (const track of [1, 2]) {
      openPage("home", track);
      check();
    }
    if (role === 0) {
      for (const page of ["inbox", "analysis", "funnel"]) {
        openPage(page, 2);
        check();
        assert.doesNotMatch(root.innerHTML, /退回补充|经营计划节点|上次报价超出预算/);
      }
      for (const row of state.sales) {
        openPage("plans", row.ch === 1 ? 1 : 2, row.id);
        check();
        assert.ok(root.innerHTML.includes(row.client));
        assert.doesNotMatch(root.innerHTML, /团餐园区扩点|管理层赞助人/);
      }
    } else if (role !== 3) {
      openPage("home", 0);
      S.expandSales = true;
      draw();
      check();
      assert.doesNotMatch(root.innerHTML, /class="plot"/);
      openPage("growth", 0);
      check();
      assert.match(root.innerHTML, /暂无/);
    }
    if (role >= 2) {
      openPage("commercial", 0);
      check();
      assert.match(root.innerHTML, /暂无/);
    }
  }
});

test("所有模拟客户均可下钻，年度计划按分级显示", async () => {
  const { env, root } = mount(2);
  runInNewContext(
    code.replace(
      "boot().catch",
      'globalThis.ready=boot().then(()=>{globalThis.inspect=r=>{Object.assign(S,freshPage(),{role:0,person:r.p});openPage("plans",r.ch===1?1:2,r.id);return root.innerHTML}}).catch',
    ),
    env,
  );
  await env.ready;
  for (const r of data.sales) {
    const html = env.inspect(r);
    assert.equal(html.includes("年度计划"), r.priorYearWan >= 100, r.client);
    assert.ok(html.includes("成品 × 我方产品"));
    assert.doesNotMatch(html, /undefined|NaN|<form|<textarea/);
  }
});

import {mount as mountMatrix} from "../src/catalog/matches.js";
test("discard stale responses, retry, empty state and purchase path", async (t) => {
  const pending = [],
    events = {},
    box = {};
  t.mock.method(
    globalThis,
    "fetch",
    (url, { signal }) =>
      new Promise((resolve) => pending.push({ url, signal, resolve })),
  );
  const host = {
    addEventListener(k, f) {
      events[k] = f;
    },
    removeEventListener(k) {
      delete events[k];
    },
    setAttribute() {},
    removeAttribute() {},
    querySelector() {
      return box;
    },
    querySelectorAll() {
      return [];
    },
  };
  const stop = mountMatrix(host, { customer: 4, preview: true, close: () => {} });
  const click = (action) =>
    events.click({ target: { closest: () => ({ dataset: { action } }) } });
  const finish = async (i, ok = true) => {
    const { url, resolve } = pending[i];
    assert.ok(url.startsWith("/crm/example/matches?"));
    const q = new URLSearchParams(url.split("?")[1]);
    resolve({ ok, json: async () => filterDemo(catalog.get(4), q.get("status"), q.get("product"), Number(q.get("page"))) });
    await new Promise(setImmediate);
  };
  click("col:1");
  assert.ok(pending[0].signal.aborted);
  await finish(1);
  click("route:2");
  assert.match(box.innerHTML, /引荐实际采购方/);
  const before = host.innerHTML;
  await finish(0);
  assert.equal(host.innerHTML, before);
  click("col:6");
  await finish(2, false);
  assert.match(host.innerHTML, /重试/);
  click("retry");
  await finish(3);
  events.change({ target: { dataset: { filter: "status" }, value: "hold" } });
  await finish(4);
  assert.match(host.innerHTML, /没有符合/);
  click("reset");
  stop();
  assert.ok(pending[5].signal.aborted);
  assert.deepEqual(events, {});
});
