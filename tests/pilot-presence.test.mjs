// 缺数据就不显示：页面、菜单、面板和卡片是否出现，由服务端按数据集的实际内容
// 判定（meta.has），前端不靠空数组猜。全部为虚构的模拟数据。
import { test } from "node:test";
import assert from "node:assert/strict";
import { PRESENCE, presenceOf } from "../server/data/presence.mjs";
import { assemble } from "../server/data/service.mjs";
import { createFixtureSource } from "../server/data/sources/fixture.mjs";
import { pilotService, renderStaff } from "./support/pilot-shape.mjs";

const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const pilot = await pilotService();
const full = await pilotService({ shape: false });
const snap = async (world, role) => world.service.snapshot(await world.principalOf(role));

test("服务端只下发固定名称的布尔值", async () => {
  const has = (await snap(pilot, 0)).meta.has;
  assert.deepEqual(Object.keys(has), Object.keys(PRESENCE));
  for (const v of Object.values(has)) assert.equal(typeof v, "boolean");
  for (const name of Object.keys(PRESENCE)) assert.doesNotMatch(name, /cost|profit|margin|成本|利润|毛利/i);
  // 四个岗位拿到同一份判定：它描述数据集，不描述某个人的客户。
  for (const role of [1, 2, 3]) assert.deepEqual((await snap(pilot, role)).meta.has, has);
});

test("演示数据集每一项都有来源（出库汇总除外，演示不走出库推导）", async () => {
  const raw = await createFixtureSource({ env: { CRM_ALLOW_FIXTURE: "1" } }).load();
  const { shipments, ...rest } = assemble(raw).vm.meta.has;
  assert.equal(shipments, false);
  assert.deepEqual([...new Set(Object.values(rest))], [true]);
});

test("试点形态的数据集：按实际内容逐项判定", async () => {
  assert.deepEqual((await snap(pilot, 2)).meta.has, {
    shipments: true, caseTasks: false, customerTasks: true, catalog: false, families: false,
    customerTargets: false, dealerPlans: false, terminalPlans: false, price: false, interval: false,
    trends: false, dealerStock: false, terminalUsage: false, dealerDev: true, projects: true,
    stageDays: false, production: false, samples: true, sampleHours: false, sampleOrders: false,
  });
  // 空表和缺表同样判为没有；一行有值即为有。
  const empty = presenceOf({ engagements: [], samples: [], customerMetrics: [], shipments: null });
  assert.deepEqual([...new Set(Object.values(empty))], [false]);
  assert.equal(presenceOf({ samples: [{ hours: 0 }] }).sampleHours, true);
  assert.equal(presenceOf({ engagements: [{ type: 0, stock: null, sold: null }] }).dealerStock, false);
  assert.equal(presenceOf({ engagements: [{ type: 0, stock: 12, sold: null }] }).dealerStock, true);
  assert.equal(presenceOf({ customerMetrics: [{ guidePrice: 9 }] }).price, false);
});

test("一线业务：没有来源的菜单、面板和卡片不出现，也不提示补数据", async () => {
  const { app, html } = await renderStaff(await snap(pilot, 0));
  const seen = [];
  for (const track of [1, 2]) {
    app.openPage("home", track);
    seen.push(text(html()));
    const customer = app.sales().find((r) => (track === 1 ? r.ch === 1 : r.ch !== 1));
    if (customer) {
      app.openPage("plans", track, customer.id);
      seen.push(text(html()));
    }
  }
  const all = seen.join("\n");
  assert.match(all, /工作重点/);
  assert.match(all, /我的客户/);
  assert.match(all, /个人月目标/);
  // 试点底座有拜访记录的下一步（customerTasks），待办页能列出它：待办事项和今天要办保留。
  assert.match(all, /待办事项/);
  for (const gone of ["经营分析", "成品 × 我方产品", "存量异常", "应补未补", "用量下降", "本月新增有效经销商", "本月新增量产项目"])
    assert.ok(!all.includes(gone), gone + " 不应出现");
  assert.doesNotMatch(all, /请补充|请填写|请更新|请录入/);
  // 旧状态指向已隐藏的页面时回到工作重点，而不是一张空页面。
  for (const page of ["analysis"]) {
    app.openPage(page, 1);
    assert.match(text(html()), /工作重点.*查找客户/, page);
    assert.doesNotMatch(text(html()), /暂无待办数据|产品族渗透/);
  }
});

test("大区经理与项目负责人：库存、用量、价格、趋势和两张专题页不出现", async () => {
  for (const role of [1, 2]) {
    const { app, html } = await renderStaff(await snap(pilot, role));
    const seen = [text(html())];
    app.S.expandSales = true;
    app.draw();
    seen.push(text(html()));
    for (const track of [1, 2]) {
      app.chooseTrack(track);
      seen.push(text(html()));
    }
    const all = seen.join("\n");
    assert.match(all, /目标达成/);
    assert.match(all, role === 1 ? /团队目标达成率/ : /产品经营概览/);
    assert.match(all, /经销商开发|新商进度/);
    assert.match(all, /项目阶段/);
    for (const gone of ["增长分析", "新品商业化", "订单趋势", "净出库额趋势", "需优先补货", "库存积压", "库存未报", "用量下降", "近期用量", "价格实现率"])
      assert.ok(!all.includes(gone), "岗位 " + role + "：" + gone + " 不应出现");
    // 没有补货间隔字段，但服务端按出库节奏给出了补货提示：卡片保留，统计的就是业务员首页那一批。
    if (role === 1) assert.match(all, /补货偏晚客户 \d+ 户 .*与业务员首页提示同源/);
  }
});

test("研发总监：没有工时来源时不显示工时，试样清单和转化率照常", async () => {
  const { app, html } = await renderStaff(await snap(pilot, 3));
  const all = text(html());
  assert.match(all, /前四个月试样转化率/);
  assert.match(all, /试样跟进/);
  assert.match(all, /试样项数占比/);
  for (const gone of ["累计研发投入", "按产品看投入", "项目工时占比", "新品商业化", "NaN"])
    assert.ok(!all.includes(gone), gone + " 不应出现");
  app.detail(app.samples()[0]);
  assert.ok(!text(html()).includes("累计工时"));
});

test("来源齐全的数据集不受影响：同一套界面照常出现", async () => {
  const rep = await renderStaff(await snap(full, 0));
  assert.match(text(rep.html()), /经营分析/);
  assert.match(text(rep.html()), /存量异常/);
  const lead = await renderStaff(await snap(full, 2));
  lead.app.S.expandSales = true;
  lead.app.draw();
  for (const kept of ["增长分析", "新品商业化", "价格实现率"]) assert.ok(text(lead.html()).includes(kept), kept);
  const rd = await renderStaff(await snap(full, 3));
  assert.match(text(rd.html()), /累计研发投入/);
});
