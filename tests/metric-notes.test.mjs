// 指标口径 must describe what the code computes. Each sentence checked here is
// tied to a figure recomputed from the demo data, so a change of rule without a
// change of text (or the reverse) fails.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { assemble, demoData, snapshot } from "../scripts/build.mjs";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url)));
const meta = await json("../demo/masterdata.json");
const data = await demoData(await json("../demo/fixtures.json"), meta);
const code = await assemble();
const strip = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " | ").replace(/(\s*\|\s*)+/g, " | ");

async function mount(role, patch = {}) {
  const root = { dataset: { view: "static" }, addEventListener() {}, querySelector: () => null, getBoundingClientRect: () => ({ top: 0 }) };
  const state = structuredClone(snapshot(data, role, { ...meta, ...patch }));
  const env = {
    document: { getElementById: () => root }, URL, location: { hash: "", origin: "http://localhost" },
    fetch: async () => ({ ok: true, json: async () => state }),
  };
  runInNewContext(code.replace("boot().catch", "globalThis.ready=boot().then(()=>{globalThis.app={S,openPage,draw,actions,sales:()=>sales,portfolio:()=>portfolio,samples:()=>samples}}).catch"), env);
  await env.ready;
  const app = env.app;
  app.text = () => strip(root.innerHTML);
  app.html = () => root.innerHTML;
  app.notes = () => [...root.innerHTML.matchAll(/<p class="rule">([\s\S]*?)<\/p>/g)].map((m) => m[1]);
  app.state = state;
  return app;
}
const guide = async (role, patch) => {
  const app = await mount(role, patch);
  app.openPage("home", role === 0 ? 2 : 0);
  app.S.info = true;
  app.draw();
  return app;
};

test("管理岗位的指标口径不再写代码没有做的事", async () => {
  for (const role of [1, 2]) {
    const notes = (await guide(role)).notes();
    assert.equal(notes.length, 7);
    const all = notes.join("\n");
    // Statements the code never implemented.
    for (const gone of ["单列，不能据此认定为新客户", "未分解至渠道", "同品最近三次补货间隔的中位数", "间隔从上次补货签收算起", "接单和签收分开统计"])
      assert.equal(all.includes(gone), false, gone);
    assert.match(notes[0], /只在本期有订单的客户同样计入合计和同比/);
    assert.match(notes[1], /目标取当前范围内名下有客户的业务员的月目标之和，季度为月目标的 3 倍；只看单一渠道时不显示目标/);
    assert.match(notes[1], /增长分析页的目标是客户目标之和/);
    // One due line everywhere (interval × policy.signals.lateRatio); the home
    // cards still derive their own interval, so the counts may differ.
    assert.match(notes[2], /距最近一次订单日期的天数超过到期线的经销客户，到期线 = 源数据给出的该客户补货间隔 × 1\.5 倍/);
    assert.match(notes[2], /数据中没有签收日期/);
    assert.match(notes[2], /两处规则不完全相同/);
  }
});

test("口径随数据口径变化：折算基期和净出库", async () => {
  const plain = (await guide(2)).notes()[0];
  assert.match(plain, /同比对比去年相同日期区间/);
  const prorated = (await guide(2, { dataQuality: { priorYear: true, baseline: "prorated" } })).notes()[0];
  assert.match(prorated, /上年同月金额乘以已过天数占比/);
  assert.doesNotMatch(prorated, /相同日期区间/);
  const shipped = await guide(1, { amountBasis: "net-shipments" });
  assert.match(shipped.notes()[0], /净出库额按金蝶销售出库金额扣除退货汇总/);
  assert.match(shipped.notes()[2], /距最近一次出库日期的天数/);
  assert.doesNotMatch(shipped.notes().join(""), /签收算起|订单额按有效订单/);
});

