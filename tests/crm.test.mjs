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

async function workbench(state, view = "static", fetch) {
  const { env, root } = mount(state.role, state);
  root.dataset.view = view;
  if (fetch) env.fetch = fetch;
  const redirects = [];
  env.location.replace = (url) => redirects.push(url);
  runInNewContext(code.replace("boot().catch", `
    globalThis.app = { S, actions, openPage, draw, openFlow, logout, trendData, scope, bindTrend, redirectUnauthorized };
    globalThis.ready = boot().catch`), env);
  await env.ready;
  return { ...env.app, root, redirects };
}

const gatedMarkers = {
  downstreamNames: /尚未披露|禾谷中央厨房|河畔餐饮|秘密工厂/,
  keyContacts: /关键人|客户角色|采购决策/,
  walletShare: /采购份额|同类采购|其他供应商合计|客户未确认采购总额/,
  customerStrategy: /客户战略|年度行动|主动提案 ·|季度风险核查|需求假设|经营计划节点|扩大熟食产能|恢复熟食产线用量/,
  betRanking: /优先推进|优先配置资源|人日|预计年增量|预计年新增订单|按投入效率排序/,
};
function stripPolicyFields(state) {
  for (const r of state.sales) {
    for (const x of r.downstream ?? []) delete x.factory;
    if (r.dealerPlan) delete r.dealerPlan.visitFactory;
    if (r.terminalPlan) r.terminalPlan = {};
  }
  for (const x of state.portfolio) {
    delete x.incrementWan;
    delete x.supportDays;
    if (x.dealerBet) {
      delete x.dealerBet.gain;
      delete x.dealerBet.days;
    }
  }
}
async function checkScreens(state, check) {
  const { S, root, openPage, draw } = await workbench(state);
  const inspect = () => {
    assert.match(root.innerHTML, /class="workspace"/);
    assert.doesNotMatch(root.innerHTML, /undefined|NaN/);
    check(root.innerHTML);
  };
  inspect();
  const page = (name, track, id) => {
    openPage(name, track, id);
    inspect();
  };
  const detail = (changes) => {
    Object.assign(S, changes);
    draw();
    inspect();
  };
  if (state.role === 0) {
    for (const track of [1, 2]) {
      page("home", track);
      for (const queue of [8, 9]) detail({ queue });
      for (const name of ["plans", "analysis", "inbox", track === 1 ? "new" : "funnel"])
        page(name, track);
    }
    for (const r of state.portfolio.filter((x) => x.type === 3)) detail({ deal: r.id });
    for (const r of state.sales) page("plans", r.ch === 1 ? 1 : 2, r.id);
    for (const r of state.portfolio) detail({ detail: r });
  } else {
    for (const track of [0, 1, 2]) {
      page("home", track);
      detail({ expandSales: true, info: true });
      if (state.role !== 3) page("growth", track);
      if (state.role >= 2) page("commercial", track);
    }
    for (const r of [...state.sales, ...state.samples]) detail({ detail: r });
  }
}
for (const [gate, markers] of Object.entries(gatedMarkers)) {
  test(gate + " 关闭时各岗位不显示相关内容，字段缺失仍可浏览", async () => {
    for (const role of [0, 1, 2, 3]) {
      const state = structuredClone(snapshot(data, role, meta));
      state.meta.features[gate] = false;
      for (const r of state.sales)
        if (r.dealerPlan) r.dealerPlan.visitFactory = "秘密工厂";
      const check = (html) => assert.doesNotMatch(html, markers);
      await checkScreens(state, check);
      stripPolicyFields(state);
      await checkScreens(state, check);
    }
  });
}
test("缺少策略配置时默认关闭，单独保留应用和产品", async () => {
  for (const features of [undefined, {}]) {
    const { root, openPage } = await workbench(snapshot(data, 0, { ...meta, features }));
    for (const row of data.sales.filter((r) => !r.p && r.priorYearWan >= 100)) {
      openPage("plans", row.ch === 1 ? 1 : 2, row.id);
      for (const markers of Object.values(gatedMarkers)) assert.doesNotMatch(root.innerHTML, markers);
      if (row.ch === 1) {
        assert.ok(root.innerHTML.includes(row.downstream[0].app));
        assert.ok(root.innerHTML.includes(row.downstream[0].product));
      }
    }
  }
});
test("部分数据未能读取时每个岗位看到一句提示；没有条数时不写数字", async () => {
  for (const role of [0, 1, 2, 3]) {
    const quiet = await workbench(snapshot(data, role, meta));
    assert.doesNotMatch(quiet.root.innerHTML, /部分数据未能读取|未显示：/);
    const { root } = await workbench(snapshot(data, role, { ...meta, dataQuality: { ...meta.dataQuality, partial: true } }));
    const notice = root.innerHTML.match(/<small role="status">([^<]*部分数据未能读取[^<]*)<\/small>/);
    assert.ok(notice, "role " + role);
    assert.doesNotMatch(notice[1], /\d/);
  }
  // 项目负责人另有条数，不重复提示。
  const lead = await workbench(snapshot(data, 2, { ...meta, dataQuality: { ...meta.dataQuality, partial: true, dropped: { engagements: 8 } } }));
  assert.match(lead.root.innerHTML, /未显示：商机 8 条/);
  assert.doesNotMatch(lead.root.innerHTML, /部分数据未能读取/);
});
test("未分配客户的提示与可见范围一致：客户表填了区域的仍计入该区域", async () => {
  const { root } = await workbench(snapshot(data, 1, { ...meta, dataQuality: { ...meta.dataQuality, unassigned: 3 } }));
  assert.match(root.innerHTML, /有 3 个客户没有有效的业务员/);
  assert.doesNotMatch(root.innerHTML, /不计入任何区域和个人/);
  assert.match(root.innerHTML, /仍计入所在区域/);
});
test("缺少上年基期时各页不显示同比结果，趋势保留本期", async () => {
  for (const role of [0, 1, 2]) {
    const state = structuredClone(snapshot(data, role, { ...meta, dataQuality: { priorYear: false } }));
    const check = (html) => {
      assert.doesNotMatch(html, /(?:去年|上年)同期\s*\d|同期无订单|同比(?:增减额)?\s*(?:<[^>]+>)*[+-]?\d+(?:\.\d+)?%|class="old"><\/i>去年同期/);
      if (/订单额同比|订单同比|区域经营概览|产品经营概览|季度达成率|同比净增|同比增减/.test(html))
        assert.match(html, /无基期/);
    };
    await checkScreens(state, check);
    for (const row of state.sales) {
      delete row.old;
      for (const p of row.familyPeriods) delete p.old;
    }
    for (const series of state.trends)
      for (const points of series.periods)
        for (const point of points) delete point.old;
    await checkScreens(state, check);
    const app = await workbench(state);
    assert.match(app.root.innerHTML, /无基期/);
    const trend = app.trendData(app.scope());
    assert.equal(trend.prior, null);
    const nodes = { ".hint": { style: {} }, ".mark": {}, ".slider": { setAttribute() {} } };
    const plot = { clientWidth: 500, clientHeight: 250, querySelector: (k) => nodes[k] };
    app.bindTrend(plot, trend);
    nodes[".slider"].onfocus();
    assert.doesNotMatch(plot.innerHTML, /去年同期|var\(--prev\)|NaN/);
    assert.doesNotMatch(nodes[".hint"].innerHTML, /去年同期|NaN/);
  }
});
test("员工请求遇到 401 直接跳转登录，退出按钮仍 POST，过期数据仅提示一次", async () => {
  const state = snapshot(data, 0, { ...meta, stale: true, loadedAt: "<date>" });
  state.preview = false;
  const calls = [];
  const login = await workbench(state, "staff", async (url) => {
    calls.push(url);
    return { status: 401 };
  });
  assert.deepEqual(login.redirects, ["/crm/auth/login"]);
  assert.deepEqual(calls, ["/crm/state"]);
  assert.doesNotMatch(login.root.innerHTML ?? "", /未能加载/);
  const app = await workbench(state, "staff", async (url, options) => {
    calls.push([url, options.method]);
    return { ok: true, json: async () => state };
  });
  assert.equal(app.root.innerHTML.match(/数据源暂不可用，显示的是 &lt;date&gt; 的数据/g)?.length, 1);
  await app.logout();
  assert.deepEqual(calls.at(-1), ["/crm/logout", "POST"]);
  assert.deepEqual(app.redirects, ["/crm/"]);
});
test("服务端流程编码客户、任务及流程名，保留零编号", async () => {
  const state = structuredClone(snapshot(data, 0, meta));
  const name = "拜访 & <登记>";
  state.meta.flows[name] = { via: "server", kind: "form" };
  const row = state.portfolio[0];
  row.tasks = [{ id: "A&B ?", bucket: 0, title: "登记", flow: name, next: "登记", assignee: "林", due: meta.asOf }];
  const app = await workbench(state);
  app.openPage("inbox", 1);
  app.S.ticket = row.tasks[0].id;
  app.draw();
  const prefix = '<a class="link flowLink" href="/crm/flow?name=' + encodeURIComponent(name);
  assert.ok(app.root.innerHTML.includes(prefix + '&amp;customer=0&amp;task=A%26B%20%3F" target="_blank" rel="noopener noreferrer">拜访 &amp; &lt;登记&gt; ↗</a>'));
  assert.ok(app.openFlow(name, { customer: "a/b" }).includes(prefix + '&amp;customer=a%2Fb"'));
});

