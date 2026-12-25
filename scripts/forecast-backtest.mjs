#!/usr/bin/env node
// Walk-forward backtest of 本月落点 on the seeded SYNTHETIC dataset (fictional data).
//
//   node scripts/forecast-backtest.mjs [--seeds 7,11,23,42,101] [--customers 1400] [--months 36] [--json]
//
// For every past month with at least FORECAST_POLICY.warmupMonths complete months
// before it, the month is forecast as of the day before it starts, from earlier data
// only (the same forecastMonth() the app runs), and compared with what was shipped.
// Against it, on the same months: copy last month, average of the last three months,
// same month last year. Error = summed absolute miss ÷ summed actual (WMAPE);
// bias = summed (forecast − actual) ÷ summed actual.
//
// What this cannot say:
//   - Mid-month accuracy. Shipments are monthly aggregates: a past month cannot be cut
//     at day 15, so neither the engine nor a run-rate baseline can be replayed mid-month.
//   - Anything about a real company. The generator's customers reorder on a steady
//     cycle with random jitter; real ones do not have to. See docs/forecast.md.
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { generate } from "../server/data/sources/synthetic.mjs";
import { assemble } from "../server/data/service.mjs";
import { buildModel, forecastMonth, firstDay, monthKey, FORECAST_POLICY } from "../server/data/forecast.mjs";

export const METHODS = ["system", "last", "avg3", "sameMonthLastYear"];
const GROUPS = { 合计: [1, 2, 3], 经销商: [1], 终端: [2, 3] };

/** @returns {{seed:string, months:object[], summary:object}} one row per replayed month, and WMAPE/bias per group × method */
export function backtest(options = {}) {
  const { dataset, vm } = assemble(generate(options));
  const model = buildModel(dataset, vm);
  const { customers, totals, firstMonth, month } = model;
  const total = (chs, mi) => chs.reduce((s, ch) => s + (totals.get(ch).get(mi) ?? 0), 0);
  const months = [];
  for (let t = firstMonth + FORECAST_POLICY.warmupMonths; t < month; t++) {
    const f = forecastMonth(model, t, firstDay(t) - 1);
    const byChannel = { 1: 0, 2: 0, 3: 0 };
    for (const c of customers) byChannel[c.ch] += f.rows.get(c.id)?.expected ?? 0;
    const row = { month: monthKey(t), shown: f.curve && !f.unknown, groups: {} };
    for (const [name, chs] of Object.entries(GROUPS))
      row.groups[name] = {
        actual: total(chs, t),
        system: chs.reduce((s, ch) => s + byChannel[ch], 0),
        last: total(chs, t - 1),
        avg3: (total(chs, t - 1) + total(chs, t - 2) + total(chs, t - 3)) / 3,
        sameMonthLastYear: t - 12 >= firstMonth ? total(chs, t - 12) : null,
      };
    months.push(row);
  }
  // `all`: every replayed month. `shown`: months the app would have shown a number for
  // (a festival month without an earlier season is hidden, so it is not the app's miss).
  const summary = {};
  for (const scope of ["all", "shown"])
    for (const name of Object.keys(GROUPS))
      for (const method of METHODS) {
        let miss = 0, signed = 0, actual = 0, n = 0;
        for (const m of months) {
          const g = m.groups[name];
          if ((scope === "shown" && !m.shown) || g[method] === null) continue;
          miss += Math.abs(g[method] - g.actual);
          signed += g[method] - g.actual;
          actual += g.actual;
          n++;
        }
        summary[[scope, name, method].join("/")] = { n, wmape: n ? miss / actual : null, bias: n ? signed / actual : null };
      }
  return { seed: String(options.seed ?? 7), months, summary };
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
  if (values.json) console.log(JSON.stringify(runs.map(({ seed, summary }) => ({ seed, summary })), null, 1));
  else {
    const pct = (x) => (x === null ? "—" : (x * 100).toFixed(1) + "%");
    const label = { system: "系统推算", last: "照搬上月", avg3: "近 3 月平均", sameMonthLastYear: "去年同月" };
    for (const [scope, title] of [["shown", "界面会显示落点的月份"], ["all", "全部可回放月份（含无上年节日可比的月份）"]]) {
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
    console.log("\n月度聚合无法回放月中推算，表中只有月初推算。模拟数据的准确度不代表真实数据。");
  }
}
