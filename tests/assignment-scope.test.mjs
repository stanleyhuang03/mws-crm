import test from "node:test";
import assert from "node:assert/strict";
import { scopeAssignments } from "../server/data/assignment-scope.mjs";

const identity = { tenantKey: "demo", staffCode: "U1", active: true };
const sales = { ...identity, from: 100, until: 200, duty: "sales", channel: 2, customerCode: "001" };
const app = { ...sales, duty: "application", projectCode: "P1" };
const rd = { ...app, duty: "rd" };
const row = {
  id: "T1", tenantKey: "demo", channel: 2, kind: "sample", customerCode: "001", projectCode: "P1",
  status: "待试样", due: "2026-02-05", version: "V2", milestone: "已受理", promisedDate: "2026-02-06",
  customerName: "示例客户", applicationScenario: "复热", testConditions: "条件待确认",
  assignees: { application: "U1", rd: "U1" }, formula: "private", privateNote: "private",
};
const run = (grants, patch = {}) => scopeAssignments({ identity, grants, now: 100, items: [row], ...patch });

test("销售看到打样里程碑，技术资料和未知字段不返回", () => {
  assert.deepEqual(run([sales]), [{
    id: "T1", kind: "sample", status: "待试样", due: "2026-02-05", version: "V2",
    sales: { customerCode: "001", customerName: "示例客户", milestone: "已受理", promisedDate: "2026-02-06" },
  }]);
  const [entry] = run([sales], {items:[{...row, milestone:{private:"secret"}}]});
  assert.ok(!("milestone" in entry.sales));
});

test("授权有效期左闭右开，停用、错租户及无范围默认拒绝", () => {
  assert.equal(run([sales], {now:199}).length, 1);
  for (const now of [99, 200, NaN, null]) assert.deepEqual(run([sales], { now }), []);
  for (const patch of [{active:false}, {staffCode:"U2"}, {tenantKey:"other"}]) {
    assert.deepEqual(run([sales], { identity:{...identity,...patch} }), []);
  }
  for (const patch of [{customerCode:undefined},{channel:0},{projectCode:""},{active:false},
    {duty:"unknown"},{tenantKey:"other"},{staffCode:"U2"},{until:null}]) {
    assert.deepEqual(run([{...sales,...patch}]), []);
  }
});

test("客户、项目、渠道、职责不可跨授权拼接", () => {
  assert.deepEqual(run([{...sales, channel:1}, {...sales, customerCode:"002"},
    {...app,projectCode:"P2"}, {...rd,customerCode:"002"}]), []);
  assert.deepEqual(run([app], {items:[{...row,kind:"sale"}]}), []);
  assert.deepEqual(run([rd], {items:[{...row,tenantKey:"other"}]}), []);
  assert.deepEqual(run([sales], {items:[{...row,channel:1}]}), []);
});

test("应用和研发按任务独立分派，兼岗只返回一个事项", () => {
  const result = run([app, sales, app, rd]);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].application, {projectCode:"P1",applicationScenario:"复热"});
  assert.deepEqual(result[0].rd, {projectCode:"P1",testConditions:"条件待确认"});
  assert.deepEqual(result[0].sales,run([sales])[0].sales);
  const [onlyApp] = run([app,rd], {items:[{...row,assignees:{application:"U1",rd:"U2"}}]});
  assert.ok(onlyApp.application && !onlyApp.sales && !onlyApp.rd);
  assert.deepEqual(run([app,rd], {items:[{...row,assignees:{}}]}), []);
  assert.deepEqual(run([sales], {items:[row,{...row,customerCode:"002"}]}), []);
});

test("离线演示的 32 种分派组合不串渠道且兼岗不重复", async()=>{
 const {snapshots}=await import("../scripts/assignment-preview.mjs");
 const cases=snapshots();
 assert.equal(cases.length,32);
 cases.forEach((rows,i)=>{
  assert.equal(rows.length,Number(!!(i&1))+Number(!!(i&2))+Number(!!(i&28)));
  for(const [j,id] of ["T-01","T-02","T-03"].entries()){
   const row=rows.find(r=>r.id===id);
   assert.equal(!!row?.sales,!!(i&(1<<j)));
   assert.equal(!!row?.application,j===2&&!!(i&8));
   assert.equal(!!row?.rd,j===2&&!!(i&16));
  }
 });
});
