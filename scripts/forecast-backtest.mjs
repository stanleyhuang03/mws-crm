#!/usr/bin/env node
// Walk-forward backtest of 本月落点 on the seeded SYNTHETIC dataset (fictional data).
//
//   node scripts/forecast-backtest.mjs [--seeds 7,11,23,42,101] [--customers 1400] [--months 36] [--json]
//
// For every past month with at least FORECAST_POLICY.warmupMonths complete months
// before it, the month is forecast as of the day before it starts, from earlier data
// only (the same forecastMonth() the app runs), and compared with what was shipped.
// Methods, on the same months:
//   rhythm  the customers' reorder rhythm (forecastMonth)
//   last    copy last month            avg3  average of the last three months
//   sameMonthLastYear
//   used    what the screen would have shown: per channel (经销 / 终端), rhythm where its
//           record over the up to 12 months BEFORE that month beat copying last month,
//           otherwise last month. Chosen from earlier months only, so this row is the
//           honest record of the whole procedure, choice included.
// Error = summed absolute miss ÷ summed actual (WMAPE); bias = summed (forecast − actual) ÷ summed actual.
// Also printed: how often orders given a chance of p % at month start did arrive that month.
//
// What this cannot say:
//   - Mid-month accuracy. Shipments are monthly aggregates: a past month cannot be cut
//     at day 15, so neither method can be replayed mid-month.
//   - Anything about a real company. The generator's customers reorder on a steady
//     cycle with random jitter; real ones do not have to. See docs/forecast.md.
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { generate } from "../server/data/sources/synthetic.mjs";
import { assemble } from "../server/data/service.mjs";
import { buildModel, forecastMonth, firstDay, monthKey, FORECAST_POLICY } from "../server/data/forecast.mjs";
import { monthIndex } from "../server/data/signals.mjs";

export const METHODS = ["used", "rhythm", "last", "avg3", "sameMonthLastYear"];
const CHANNELS = { 经销商: [1], 终端: [2, 3] };
const GROUPS = { 合计: ["经销商", "终端"], 经销商: ["经销商"], 终端: ["终端"] };
const P = FORECAST_POLICY;

/**
 * @param {object} [options] generator options (seed, customers, months)
 * @param {{dataset:object, vm:object}} [assembled] a prepared dataset instead of a generated one
 * @returns {{seed:string, months:object[], summary:object, calibration:{from:number, n:number, said:number, came:number}[]}}
 *   one row per replayed month; WMAPE/bias per group × method; arrival odds said vs observed in tenths
 */
