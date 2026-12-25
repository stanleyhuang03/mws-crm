#!/usr/bin/env node
// Pilot-sized replay of the signal rules on invented customers with known truth.
//
//   node scripts/signal-replay.mjs [--seeds 7,11,23] [--visit-rate 0] [--json]
//                                  [--set key=value ...]   (policy.signals overrides)
//
// 5 reps × 60 customers, replayed day by day (2026-09-15 .. 2026-12-15) through
// the real pipeline. Stops and step-downs are injected here, so every card-day
// can be scored as "customer with a real problem" or "healthy customer".
//
// READ THIS BEFORE QUOTING A NUMBER: the order pattern is an assumption, not
// data. Order timing varies by 25% of the cycle (60% for one customer in ten),
// 70% of dealers stock up before 春节 and 40% before 中秋. Real order patterns
// were not available. Use the output to compare rule variants on the same
// book, not as a forecast of what a real rep will see.
//
// --visit-rate p: on each day a rep files a 拜访记录 for a customer that shows a
// shipment card with probability p (seeded), unless one was filed in the last
// 30 days. Also an assumption; 0 = nobody ever files one.
import { parseArgs } from "node:util";
import { run, rng, num, iso } from "../tests/signal-scenarios.lib.mjs";

const { values } = parseArgs({
  options: {
    seeds: { type: "string", default: "7,11,23" },
    "visit-rate": { type: "string", default: "0" },
    set: { type: "string", multiple: true, default: [] },
    json: { type: "boolean", default: false },
  },
});
const SEEDS = values.seeds.split(",").map(Number);
const VISIT_RATE = Number(values["visit-rate"]);
const signals = values.set.length
  ? Object.fromEntries(values.set.map((kv) => kv.split("=")).map(([k, v]) => [k, Number(v)]))
  : undefined;

const REPS = ["S1", "S2", "S3", "S4", "S5"], PER_REP = 60;
const FROM = "2024-01-02", EVAL0 = "2026-09-15", EVAL1 = "2026-12-15";
const CNY = ["2025-01-29", "2026-02-17"], MID = ["2025-10-06", "2026-09-25"];
const sorted = (a) => [...a].sort((x, y) => x - y);
const med = (a) => (a.length ? sorted(a)[Math.floor((a.length - 1) / 2)] : 0);
const q = (a, p) => (a.length ? sorted(a)[Math.min(a.length - 1, Math.floor(p * a.length))] : 0);

function book(seed) {
  const r = rng(seed), customers = [], docs = [], truth = new Map();
  for (let i = 0; i < REPS.length * PER_REP; i++) {
    const code = "K" + String(i + 1).padStart(3, "0"), channel = r.next() < 0.6 ? 1 : r.next() < 0.6 ? 2 : 3;
    const annual = 300 * Math.exp(1.2 * r.normal()); // 千元 a year; median 30 万
    const cycle = Math.round((annual > 3000 ? 7 : annual > 1000 ? 14 : annual > 400 ? 21 : annual > 150 ? 30 : 50) * (0.85 + 0.3 * r.next()));
    const jitter = r.next() < 0.1 ? 0.6 : 0.25, stocker = channel === 1 && r.next() < 0.7, midStocker = channel === 1 && r.next() < 0.4;
    const t = { cycle, annual, channel, kind: "healthy" };
    const u = r.next();
    if (u < 0.04) Object.assign(t, { kind: "stop", at: num("2026-09-01") + Math.floor(r.next() * 60) });
    else if (u < 0.07) Object.assign(t, { kind: "step", at: num("2026-08-15") + Math.floor(r.next() * 45) });
    truth.set(code, t);
    customers.push({ code, name: "示例户" + code, channel, ownerCode: REPS[i % REPS.length] });
    let d = num(FROM) + Math.floor(r.next() * cycle);
    while (d <= num(EVAL1)) {
      if (t.kind === "stop" && d > t.at) break;
      let amount = ((annual * cycle) / 365) * Math.exp(0.3 * r.normal()), skip = 0;
      for (const f of CNY.map(num)) {
        if (d > f - 4 && d < f + 8) d = f + 8 + Math.floor(r.next() * 5); // holiday: nothing ships
        if (stocker && d >= f - 14 && d <= f - 4 && cycle <= 30) { amount *= 2.2; skip = 30; }
      }
      for (const f of MID.map(num)) if (midStocker && d >= f - 16 && d <= f - 3 && cycle <= 30) { amount *= 1.8; skip = cycle; }
      if (t.kind === "step" && d > t.at) amount *= 0.55;
      docs.push({ customer: code, date: iso(d), amount: Math.round(amount * 100) / 100 });
      d += Math.max(1, Math.round(cycle * (1 + jitter * r.normal()))) + skip;
    }
  }
  return { customers, docs, truth };
}

const part = (s) => s.kind === "replenish" ? ["补货" + (s.severity === 3 ? "·严重" : "·到期")]
  : s.kind !== "cliff" ? []
    : [/未出库/.test(s.reason) && "断崖·迟到", /环比/.test(s.reason) && "断崖·环比", /两个季度/.test(s.reason) && "断崖·季度"].filter(Boolean);

