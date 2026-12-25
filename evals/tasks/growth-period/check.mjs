import { demoState, main, suite, workbench } from "../../lib/check.mjs";

await main(async (dir) => {
  const problems = [];
  for (const [role, name] of [[1, "大区经理"], [2, "项目负责人"]]) {
    const state = await demoState(dir, role);
    for (const track of [null, /^经销商$/, /^终端客户$/])
      for (const q of ["1", "0"]) {
        const label = `${name}选${q === "1" ? "季度" : "月度"}`;
        const wb = await workbench(dir, state);
        if (track) wb.click(track);
        // 先切到另一个期间再切回来，避免只有默认值碰巧正确。
        wb.select("q", q === "1" ? 0 : 1);
        wb.select("q", q);
        wb.click(/增长分析/);
        if (wb.selected("q") !== q) {
          problems.push(`${label}后进入增长分析，期间变了`);
          continue;
        }
        const arrived = wb.html();
        wb.select("q", q); // 在增长分析里手动选同一期间，内容应一致
        if (wb.html() !== arrived) problems.push(`${label}后进入增长分析，下拉框对了但内容是另一个期间`);
        wb.select("q", q === "1" ? 0 : 1);
        if (wb.selected("q") === q || wb.html() === arrived) problems.push(`${label}后进入增长分析，期间不能再切换`);
      }
  }
  return problems.length ? [...new Set(problems)] : [suite(dir)];
});