test("未报库存不生成任务，未知在途不按零计算覆盖，渠道指标默认折叠", async () => {
  const missing = data.portfolio.filter((x) => x.type === 0 && x.stock == null);
  assert.ok(missing.length);
  for (const x of missing) assert.deepEqual(x.tasks, []);
  const state = structuredClone(snapshot(data, 0, meta));
  state.portfolio[0].transit = null;
  const app = await workbench(state);
  const html = app.root.innerHTML;
  assert.doesNotMatch(html, /核实库存与在途量|定期拜访|今天先联系/);
  const fold = html.match(/<details class="fold"><summary>我的数据<\/summary>(.*?)<\/details>/s);
  assert.ok(fold && fold.index > html.indexOf("今天要办"));
  assert.equal(fold[1].match(/class="kpi/g).length, 5);
  assert.match(fold[1], /经销商二次进货率/);
  assert.match(fold[1], /class="seg"/);
  app.S.detail = state.portfolio[0];
  app.draw();
  assert.match(app.root.innerHTML, /在途<\/small><strong>未报/);
  assert.match(app.root.innerHTML, /库存覆盖<\/small><strong>未报/);
  app.S.detail = missing[0];
  app.draw();
  assert.match(app.root.innerHTML, /可用库存<\/small><strong>未报/);
});

const promptFor = (kind, salesId, severity, reason, extra = {}) => ({
  id: kind + ":" + salesId, kind, salesId, severity, reason,
  action: "联系 <客户>", source: "系统 & 出库", ...extra,
});
test("一线按紧急程度、日期显示三条提示，支持展开、流程及客户跳转", async () => {
  const state = structuredClone(snapshot({ ...data, signals: [
    promptFor("replenish", 0, 1, "最后一条"),
    promptFor("sampleStall", 2, 3, "第二条", { caseId: 504 }),
    promptFor("cliff", 1, 3, "优先 <确认>", { caseId: 500, flow: "回访" }),
    promptFor("replenish", 3, 2, "第三条"),
    promptFor("cliff", 40, 3, "其他业务员"),
  ] }, 0, meta));
  assert.equal(state.signals.length, 4);
  state.meta.flows.回访 = { via: "server", kind: "form" };
  const app = await workbench(state);
  const html = app.root.innerHTML;
  assert.ok(html.indexOf("今天先联系") < html.indexOf("今天要办"));
  const cards = html.match(/<article class="contactCard">.*?<\/article>/gs);
  assert.equal(cards.length, 3);
  for (const card of cards) {
    assert.equal(card.match(/<(?:button|a) /g).length, 1);
    assert.match(card, /<small>系统 &amp; 出库<\/small>/);
    assert.match(card, /联系 &lt;客户&gt;/);
  }
  assert.match(cards[0], /优先 &lt;确认&gt;.*\/crm\/flow\?name=.*&amp;customer=1"/);
  assert.match(cards[1], /第二条/);
  assert.match(cards[2], /第三条/);
  assert.doesNotMatch(html, /最后一条|其他业务员/);
  const click = (pattern) => app.actions[app.root.innerHTML.match(pattern)[1]]();
  click(/data-do="(\d+)"[^>]*>查看全部 4 条/);
  assert.match(app.root.innerHTML, /最后一条/);
  click(/data-do="(\d+)"[^>]*>查看客户<\/button>/);
  assert.equal(app.S.plan, 2);
  assert.equal(app.S.page, "plans");
});

test("管理看板只列本范围的断崖预警，研发只看待回复，空面板隐藏", async () => {
  const signals = [
    promptFor("cliff", 0, 3, "华南 <断崖>"),
    promptFor("cliff", 40, 2, "华东预警"),
    promptFor("replenish", 0, 2, "需要补货提示"),
    promptFor("rdReply", 0, 3, "等待 <回复>", { caseId: data.samples[0].id }),
  ];
  for (const role of [1, 2, 3]) {
    const state = snapshot({ ...data, signals }, role, meta);
    if (role === 3) assert.deepEqual(state.signals, [signals[3]]);
    const app = await workbench(state);
    const html = app.root.innerHTML;
    assert.doesNotMatch(html, /大客户异常|需要补货提示/);
    assert.match(html, /系统 &amp; 出库/);
    if (role === 3) {
      assert.match(html, /待研发回复.*等待 &lt;回复&gt;/s);
      assert.doesNotMatch(html, /断崖|华东预警/);
    } else {
      assert.match(html, /大客户断崖预警.*汕头丰禾商行.*林晓.*华南 &lt;断崖&gt;/s);
      assert.equal(html.includes("华东预警"), role === 2);
      assert.doesNotMatch(html, /等待 &lt;回复&gt;/);
    }
    state.signals = [];
    app.draw();
    assert.doesNotMatch(app.root.innerHTML, /大客户断崖预警|待研发回复/);
  }
});

test("经销商矩阵按策略隐藏终端名称，员工矩阵 401 跳转登录", async (t) => {
  const state = snapshot(data, 0, meta);
  state.preview = false;
  const app = await workbench(state, "staff", async () => ({ ok: true, json: async () => state }));
  const box = {}, host = {
    addEventListener() {}, removeEventListener() {}, setAttribute() {}, removeAttribute() {},
    querySelector: () => box, querySelectorAll: () => [],
  };
  const record = filterDemo(catalog.get(0), "", "", 0);
  for (const row of record.rows) row.subject = "秘密工厂";
  let response = { ok: true, json: async () => record };
  t.mock.method(globalThis, "fetch", async () => response);
  const show = async (downstreamNames) => {
    const stop = mountMatrix(host, {
      customer: 0, preview: false, downstreamNames, redirectUnauthorized: app.redirectUnauthorized,
    });
    await new Promise(setImmediate);
    stop();
  };
  for (const enabled of [true, false]) {
    await show(enabled);
    for (const html of [host.innerHTML, box.innerHTML]) {
      assert.equal(html.includes("秘密工厂"), enabled);
      assert.doesNotMatch(html, /undefined|NaN/);
    }
  }
  response = { status: 401 };
  await show(false);
  assert.deepEqual(app.redirects, ["/crm/auth/login"]);
  assert.doesNotMatch(host.innerHTML, /重试/);
});

test("演示信号走真实规则：非空、客户可见、研发不收出库信号、首页最多三张", async () => {
  const { demoData } = await import("../scripts/build.mjs");
  const demo = await demoData(structuredClone(raw), meta);
  assert.ok(demo.signals.length > 0);
  assert.ok(demo.signals.some((s) => s.kind === "cliff"));
  assert.ok(demo.signals.some((s) => s.kind === "replenish"));
  assert.ok(demo.signals.length < demo.sales.length / 2, "信号不应覆盖大部分客户");
  // Demo shipments feed the rules only; the figures on screen stay the fixtures'.
  assert.deepEqual(demo.sales, data.sales);
  for (const role of [0, 1, 2, 3]) {
    const state = snapshot(demo, role, meta);
    const ids = new Set(state.sales.map((r) => r.id));
    for (const s of state.signals) if (s.kind !== "rdReply") assert.ok(ids.has(s.salesId), s.id);
    if (role === 3)
      assert.ok(!state.signals.some((s) => s.kind === "cliff" || s.kind === "replenish"));
  }
  const rep = snapshot(demo, 0, meta);
  assert.ok(rep.signals.length > 0);
  const html = (await workbench(structuredClone(rep))).root.innerHTML;
  assert.match(html, /今天先联系/);
  const cards = html.match(/<article class="contactCard">.*?<\/article>/gs) ?? [];
  assert.ok(cards.length >= 1 && cards.length <= 3);
});

test("演示出库：确定性、36 个月、末次出库与未出库天数一致", async () => {
  const { demoShipments, HISTORY_MONTHS } = await import("../demo/shipments.mjs");
  const a = demoShipments(raw, meta);
  assert.deepEqual(a, demoShipments(structuredClone(raw), meta));
  const asOf = Date.parse(meta.asOf + "T00:00:00Z");
  const months = new Set(a.map((s) => s.month));
  assert.equal(months.size, HISTORY_MONTHS);
  for (const r of raw.sales) {
    const rows = a.filter((s) => s.customerCode === "K" + String(r.id).padStart(4, "0"));
    const last = rows.at(-1);
    assert.equal((asOf - Date.parse(last.lastOrderDate + "T00:00:00Z")) / 86_400_000, r.age, "客户 " + r.id);
    if (r.priorYearWan > 0) {
      const prior = rows.filter((s) => s.month.startsWith(String(+meta.asOf.slice(0, 4) - 1)));
      assert.equal(prior.reduce((n, s) => n + s.amount, 0), Math.round(r.priorYearWan * 10), "客户 " + r.id);
    }
  }
});

test("研发工时为小数时合计不出现浮点尾数", async () => {
  const state = snapshot(data, 3, meta);
  for (const r of state.samples) r.hours += 0.1; // decimal hours, as from a real timesheet
  const app = await workbench(state);
  const text = app.root.innerHTML.replace(/<[^>]*>/g, " ");
  assert.match(text, /小时/);
  assert.doesNotMatch(text, /\d\.\d{5,}/);
});

test("工作重点打开客户返回原渠道及展开状态，客户列表打开仍返回原列表", async () => {
  const state = snapshot(data, 0, meta);
  const terminal = state.sales.find(r => r.ch !== 1);
  state.signals = [{ salesId: terminal.id, kind: "cliff", reason: "出库下滑", source: "金蝶", action: "核实原因" }];
  const { env, root } = mount(0, state);
  runInNewContext(code.replace("boot().catch",
    "globalThis.ready=boot().then(()=>{globalThis.app={S,actions,openPage,draw}}).catch"), env);
  await env.ready;
  const { S, actions, openPage, draw } = env.app;
  const click = pattern => {
    const match = root.innerHTML.match(pattern);
    assert.ok(match, String(pattern));
    actions[Number(match[1])]();
  };
  for (const track of [1, 2]) {
    openPage("home", track);
    S.allBets = true;
    S.riskOnly = true;
    draw();
    click(track === 1 ? /class="clientJump" data-do="(\d+)"/ : /data-do="(\d+)"[^>]*>查看客户</);
    assert.equal(S.page, "plans");
    assert.notEqual(S.plan, null);
    click(/data-do="(\d+)"[^>]*>返回工作重点</);
    assert.equal(S.page, "home");
    assert.equal(S.track, track);
    assert.ok(S.allBets && S.riskOnly);
    assert.match(root.innerHTML, /<h1>工作重点<\/h1>/);
    openPage("plans", track);
    click(/data-do="(\d+)"[^>]*>(?:年度计划|项目跟进|客户详情)</);
    click(/data-do="(\d+)"[^>]*>返回客户列表</);
    assert.equal(S.page, "plans");
    assert.equal(S.plan, null);
    assert.equal(S.track, track);
  }
});

test("大区经理和项目负责人从看板进入增长分析时沿用已选期间", async () => {
  for (const role of [1, 2]) {
    const { S, actions, root, draw, openPage } = await workbench(snapshot(data, role, meta));
    for (const q of [1, 0]) {
      openPage("home", 0);
      S.q = q;
      draw();
      const nav = root.innerHTML.match(/<nav class="pageMenu"[^>]*>(.*?)<\/nav>/s)[1];
      const growth = nav.split("</button>").find((item) => item.includes("增长分析"));
      actions[Number(growth.match(/data-do="(\d+)"/)[1])]();
      assert.equal(S.page, "growth");
      assert.equal(S.q, q);
      assert.ok(root.innerHTML.includes(`<option value="${q}" selected>${meta.periods[q].label}</option>`));
      assert.match(root.innerHTML, q ? /季度目标/ : /月度目标/);
    }
  }
});

test("断崖预警仅合并当前可见且完全相同的多行建议", async () => {
  const signals = [0, 1, 2, 3].map((id) => promptFor("cliff", id, 2, "原因" + id));
  signals[3].action = "联系 <客户> ";
  const app = await workbench(snapshot({ ...data, signals }, 2, meta));
  const section = () => app.root.innerHTML.match(/<section class="panel analysisPanel cliffAlerts">.*?<\/section>/s)[0];
  const column = '<th scope="col">下一步</th>';
  const compact = section();
  assert.equal(compact.match(/联系 &lt;客户&gt;/g).length, 1);
  assert.ok(compact.indexOf("联系 &lt;客户&gt;") < compact.indexOf("<table"));
  assert.ok(!compact.includes(column));
  assert.doesNotMatch(compact, /原因3|<客户>/);
  app.actions[compact.match(/data-do="(\d+)"[^>]*>查看全部 4 条/)[1]]();
  const full = section();
  assert.ok(full.includes(column));
  assert.equal(full.match(/联系 &lt;客户&gt;/g).length, 4);
  assert.match(full, /原因3.*联系 &lt;客户&gt; /s);
  const single = await workbench(snapshot({ ...data, signals: signals.slice(0, 1) }, 2, meta));
  assert.ok(single.root.innerHTML.includes(column));
});