test("口径中的目标说法与页面数字一致", async () => {
  // "目标取…业务员的月目标之和，季度为月目标的 3 倍": recompute and find it on the board.
  const app = await guide(2);
  const owners = [...new Set(app.sales().map((r) => r.p))];
  const month = owners.reduce((a, p) => a + meta.monthlyTargets[p], 0);
  const one = (x) => (Math.round(x * 10) / 10).toFixed(1);
  app.S.expandSales = true;
  app.draw();
  assert.match(app.text(), new RegExp("目标 " + one(month / 10).replace(".", "\\.") + " 万"));
  app.S.q = 1;
  app.draw();
  assert.match(app.text(), new RegExp("目标 " + one((month * 3) / 10).replace(".", "\\.") + " 万"));
  // "只看单一渠道时不显示目标"
  app.openPage("home", 1);
  assert.doesNotMatch(app.text(), /目标达成率/);
});

test("业务员有自己的指标口径，逐条对应首页的数字", async () => {
  const app = await mount(0);
  for (const track of [1, 2]) {
    app.openPage("home", track);
    assert.equal(app.notes().length, 0, "collapsed by default");
    const toggle = [...app.html().matchAll(/<button[^>]*class="quietLink"[^>]*data-do="(\d+)"[^>]*>指标口径<\/button>/g)];
    assert.equal(toggle.length, 1, "one 指标口径 entry on the rep home");
    app.actions[Number(toggle[0][1])]();
    const notes = app.notes();
    assert.equal(notes.length, 6);
    const all = notes.join("\n");
    for (const figure of ["个人月目标", "时间进度", "应补未补", "用量下降", "经销商二次进货率", "项目转首单率", "本月新增有效经销商", "本月新增量产项目", "今天先联系"])
      assert.ok(all.includes(figure), figure);
    assert.match(app.html(), />收起口径</);
  }

  // "成交 N 户为本月订单额大于零的客户数", "项目转首单率 = 首单跟踪及以后 ÷ 寄样待评及以后"
  app.openPage("home", 2);
  const mine = app.sales().filter((r) => r.p === app.S.person && r.ch !== 1);
  assert.match(app.text(), new RegExp("成交 " + mine.filter((r) => r.now[0] > 0).length + " 户"));
  const projects = app.portfolio().filter((r) => r.p === app.S.person && r.type === 3);
  const sampled = projects.filter((r) => r.stage >= 1).length, ordered = projects.filter((r) => r.stage >= 5).length;
  assert.ok(sampled > 0);
  assert.match(app.text(), new RegExp(`项目转首单率 \\| ${((ordered / sampled) * 100).toFixed(1).replace(".", "\\.")}% \\| 按项目阶段 · 首单 ${ordered} / 寄样 ${sampled} 项`));
});

test("按项目阶段的比率和按试样记录的比率名称不同，各自写明统计对象", async () => {
  const front = code;
  assert.equal(front.includes("试样转订单率"), false, "old rep name");
  assert.equal(front.includes("寄样转首单率"), false, "old funnel name");
  // Rep card and funnel: one name, one definition (project stage).
  const rep = await mount(0);
  rep.openPage("funnel", 2);
  const projects = rep.portfolio().filter((r) => r.p === rep.S.person && r.type === 3);
  const sampled = projects.filter((r) => r.stage >= 1).length, ordered = projects.filter((r) => r.stage >= 5).length;
  assert.match(rep.text(), new RegExp(`项目转首单率 \\| ${((ordered / sampled) * 100).toFixed(1).replace(".", "\\.")}% \\| 按项目阶段 · 首单 ${ordered} / 寄样 ${sampled} 项`));
  // R&D: by sample record, and its note says how it differs.
  const rd = await guide(3);
  assert.match(rd.text(), /前四个月试样转化率/);
  const mature = rd.samples().filter((r) => r.group < 4);
  assert.match(rd.text(), new RegExp(`已下单 ${mature.filter((r) => r.won).length} / 共 ${mature.length} 项`));
  const notes = rd.notes().join("\n");
  assert.match(notes, /试样转化率 = 标为已下单的试样记录数 ÷ 试样记录数/);
  assert.match(notes, /「项目转首单率」按项目阶段统计，与此不是同一指标/);
  assert.match((await guide(0)).notes().join("\n"), /「试样转化率」按试样记录统计，与项目转首单率不是同一指标/);
});