export function backtest(options = {}, assembled = assemble(generate(options))) {
  const { dataset, vm } = assembled;
  const model = buildModel(dataset, vm);
  const { customers, totals, firstMonth, month } = model;
  const total = (chs, mi) => chs.reduce((s, ch) => s + (totals.get(ch).get(mi) ?? 0), 0);
  const months = [];
  const calibration = Array.from({ length: 10 }, (_, i) => ({ from: i * 10, n: 0, said: 0, came: 0 }));
  for (let t = firstMonth + P.warmupMonths; t < month; t++) {
    const f = forecastMonth(model, t, firstDay(t) - 1);
    const shown = f.curve && !f.unknown;
    const byChannel = { 1: 0, 2: 0, 3: 0 };
    for (const c of customers) {
      const row = f.rows.get(c.id);
      byChannel[c.ch] += row?.expected ?? 0;
      if (!shown || !row?.rhythm || row.chance === null) continue;
      const bucket = calibration[Math.min(9, Math.floor(row.chance * 10))];
      bucket.n++;
      bucket.said += row.chance;
      bucket.came += (c.months.get(t)?.orders ?? 0) > 0 ? 1 : 0;
    }
    // What the app could look back on when it forecast month t: judged months among the 12 before it.
    const before = months.filter((m) => m.shown && monthIndex(m.month) >= t - P.trackMonths);
    const row = { month: monthKey(t), shown, channels: {} };
    for (const [name, chs] of Object.entries(CHANNELS)) {
      const x = (row.channels[name] = {
        actual: total(chs, t),
        rhythm: chs.reduce((s, ch) => s + byChannel[ch], 0),
        last: total(chs, t - 1),
        avg3: (total(chs, t - 1) + total(chs, t - 2) + total(chs, t - 3)) / 3,
        sameMonthLastYear: t - 12 >= firstMonth ? total(chs, t - 12) : null,
      });
      const miss = (k) => before.reduce((s, m) => s + Math.abs(m.channels[name][k] - m.channels[name].actual), 0);
      x.method = before.length >= P.minTrackMonths && miss("rhythm") < miss("last") ? "rhythm" : "last";
      x.used = x[x.method];
    }
    row.groups = {};
    for (const [name, parts] of Object.entries(GROUPS)) {
      const g = (row.groups[name] = {});
      for (const k of ["actual", ...METHODS])
        g[k] = parts.some((p) => row.channels[p][k] === null) ? null : parts.reduce((s, p) => s + row.channels[p][k], 0);
    }
    months.push(row);
  }
  // `all`: every replayed month. `shown`: months the app would have shown a number for
  // (a festival month without an earlier season is hidden, so it is not the app's miss).
  // `recent`: the latest 12 shown months, the window the screen itself reports.
  const summary = {};
  const shownMonths = months.filter((m) => m.shown);
  const scopes = { all: months, shown: shownMonths, recent: shownMonths.slice(-P.trackMonths) };
  for (const [scope, list] of Object.entries(scopes))
    for (const name of Object.keys(GROUPS))
      for (const method of METHODS) {
        let miss = 0, signed = 0, actual = 0, n = 0;
        for (const m of list) {
          const g = m.groups[name];
          if (g[method] === null) continue;
          miss += Math.abs(g[method] - g.actual);
          signed += g[method] - g.actual;
          actual += g.actual;
          n++;
        }
        summary[[scope, name, method].join("/")] = { n, wmape: n ? miss / actual : null, bias: n ? signed / actual : null };
      }
  const picked = (name) => shownMonths.filter((m) => m.channels[name].method === "rhythm").length;
  return {
    seed: String(options.seed ?? 7), months, summary, calibration,
    rhythmMonths: { 经销商: picked("经销商"), 终端: picked("终端"), of: shownMonths.length },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      seeds: { type: "string", default: "7,11,23,42,101" },
      customers: { type: "string" },
      months: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const num = (v) => (v === undefined ? undefined : Number(v));
  const runs = values.seeds.split(",").map((seed) => backtest({ seed, customers: num(values.customers), months: num(values.months) }));
  if (values.json) console.log(JSON.stringify(runs.map(({ seed, summary, calibration, rhythmMonths }) => ({ seed, summary, calibration, rhythmMonths })), null, 1));
  else {
    const pct = (x) => (x === null ? "—" : (x * 100).toFixed(1) + "%");
    const label = { used: "界面所用（逐月按此前记录选定）", rhythm: "按补货节奏", last: "照搬上月", avg3: "近 3 月平均", sameMonthLastYear: "去年同月" };
    for (const [scope, title] of [
      ["shown", "界面会显示落点的月份"],
      ["recent", "其中最近 12 个月（界面自己报告的窗口）"],
      ["all", "全部可回放月份（含无上年节日可比的月份）"],
    ]) {
      console.log(`\n${title}：偏差（偏向），模拟数据\n`);
      console.log("| 范围 | 方法 | " + runs.map((r) => "种子 " + r.seed).join(" | ") + " |");
      console.log("| --- | --- | " + runs.map(() => "---:").join(" | ") + " |");
      for (const name of Object.keys(GROUPS))
        for (const method of METHODS)
          console.log(`| ${name} | ${label[method]} | ` + runs.map((r) => {
            const s = r.summary[[scope, name, method].join("/")];
            return `${pct(s.wmape)}（${s.bias > 0 ? "+" : ""}${pct(s.bias)}，${s.n} 月）`;
          }).join(" | ") + " |");
    }
    console.log("\n界面选用「按补货节奏」的月份数（其余月份用照搬上月）\n");
    console.log("| 渠道 | " + runs.map((r) => "种子 " + r.seed).join(" | ") + " |");
    console.log("| --- | " + runs.map(() => "---:").join(" | ") + " |");
    for (const name of Object.keys(CHANNELS))
      console.log(`| ${name} | ` + runs.map((r) => `${r.rhythmMonths[name]} / ${r.rhythmMonths.of}`).join(" | ") + " |");
    console.log("\n把握是否可信：月初给出的把握 → 当月实际到货的比例（各种子合并）\n");
    console.log("| 给出的把握 | 订单数 | 平均把握 | 实际到货 |");
    console.log("| --- | ---: | ---: | ---: |");
    for (let i = 0; i < 10; i++) {
      const b = runs.reduce((s, r) => ({ n: s.n + r.calibration[i].n, said: s.said + r.calibration[i].said, came: s.came + r.calibration[i].came }), { n: 0, said: 0, came: 0 });
      if (b.n) console.log(`| ${i * 10}%–${i * 10 + 10}% | ${b.n} | ${pct(b.said / b.n)} | ${pct(b.came / b.n)} |`);
    }
    console.log("\n月度聚合无法回放月中推算，表中只有月初推算。模拟数据的准确度不代表真实数据。");
  }
}
