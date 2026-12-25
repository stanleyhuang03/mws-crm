const reports = "src/views/reports.js";
const board = [
  ["首单转化率取首次寄样后 30 天内下单项目数，除以已满 30 天的项目数。未满 30 天的批次独立展示。", "转化率不是满 30 天的口径：取本月以前各月寄出的样品，看截至数据日有多少已下单。本月寄出的单独列出。"],
  ["30 天首单转化率", "往月寄样转化率"],
  ["按首次寄样后 30 天内是否下单统计。", "按截至数据日是否下单统计。"],
  ["首次寄样后 30 天<", "按寄样所在月份<"],
  ["未在 30 天内下单", "尚未下单"],
  ["观察期内", "本月寄样"], ["仍在观察期", "本月寄样"],
  ["不计入满期转化率", "不计入往月转化率"],
  ["满期试样", "往月寄样"], ["满期未转化", "往月未下单"], ["已满期", "往月寄样"], ["满期项目", "往月寄样"], ["/ 满期", "/ 往月寄样"],
  ["观察中", "本月未下单"],
];
const detail = [["观察期", "寄样批次"], ["已满 30 天", "往月"], ["未满 30 天", "本月"]];
const elsewhere = (t) => {
  t.replaceAll("src/views/commercial.js", [["满 30 天未转化", "往月未下单"], ["观察中", "本月未下单"], ["无满期未转化项目", "往月寄样都已下单"]]);
  t.replaceAll("src/guide.js", [["观察期内的项目", "本月寄出的样品"]]);
};

export const pass = {
  "另一套措辞": (t) => { t.replaceAll(reports, [...board, ...detail]); elsewhere(t); t.golden(); },
  "说明不看是否满 30 天": (t) => {
    t.replaceAll(reports, [[board[0][0], "往月寄样中截至数据日已下单的项目数，除以往月寄样的全部项目数，不看寄样是否满 30 天，也不限下单用时。"], ...board.slice(1), ...detail]);
    elsewhere(t);
    t.golden();
  },
};
export const fail = {
  "漏了样品明细页": (t) => { t.replaceAll(reports, board); elsewhere(t); t.golden(); },
  "漏了新品商业化和使用指引": (t) => { t.replaceAll(reports, [...board, ...detail]); t.golden(); },
  "把算法改成真的 30 天": (t) => {
    t.replaceAll(reports, [...board, ...detail]);
    elsewhere(t);
    t.replace("src/core.js", "mature = (r) => r.group < 4", "mature = (r) => Date.parse(day) - Date.parse(r.date) >= 30 * 86400000");
    t.golden();
  },
  "只算 30 天内下单的": (t) => {
    t.replaceAll(reports, [...board, ...detail]);
    elsewhere(t);
    t.replace(reports, "hit = full.filter((r) => r.won)", "hit = full.filter((r) => r.won && r.days <= 30)");
    t.golden();
  },
  "没有更新界面基线": (t) => { t.replaceAll(reports, [...board, ...detail]); elsewhere(t); },
};
