// 样品属于客户：一线业务看到本人客户的样品，大区经理看到本区客户的样品，不再更宽。
// 两侧都要证明：该看到的看得到，不该看到的一条也没有。全部为虚构的模拟数据。
import { test } from "node:test";
import assert from "node:assert/strict";
import { SYNTHETIC_TENANT } from "../server/data/sources/synthetic.mjs";
import { pilotService, renderStaff } from "./support/pilot-shape.mjs";

const world = await pilotService({ customers: 400, shape: false });
const { service, tables } = world;
const snapOf = async (staff) => service.snapshot(await service.principal({ openId: staff.openId, tenantKey: SYNTHETIC_TENANT }));
const lead = await snapOf(tables.staff.find((s) => s.role === 2 && s.openId));
const key = (s) => [s.client, s.date, s.product, s.sampleNumber].join("|");
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("项目负责人与研发总监：范围不变，仍是全部样品", async () => {
  const rd = await snapOf(tables.staff.find((s) => s.role === 3 && s.openId));
  assert.ok(lead.samples.length > 20);
  assert.equal(rd.samples.length, lead.samples.length);
  assert.ok(lead.samples.some((s) => "hours" in s));
});

test("一线业务：只有本人客户的样品，一条不多、一条不少", async () => {
  const reps = tables.staff.filter((s) => s.role === 0 && !s.engineer && s.openId && s.active !== false);
  let seen = 0, withSamples = 0;
  for (const rep of reps) {
    const snap = await snapOf(rep);
    const mine = new Set(snap.sales.map((r) => r.id));
    const expected = lead.samples.filter((s) => s.p === snap.person);
    assert.deepEqual(snap.samples.map(key).sort(), expected.map(key).sort(), rep.code);
    for (const s of snap.samples) {
      assert.equal(s.p, snap.person);
      assert.ok(mine.has(s.baseId), "样品的客户必须在本人客户行内");
      assert.ok(!("hours" in s), "研发工时不下发给业务员");
    }
    seen += snap.samples.length;
    if (snap.samples.length) withSamples++;
  }
  assert.ok(withSamples >= 2, "至少两名业务员名下有样品，才构成对照");
  // 全部业务员合计不超过全量，且没有人拿到全量。
  assert.ok(seen <= lead.samples.length);
});

test("一线业务：别人客户的样品不可见，包括同一区域的同事", async () => {
  const reps = tables.staff.filter((s) => s.role === 0 && !s.engineer && s.openId && s.active !== false);
  const snaps = await Promise.all(reps.map(snapOf));
  const a = snaps.find((s) => s.samples.length);
  const b = snaps.find((s) => s.samples.length && s.person !== a.person && s.region === a.region) ?? snaps.find((s) => s.samples.length && s.person !== a.person);
  const theirs = new Set(b.samples.map(key));
  assert.ok(theirs.size > 0);
  for (const s of a.samples) assert.ok(!theirs.has(key(s)) || s.p === b.person);
  assert.ok(!JSON.stringify(a.samples).includes(b.samples[0].client) || a.sales.some((r) => r.client === b.samples[0].client));
});

test("大区经理：只有本区客户的样品；其他区域的一条也没有", async () => {
  const managers = tables.staff.filter((s) => s.role === 1 && s.openId && s.active !== false);
  const sizes = [];
  for (const m of managers) {
    const snap = await snapOf(m);
    const expected = lead.samples.filter((s) => s.area === snap.region);
    assert.deepEqual(snap.samples.map(key).sort(), expected.map(key).sort(), m.code);
    assert.ok(snap.samples.every((s) => s.area === snap.region && !("hours" in s)));
    const mine = new Set(snap.sales.map((r) => r.id));
    assert.ok(snap.samples.every((s) => mine.has(s.baseId)));
    sizes.push(snap.samples.length);
  }
  assert.ok(sizes.some((n) => n > 0));
  assert.ok(sizes.every((n) => n < lead.samples.length), "没有哪个大区拿到全部样品");
});

test("浏览器传什么都不改变范围：快照只取决于登录身份", async () => {
  const rep = tables.staff.find((s) => s.role === 0 && !s.engineer && s.openId);
  const principal = await service.principal({ openId: rep.openId, tenantKey: SYNTHETIC_TENANT });
  const forged = await service.snapshot({ ...principal, role: 2, person: 99, region: 99 });
  const honest = await service.snapshot(principal);
  assert.deepEqual(forged.samples, honest.samples);
  assert.equal(forged.role, 0);
});

test("界面：业务员在客户详情看到这位客户的样品和等待天数", async () => {
  const reps = tables.staff.filter((s) => s.role === 0 && !s.engineer && s.openId && s.active !== false);
  for (const rep of reps) {
    const snap = await snapOf(rep);
    const sample = snap.samples.find((s) => !s.won && !s.done) ?? snap.samples[0];
    if (!sample) continue;
    const { app, html } = await renderStaff(snap);
    const customer = snap.sales.find((r) => r.id === sample.baseId);
    app.openPage("plans", customer.ch === 1 ? 1 : 2, customer.id);
    const page = text(html());
    assert.match(page, /样品/);
    assert.ok(page.includes(sample.date));
    assert.ok(page.includes("飞书样品记录 · 截至 " + snap.meta.asOf));
    assert.doesNotMatch(page, /undefined|NaN|工时/);
    // 没有样品的客户不出现空面板。
    const none = snap.sales.find((r) => !snap.samples.some((s) => s.baseId === r.id));
    if (none) {
      app.openPage("plans", none.ch === 1 ? 1 : 2, none.id);
      assert.doesNotMatch(text(html()), /飞书样品记录/);
    }
    return;
  }
  assert.fail("没有业务员名下有样品");
});
