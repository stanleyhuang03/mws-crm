import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runNode,
  runWithAdvisor,
  registerNode,
  dealerHint,
} from "../src/intelligence.js";
import { template } from "../contracts/ai-node.example.mjs";
import { mount } from "../src/catalog/matches.js";

const lead = Object.freeze({
  row: { source: "目录" },
  link: {
    basis: "产品线索",
    branch: true,
    status: "lead",
    question: "谁负责？",
  },
});
const stages = { firstOrder: 3, repeat: 6 };
test("目录、采购路径假设和反证都不能变成客户事实", () => {
  for (const route of [-1, 0, 1, 2]) {
    const answer = runNode("cross-sell", { ...lead, route });
    assert.equal(answer.confidence, "待核实");
    assert.doesNotMatch(answer.next, /安排寄样|申请样品|已成交/);
  }
  assert.equal(runNode("cross-sell", {}).state, "unknown");
  assert.equal(
    runNode("cross-sell", {
      ...lead,
      route: 2,
      link: { ...lead.link, status: "hold" },
    }).state,
    "hold",
  );
  assert.equal(
    runNode("cross-sell", {
      ...lead,
      link: { ...lead.link, status: "supplied", evidenceKind: "catalog" },
    }).state,
    "lead",
  );
  for (const status of ["supplied", "need", "testing"])
    assert.equal(
      runNode("cross-sell", { ...lead, link: { ...lead.link, status } }).state,
      status,
    );
});
test("新商只提供拜访建议，保留缺失值，冲突优先", () => {
  const check = (stage, extra = {}) =>
    runNode("dealer-intake", {
      stages,
      row: { stage, stores: 2, launch: 10, ...extra },
    });
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6].map((i) => check(i).state),
    [
      "screen",
      "territory",
      "pilot",
      "launch",
      "sell-through",
      "reorder",
      "repeat",
    ],
  );
  assert.equal(check(3, { conflict: true }).state, "blocked");
  assert.equal(check(3, { stores: null }).state, "coverage");
  assert.equal(check(4, { done: true }).state, "closed");
  assert.equal(check(-1).state, "audit");
  assert.doesNotMatch(
    dealerHint({ stage: 3, stores: null, launch: null }, stages),
    /null|undefined|NaN|[0-9]+ 个网点/,
  );
});
test("可注册新节点，拒绝重复注册或缺少证据的输出", () => {
  registerNode("trial-date", template);
  assert.equal(runNode("trial-date", { received: true }).state, "received");
  assert.throws(() => registerNode("trial-date", template));
  registerNode("invalid-output", { ...template, decide: () => ({}) });
  assert.throws(() => runNode("invalid-output", {}));
});
test("可选排序器仅接收意图与状态，超时、越权或无效输出回退规则", async () => {
  const input = {
    row: { source: "敏感来源" },
    link: { ...lead.link, basis: "敏感证据", question: "敏感问题" },
  };
  const baseline = runNode("cross-sell", input);
  const pick = { node: "cross-sell", version: 1, index: 1 };
  let packet;
  const result = await runWithAdvisor("cross-sell", input, (x) => {
    packet = x;
    return pick;
  });
  assert.doesNotMatch(JSON.stringify(packet), /敏感/);
  assert.equal(result.question, baseline.questions[1]);
  assert.equal(result.next, baseline.next);
  for (const adapter of [
    null,
    () => ({ ...pick, stage: 2 }),
    () => ({ ...pick, index: 99 }),
    () => ({ ...pick, version: 0 }),
    () => {
      throw Error();
    },
    () => new Promise(() => {}),
  ]) {
    assert.deepEqual(
      await runWithAdvisor("cross-sell", input, adapter, { timeoutMs: 5 }),
      baseline,
    );
  }
});
test("矩阵按当前空间取数，过时的未授权响应不能触发重定向", async (t) => {
  const requests = [];
  t.mock.method(
    globalThis,
    "fetch",
    (url) => new Promise((resolve) => requests.push({ url, resolve })),
  );
  const root = { dataset: { view: "staff", space: "staff-test" } };
  const host = {
    closest: () => root,
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    removeAttribute() {},
  };
  let count = 0;
  const stop = mount(host, {
    customer: 4,
    preview: false,
    redirectUnauthorized: () => {
      count++;
      return true;
    },
  });
  assert.match(requests[0].url, /^\/crm\/staff-test\/matches\?/);
  root.dataset.space = "staff";
  requests[0].resolve({ status: 401 });
  await new Promise(setImmediate);
  assert.equal(count, 0);
  stop();
});
