const core = "src/core.js";
const open = "    track,\n    plan,\n    channel: track === 1 ? 1 : 0,\n";
const q = (value) => (t) => t.replace(core, open, open + `    q: ${value},\n`);

export const pass = {
  "管理岗位换页都保留期间": q("S.role ? S.q : 0"),
  "在导航按钮里恢复期间": (t) => t.replace(core, "      () => openPage(page, my ? S.track : 0),\n", `      () => {
        const chosen = S.q;
        openPage(page, my ? S.track : 0);
        if (page === "growth" && chosen) { S.q = chosen; draw(true); }
      },
`),
};
export const fail = {
  "增长分析固定为季度": q('page === "growth" ? 1 : 0'),
  "只改了项目负责人": q('page === "growth" && S.role === 2 ? S.q : 0'),
};
