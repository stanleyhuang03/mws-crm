import { demoState, main, suite, workbench } from "../../lib/check.mjs";

await main(async (dir) => {
  const state = await demoState(dir, 0);
  // 每个渠道放 4 条提醒，这样「查看全部」才会出现。
  state.signals = state.sales.map((r, i) => ({
    id: "sig" + i, salesId: r.id, kind: "cliff", severity: 2, reason: "出库下滑", source: "金蝶出库", action: "核实原因",
  }));
  const problems = [];
  const back = (wb) => wb.buttons().filter((b) => /返回|回到/.test(b.text));

  for (const [track, name] of [[/^经销商$/, "经销商"], [/^终端客户$/, "终端客户"]]) {
    const start = async (expand) => {
      const wb = await workbench(dir, state);
      wb.click(track);
      if (expand) for (const b of [/^全部 \d+ 项$/, /^查看全部 \d+ 条$/, /存量异常.*展开/]) if (wb.buttons().some((x) => b.test(x.text))) wb.click(b);
      return wb;
    };
    const openList = (wb) => {
      wb.click(/我的客户/);
      const list = wb.html();
      wb.click(/^(年度计划|项目跟进|客户详情)$/);
      return list;
    };
    // 首页上通往客户页的两种入口：提醒卡片的「查看客户」和推进项里的客户名。
    const entries = { "提醒卡片": (b) => b.text === "查看客户", "客户名": (b) => /clientJump/.test(b.attrs) };
    for (const [entry, match] of Object.entries(entries))
      for (const expand of [true, false]) {
        const wb = await start(expand);
        const target = wb.buttons().filter(match).at(-1);
        if (!target) {
          if (track.test("经销商") || entry === "提醒卡片") throw Error(`${name}首页没有「${entry}」入口`);
          continue;
        }
        const home = wb.html();
        const where = `${name}首页从${entry}进入客户`;
        wb.click(target);
        const [button] = back(wb);
        if (!button) { problems.push(where + "，没有返回按钮"); continue; }
        if (/列表/.test(button.text)) problems.push(where + "，按钮仍写着返回列表");
        wb.click(button);
        if (!wb.html().includes("<h1>工作重点</h1>")) problems.push(where + "，返回后不在工作重点");
        else if (wb.html() !== home) problems.push(where + `，返回后${expand ? "展开状态或渠道变了" : "页面与离开时不同"}`);
      }

    // 从列表进入仍返回列表，包括先从首页进过一次客户的情况。
    for (const visited of ["没有", "返回过", "没返回"]) {
      const wb = await start(false);
      if (visited !== "没有") {
        wb.click(wb.buttons().find(entries["提醒卡片"]));
        if (visited === "返回过") wb.click(back(wb)[0]);
      }
      const list = openList(wb);
      const [button] = back(wb);
      if (!button) { problems.push(`${name}列表进入客户，没有返回按钮`); continue; }
      wb.click(button);
      if (wb.html() !== list) problems.push(`${name}列表进入客户${visited === "没有" ? "" : "（之前从首页进过客户）"}，没有返回列表`);
    }
  }
  return problems.length ? [...new Set(problems)] : [suite(dir)];
});
