// 信号场景集：每个场景写明老业务的预期判断，经真实规则逐日重放后比对。
// 规则仍判错的窗口登记在 KNOWN_GAPS（signal-scenarios.data.mjs），作为已知缺口保留。
import test from "node:test";
import assert from "node:assert/strict";
import { run, anchor, replayWindow } from "./signal-scenarios.lib.mjs";
import { scenarios, merged, cardChecks, stockChecks, KNOWN_GAPS, TALLY } from "./signal-scenarios.data.mjs";
import * as rules from "../src/caseRules.js";

const results = [];
const check = (r, label) => {
  const gap = KNOWN_GAPS[r.key];
  const got = `${r.verdict}（${r.cards}/${r.days} 天有卡${r.sample ? "，例：" + r.sample.asOf + " " + r.sample.reason : ""}）`;
  if (gap) {
    assert.notEqual(r.verdict, "对", `${label}：规则已经判对，请从 KNOWN_GAPS 删除 ${r.key}`);
    assert.equal(r.verdict, gap.verdict, `${label}：已知缺口的表现变了，实际 ${got}`);
  } else assert.equal(r.verdict, "对", `${label}：实际 ${got}`);
};

for (const s of scenarios) {
  for (const w of s.windows) {
    const key = s.id + "@" + w.from;
    const gap = KNOWN_GAPS[key];
    const title = `${s.id} ${s.name} ｜ ${w.from}..${w.to} 应${w.want === "quiet" ? "安静" : "有卡"}：${w.why}`;
    test(title + (gap ? ` ｜ 已知缺口（${gap.verdict}）：${gap.needs}` : ""), () => {
      const r = replayWindow(s, w);
      results.push(r);
      check(r, s.id);
    });
  }
}

const A = anchor("2024-01-02", "2027-01-31");
for (const asOf of merged.days) {
  const key = merged.id + "@" + asOf;
  const gap = KNOWN_GAPS[key];
  test(`${merged.id} ${merged.name} ｜ ${asOf} 应安静：${merged.why}` + (gap ? ` ｜ 已知缺口（${gap.verdict}）：${gap.needs}` : ""), () => {
    const hit = run({ customers: [...merged.customers, A.customer], docs: [...merged.docs, ...A.docs], asOf })
      .list.filter((x) => x.customer.startsWith("M-"));
    const r = { key, verdict: hit.length ? "误报" : "对", cards: hit.length, days: 1, sample: hit[0] && { ...hit[0], asOf } };
    results.push(r);
    check(r, merged.id);
  });
}

test("场景集总成绩与记账一致，已知缺口清单没有多余的键", () => {
  const tally = { 对: 0, 误报: 0, 漏报: 0, 晚报: 0 };
  for (const r of results) tally[r.verdict]++;
  assert.deepEqual(tally, TALLY);
  const keys = new Set(results.map((r) => r.key));
  for (const k of Object.keys(KNOWN_GAPS)) assert.ok(keys.has(k), `KNOWN_GAPS 中的 ${k} 不对应任何场景窗口`);
});

// 卡片检查：某一天、某一张卡对不对（对的人、能关闭、不自相矛盾）。
for (const c of cardChecks) {
  test(`${c.id} ${c.name} ｜ ${c.why}` + (c.gap ? ` ｜ 已知缺口：${c.gap}` : ""), () => {
    const { list, vm } = run(c.world);
    const got = list.map((s) => `${s.customer} ${s.kind}/${s.severity} ${s.reason}`).join(" | ") || "没有卡片";
    if (c.gap) assert.equal(c.ok(list, vm), false, `${c.id}：规则已经符合预期，请删除 gap。实际：${got}`);
    else assert.equal(c.ok(list, vm), true, `${c.id}：实际：${got}`);
  });
}

// 同一家经销商：首页的补货信号与存量跟进页的库存判断不能给出相反的动作。
for (const c of stockChecks) {
  test(`${c.id} 经销商补货到期，${c.name} ｜ ${c.why}`, () => {
    const { list, vm } = run(c.world);
    rules.useLateRatio(vm.meta.policy.signals.lateRatio);
    const s = list.find((x) => x.customer === "D1" && x.kind === "replenish");
    assert.ok(s, "应有一张补货卡");
    const row = vm.portfolio.find((x) => x.type === 0);
    assert.equal(c.ok(s, row, rules), true, `信号：${rules.signalAction(s, row)} ｜ 存量页：${rules.block(row)} / ${rules.advice(row)}`);
  });
}