const out = [];
for (const seed of SEEDS) {
  const { customers, docs, truth } = book(seed);
  const days = [];
  for (let d = num(EVAL0); d <= num(EVAL1); d++) days.push(iso(d));
  const owner = new Map(customers.map((c) => [c.code, c.ownerCode]));
  const bad = (c, day) => { const t = truth.get(c); return t.kind !== "healthy" && num(day) > t.at; };
  const vr = rng(seed * 7919 + 1), visits = [], lastVisit = new Map();

  const perRepDay = [], fa = {}, hit = {}, firstCard = new Map(), episodes = new Map(), monthEdge = {};
  let faDays = 0, hitDays = 0, prev = new Set();
  for (const asOf of days) {
    const l = run({ customers, docs, asOf, reps: REPS, visits, signals }).list;
    const today = new Set(l.map((s) => s.customer));
    for (const rep of REPS) perRepDay.push(l.filter((s) => owner.get(s.customer) === rep).length);
    for (const s of l) {
      const isBad = bad(s.customer, asOf);
      isBad ? hitDays++ : faDays++;
      for (const p of part(s)) { const m = isBad ? hit : fa; m[p] = (m[p] ?? 0) + 1; }
      if (isBad && !firstCard.has(s.customer)) firstCard.set(s.customer, asOf);
      if (!isBad) {
        const e = episodes.get(s.customer) ?? [];
        if (!prev.has(s.customer) || !e.length) e.push(1); else e[e.length - 1]++;
        episodes.set(s.customer, e);
      }
      if (VISIT_RATE > 0 && !(num(asOf) - (lastVisit.get(s.customer) ?? -1e9) < 30) && vr.next() < VISIT_RATE) {
        lastVisit.set(s.customer, num(asOf));
        visits.push({ customerCode: s.customer, date: asOf });
      }
    }
    if (/-(30|31|01|02|10)$/.test(asOf) && asOf.slice(8) !== "31" || asOf.endsWith("10-31")) monthEdge[asOf.slice(5)] = l.length;
    prev = today;
  }
  const eps = [...episodes.values()].flat();
  const stops = [...truth].filter(([, t]) => t.kind === "stop"), steps = [...truth].filter(([, t]) => t.kind === "step");
  const caught = (list) => list.filter(([c]) => firstCard.has(c));
  const label = ([, t]) => `${t.channel === 1 ? "经销" : "终端"}${Math.round(t.annual / 10)}万/${t.cycle}天`;
  const delayDays = caught(stops).map(([c, t]) => num(firstCard.get(c)) - Math.max(t.at, num(EVAL0)));
  const delayCycles = caught(stops).map(([c, t]) => (num(firstCard.get(c)) - Math.max(t.at, num(EVAL0))) / t.cycle);
  out.push({
    seed, customers: customers.length, days: days.length,
    cardsPerRepDay: { median: med(perRepDay), p90: q(perRepDay, 0.9), max: Math.max(...perRepDay) },
    cardDays: { healthy: faDays, real: hitDays, healthyShare: Math.round((100 * faDays) / (faDays + hitDays || 1)) },
    healthyCustomersCarded: episodes.size, healthyEpisodes: eps.length, episodeMedianDays: med(eps),
    stops: { total: stops.length, caught: caught(stops).length, delayDaysMedian: med(delayDays), delayCyclesMedian: +med(delayCycles).toFixed(1), missed: stops.filter(([c]) => !firstCard.has(c)).map(label) },
    steps: { total: steps.length, caught: caught(steps).length, missed: steps.filter(([c]) => !firstCard.has(c)).map(label) },
    falseByTrigger: fa, hitByTrigger: hit, monthEdge, visitsFiled: visits.length,
  });
}

if (values.json) console.log(JSON.stringify(out, null, 1));
else {
  console.log(`回放假设：下单时点按周期的 25% 波动，无真实订单分布；拜访登记率 ${VISIT_RATE}${signals ? "；策略覆盖 " + JSON.stringify(signals) : ""}`);
  for (const o of out) {
    console.log(`seed ${o.seed}: 每人每天卡片 中位 ${o.cardsPerRepDay.median}（九成日子 ≤ ${o.cardsPerRepDay.p90}，最多 ${o.cardsPerRepDay.max}）；卡片·天 健康 ${o.cardDays.healthy} / 真有事 ${o.cardDays.real}，健康占 ${o.cardDays.healthyShare}%；健康客户被报 ${o.healthyCustomersCarded} 户 ${o.healthyEpisodes} 回（每回中位 ${o.episodeMedianDays} 天）`);
    console.log(`   真停单 ${o.stops.caught}/${o.stops.total}，停单到首卡 中位 ${o.stops.delayDaysMedian} 天（${o.stops.delayCyclesMedian} 个周期），未报 ${JSON.stringify(o.stops.missed)}；真降量 ${o.steps.caught}/${o.steps.total}，未报 ${JSON.stringify(o.steps.missed)}`);
    console.log(`   健康客户卡片·天按触发项 ${JSON.stringify(o.falseByTrigger)}；真有事 ${JSON.stringify(o.hitByTrigger)}`);
    console.log(`   月界前后同一批客户的卡片数 ${JSON.stringify(o.monthEdge)}${VISIT_RATE > 0 ? "；登记拜访 " + o.visitsFiled + " 次" : ""}`);
  }
}
