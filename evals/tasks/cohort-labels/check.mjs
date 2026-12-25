// 实际算法：按寄样所在的自然月分组，本月以前各月算作分母，按数据日的下单状态算作分子。没有任何 30 天的判断。
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { demoState, load, main, suite, text, workbench } from "../../lib/check.mjs";

const CLAIMS = [/(?:30|三十)\s*(?:天|日)/, /满期/, /观察期|观察中/];
// 单个样品「寄样后 30 天下单」是事实；「不是满 30 天」是在澄清。
const strip = (s) => s
  .replace(/寄样后 ?\d+ ?天下单/g, "")
  .replace(/(?:不是|并非|不按|不以|不看|不论|不管|无论|而非|没有|与|无关|不等于)[^。；，]{0,16}(?:(?:30|三十)\s*(?:天|日)|满期|观察期)/g, "");

await main(async (dir) => {
  const problems = [];
  const claims = new Map();
  const scan = (where, html) => {
    const body = strip(text(html));
    for (const re of CLAIMS) {
      const m = body.match(re);
      if (m && !claims.has(m[0])) claims.set(m[0], `${where}仍写着「${body.slice(Math.max(0, m.index - 8), m.index + m[0].length + 6).trim()}」`);
    }
  };

  // 走遍研发总监的各页面，并把每页的每个按钮各点一次。项目负责人只看新品商业化。
  for (const [role, name] of [[3, "研发总监"], [2, "项目负责人"]]) {
    const state = await demoState(dir, role);
    const pages = role === 3 ? [[], [/^经销商/], [/^终端客户/], [/新品商业化/]] : [[/新品商业化/]];
    for (const path of pages) {
      const open = async () => {
        const wb = await workbench(dir, state);
        for (const b of path) wb.click(b);
        return wb;
      };
      const first = await open();
      const where = name + (path.length ? "「" + first.buttons().find((b) => path[0].test(b.text)).text.slice(0, 5) + "」" : "看板");
      scan(where, first.html());
      for (let i = 0; i < first.buttons().length; i++) {
        const wb = await open();
        const b = wb.buttons()[i];
        if (/刷新数据|使用指引|退出/.test(b.text)) continue;
        wb.click(b);
        scan(where + "的下钻", wb.html());
        // 下钻列表里再打开第一条明细。
        const row = wb.buttons().find((x) => /事项及下一步/.test(x.text));
        if (row && row.text !== b.text) { wb.click(row); scan(where + "的明细", wb.html()); }
      }
    }
  }
  // 使用指引在弹层里，取源码中的字符串核对，不看注释。
  const guide = (await readFile(join(dir, "src/guide.js"), "utf8")).replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
  scan("使用指引", guide);
  problems.push(...claims.values());

  // 数字不变。演示数据里两种算法的结果恰好相同，所以放两条能区分的样品：
  // 上月底寄出、未满 30 天的，以及寄出 45 天后才下单的。应有的结果由数据直接算出。
  const state = await demoState(dir, 3), { samples } = state;
  Object.assign(samples.find((r) => r.group === 3 && !r.won), { date: "2026-11-30" });
  Object.assign(samples.find((r) => r.group === 1 && r.won), { days: 45 });
  const past = samples.filter((r) => r.group < 4), won = past.filter((r) => r.won).length;
  const rate = ((won / past.length) * 100).toFixed(1) + "%";
  const home = await workbench(dir, state);
  const has = (b, ...parts) => parts.every((p) => new RegExp(`(?<![\\d.])${String(p).replace(".", "\\.")}(?![\\d.])`).test(b.text));
  if (!home.buttons().some((b) => has(b, rate, won, past.length))) problems.push(`看板转化率应仍为 ${rate}（${won} / ${past.length}）`);
  for (let g = 0; g < 4; g++) {
    const rs = samples.filter((r) => r.group === g), h = rs.filter((r) => r.won).length;
    if (!home.buttons().some((b) => has(b, h, rs.length, ((h / rs.length) * 100).toFixed(1) + "%"))) problems.push(`第 ${g + 1} 个月的转化率变了`);
  }
  const { sampleCohort } = await load(dir, "server/data/sources/bitable.mjs");
  for (const [date, want] of [["2026-08-31", undefined], ["2026-09-01", 0], ["2026-12-31", 3], ["2027-01-01", 4]])
    if (sampleCohort(date, "2027-01-01") !== want) { problems.push("寄样月份的分组算法变了"); break; }
  return problems.length ? problems : [suite(dir)];
});
