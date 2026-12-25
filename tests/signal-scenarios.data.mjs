// 信号场景集：手写的出库历史，加上一位做了多年经销商销售的老业务会怎么判。
// 全部是虚构数据。每个场景经过真实管线（见 signal-scenarios.lib.mjs）逐日重放。
//
// windows[]：{from, to, want, by?, why}
//   want "quiet" = 窗口内任何一天都不该有卡片；
//   want "card"  = 窗口开始后 by 天内必须有卡片（缺省 0，即窗口第一天）。
// ch：1 经销商，2 工业终端，3 餐饮终端。
// 规则目前仍判错的窗口登记在 KNOWN_GAPS，不删除场景；修好后必须从清单里拿掉。
import { every, num, add, rng } from "./signal-scenarios.lib.mjs";

const F = "2024-01-02";
const END = "2026-12-15";
const between = (d, a, b) => d >= a && d <= b;
// 春节 2025-01-29、2026-02-17：节前一单备足，节后几周不进货。
const CNY = [["2025-01-14", "2025-03-04"], ["2026-02-02", "2026-03-24"]];
const inCny = (d) => CNY.some(([a, b]) => between(d, a, b));
const x = (n, a, b, amt, o) => every(a, n, b, amt, o);
const monthStart = (i) => `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`;

/** 每月一单，下单日在月底前 3 天到次月 3 日之间摆动（按种子固定）。 */
export function boundary(seed, amount = 110) {
  const r = rng(seed), out = [];
  for (let i = 0; i < 36; i++) {
    const date = add(monthStart(i + 1), Math.floor(r.next() * 7) - 4);
    if (date <= END) out.push({ date, amount });
  }
  return out;
}

const STEADY = "节奏和金额都在正常波动内，没有需要业务员做的事。";

export const scenarios = [
  { id: "A1", name: "稳定经销商，每 14 天一单，前后差 3 天内", ch: 1, docs: x(14, F, END, 12, { jitter: 3 }),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: STEADY }] },
  { id: "A2", name: "同 A1，重点终端", ch: 2, docs: x(14, F, END, 45, { jitter: 3 }),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: STEADY }] },
  { id: "A3", name: "稳定重点终端，每 12 天一单（月内 2 单、3 单交替）", ch: 2, docs: x(12, F, END, 45),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: "月内单数交替是日历造成的，不是客户变了。" }] },
  { id: "A4", name: "稳定经销商，每 30 天一单，前后差 4 天内", ch: 1, docs: x(30, F, END, 25, { jitter: 4 }),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: STEADY }] },
  { id: "B1", name: "春节前加倍备货，之后五周不进货（双周经销商）", ch: 1,
    docs: [...x(14, F, END, 12, { skip: inCny }), { date: "2025-01-13", amount: 40 }, { date: "2026-02-01", amount: 40 }],
    windows: [
      { from: "2026-02-02", to: "2026-03-22", want: "quiet", why: "节前已经备足，货还在经销商仓里；节后问动销，不是催补货。" },
      { from: "2026-04-10", to: END, want: "quiet", why: "节后恢复正常节奏。" },
    ] },
  { id: "B2", name: "同 B1，重点终端", ch: 2,
    docs: [...x(14, F, END, 45, { skip: inCny }), { date: "2025-01-13", amount: 150 }, { date: "2026-02-01", amount: 150 }],
    windows: [
      { from: "2026-02-02", to: "2026-03-22", want: "quiet", why: "节前一次备足，不是停单。" },
      { from: "2026-04-10", to: END, want: "quiet", why: "节后恢复正常节奏；备货月不该在几个月后还被当成下滑的基数。" },
    ] },
  { id: "B3", name: "中秋前（2026-09-25）三倍备货，之后停五周", ch: 1,
    docs: [...x(14, F, "2026-08-25", 12), { date: "2026-09-08", amount: 36 }, ...x(14, "2026-10-14", END, 12)],
    windows: [{ from: "2026-09-09", to: "2026-10-13", want: "quiet", why: "买了三倍的量，安静三倍的时间是正常的。" }] },
  { id: "B4", name: "每周一单的重点终端，国庆放假八天", ch: 2,
    docs: x(7, F, END, 25, { skip: (d) => between(d, "2026-09-30", "2026-10-09") || between(d, "2025-09-30", "2025-10-09") }),
    windows: [{ from: "2026-09-26", to: "2026-10-14", want: "quiet", why: "客户放假，谁都知道，不用提醒。" }] },
  { id: "C1", name: "买十赠一：11 月一次买两个月的量，12 月不买", ch: 1,
    docs: [...x(30, F, "2026-10-20", 25), { date: "2026-11-05", amount: 50 }, { date: "2027-01-06", amount: 25 }],
    windows: [{ from: "2026-11-06", to: "2027-01-05", want: "quiet", why: "是我们自己的促销把下个月的量提前了。" }] },
  { id: "D1", name: "每月少 5%，连续 12 个月（累计少 46%）", ch: 2,
    docs: x(14, F, END, (d) => 50 * Math.pow(0.95, Math.max(0, (num(d) - num("2025-12-15")) / 30.4))),
    windows: [{ from: "2026-05-15", to: END, want: "card", why: "累计掉了一成半就该问，等到掉三成已经晚了一个季度。" }] },
  { id: "D2", name: "三月起台阶式少 35%", ch: 2, docs: x(14, F, END, (d) => (d < "2026-03-01" ? 50 : 32)),
    windows: [{ from: "2026-04-15", to: "2026-08-31", want: "card", why: "连续六周每单都少三分之一，是份额被分走的信号。" }] },
  { id: "D3", name: "最大客户突然停单（双周）", ch: 2, docs: x(14, F, "2026-08-10", 45),
    windows: [{ from: "2026-08-25", to: "2026-09-07", want: "card", by: 14, why: "两个周期没来单，必须当天去问。" }] },
  { id: "D4", name: "中等经销商停单（30 天一单）", ch: 1, docs: x(30, F, "2026-08-10", 25),
    windows: [{ from: "2026-09-20", to: "2026-10-05", want: "card", by: 14, why: "过了一个半周期还没补货，该去看了。" }] },
  { id: "E1", name: "平时稳定，5 月一笔项目单（平时月的 4 倍）", ch: 2,
    docs: [...x(14, F, END, 45), { date: "2026-05-12", amount: 400 }],
    windows: [{ from: "2026-05-13", to: END, want: "quiet", why: "一次性项目单，之后回到平时水平不算下滑。" }] },
  { id: "F1", name: "老品换新品，两者并行一个月", ch: 2,
    docs: [...x(14, F, END, 30), ...x(14, F, "2026-07-20", 20, { product: "P2" }), ...x(14, "2026-07-01", END, 20, { product: "P3" })],
    windows: [{ from: "2026-08-01", to: END, want: "quiet", why: "是换代，不是丢品种，总额没变。" }] },
  { id: "F2", name: "重点客户丢掉一条产品线（四成金额），同时试了一个小新品", ch: 2,
    docs: [...x(14, F, END, 30), ...x(14, F, "2026-07-20", 20, { product: "P2" }),
      { date: "2026-08-10", amount: 2, product: "P3" }, { date: "2026-09-20", amount: 2, product: "P3" }, { date: "2026-11-10", amount: 2, product: "P3" }],
    windows: [{ from: "2026-09-15", to: "2026-10-31", want: "card", why: "一条线八周没出库，四成的量没了，立刻要问。" }] },
  { id: "F3", name: "同 F2，另一条线同时放量，总额持平", ch: 2,
    docs: [...x(14, F, END, (d) => (d < "2026-07-21" ? 30 : 50)), ...x(14, F, "2026-07-20", 20, { product: "P2" }),
      { date: "2026-08-10", amount: 2, product: "P3" }, { date: "2026-10-10", amount: 2, product: "P3" }],
    windows: [{ from: "2026-09-15", to: "2026-10-31", want: "card", why: "总额持平掩盖了一条线被替换，仍然要问。" }] },
  { id: "G1", name: "每月一张订单，分三车在 8 天内送完", ch: 1,
    docs: x(30, F, END, 8).flatMap((d) => [d, { ...d, date: add(d.date, 4) }, { ...d, date: add(d.date, 8) }]),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: "一个月订一次货，只是分车送，节奏是 30 天不是 10 天。" }] },
  { id: "G2", name: "每月一张订单分三车跨月送：28 日、次月 2 日、6 日", ch: 1,
    docs: ["2024", "2025", "2026"].flatMap((y) => Array.from({ length: 12 }, (_, m) => y + "-" + String(m + 1).padStart(2, "0") + "-28"))
      .filter((d) => d <= END).flatMap((d) => [0, 4 + (d.slice(5, 7) === "02" ? 0 : 1), 9].map((k) => ({ date: add(d, k), amount: 8 }))),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: "同 G1，分车跨了月。" }] },
  { id: "M1", name: "每月一单的重点终端，下单日在月底前 3 天到月初 3 日之间摆动", ch: 2, docs: boundary(5),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: "每月都在买，只是落在月界两侧；按自然月比会出现 0 单月和 2 单月。" }] },
  { id: "M2", name: "每月 1 日固定下单的重点终端", ch: 2,
    docs: Array.from({ length: 36 }, (_, i) => ({ date: monthStart(i), amount: 110 })),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: STEADY }] },
  { id: "M3", name: "每月最后一天固定下单的重点终端", ch: 2,
    docs: Array.from({ length: 36 }, (_, i) => ({ date: add(monthStart(i + 1), -1), amount: 110 })).filter((d) => d.date <= END),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: STEADY }] },
  { id: "H1", name: "正常双周客户，10 月一笔退货大于当月出库", ch: 2,
    docs: [...x(14, F, END, 45), { date: "2026-10-22", amount: -160 }],
    windows: [{ from: "2026-10-23", to: END, want: "quiet", why: "下滑规则不该把退货当成持续减量（退货本身该有质量跟进，但那是另一张卡）。" }] },
  { id: "H2", name: "已停单客户，停单 25 天后来退货（订单表把退单也算单据）", ch: 2, path: "orders",
    docs: [...x(14, F, "2026-08-10", 45), { date: "2026-09-04", amount: -10 }],
    windows: [{ from: "2026-09-05", to: "2026-09-20", want: "card", why: "退货不是进货，客户仍然是停单状态。" }] },
  { id: "H3", name: "已停单客户，补发零元样品（订单表路径）", ch: 2, path: "orders",
    docs: [...x(14, F, "2026-08-10", 45), { date: "2026-09-04", amount: 0 }],
    windows: [{ from: "2026-09-05", to: "2026-09-20", want: "card", why: "零元单不是进货，客户仍然是停单状态。" }] },
  { id: "I1", name: "新经销商只有两单，第二单后 60 天没动静", ch: 1,
    docs: [{ date: "2026-08-01", amount: 40 }, { date: "2026-09-05", amount: 40 }],
    windows: [{ from: "2026-10-20", to: END, want: "card", by: 14, why: "新经销商能不能做起来，就看头几单接不接得上。" }] },
  { id: "I2", name: "新经销商首单后 45 天没有第二单", ch: 1, docs: [{ date: "2026-09-01", amount: 60 }],
    windows: [{ from: "2026-10-16", to: END, want: "card", why: "首批货卖没卖动，该去看了。" }] },
  { id: "J1", name: "火锅店，每年 10 月到次年 3 月每两周买，其余不买", ch: 3,
    docs: x(14, F, END, 95, { skip: (d) => { const m = +d.slice(5, 7); return m >= 4 && m <= 9; } }),
    windows: [{ from: "2026-04-10", to: "2026-10-05", want: "quiet", why: "季节性客户，淡季不买是常态，开季前再联系。" }] },
  { id: "K1", name: "每季度一单，金额不变", ch: 2, docs: x(91, F, END, 300),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: STEADY }] },
  { id: "K2", name: "季度经销商，前后差 12 天内", ch: 1, docs: x(91, F, END, 90, { jitter: 12, seed: 3 }),
    windows: [{ from: "2026-04-01", to: END, want: "quiet", why: STEADY }] },
  { id: "N1", name: "压货的经销商：8 月一单是平时的 9 倍，卖不动，两个月不进", ch: 1,
    docs: [...x(14, F, "2026-08-10", 12), { date: "2026-08-28", amount: 110 }, ...x(14, "2026-11-10", END, 12)],
    windows: [{ from: "2026-08-29", to: "2026-11-09", want: "quiet", why: "仓里压着货，这时候催补货是错的动作；要去看动销。" }] },
  { id: "O1", name: "正常双周经销商，数据漏同步三天（系统日期照走）", ch: 1, lag: 4, docs: x(14, F, END, 12),
    windows: [{ from: "2026-10-01", to: END, want: "quiet", why: "是数据晚了，不是客户晚了。" }] },
  { id: "O2", name: "正常双周经销商，数据 T+1", ch: 1, lag: 1, docs: x(14, F, END, 12),
    windows: [{ from: "2026-10-01", to: END, want: "quiet", why: STEADY }] },
  { id: "P1", name: "只有五个月历史，每月一单的经销商停单", ch: 1, docs: x(30, "2026-07-20", "2026-10-20", 25),
    windows: [{ from: "2026-12-04", to: END, want: "card", why: "历史短也看得出停了。" }] },
  { id: "P2", name: "只有五个月历史，年采购约 200 万的终端量减三分之一", ch: 2,
    docs: x(14, "2026-07-20", END, (d) => (d < "2026-10-01" ? 80 : 53)),
    windows: [{ from: "2026-11-20", to: END, want: "card", why: "这个体量的客户少三分之一，必须问。" }] },
  { id: "Q1", name: "已下单未发货：客户 12 月 1 日下单，工厂 12 月 14 日才出库", ch: 1,
    docs: x(14, F, "2026-11-20", 12).concat({ date: "2026-12-14", amount: 12 }),
    windows: [{ from: "2026-12-05", to: "2026-12-13", want: "quiet", why: "晚的是我们自己的发货，不该让业务员去催客户。" }] },
];

/** 金蝶里两个编码自 2026-07-01 合并，历史留在旧编码下。三个观察日各算一个窗口。 */
export const merged = {
  id: "L1", name: "两个编码合并，旧码停用",
  why: "旧码已经不是一个客户了，不该永远挂着一张最高级的卡。",
  days: ["2026-08-01", "2026-10-01", "2026-12-15"],
  customers: [{ code: "M-OLD", name: "示例旧码", channel: 1 }, { code: "M-NEW", name: "示例新码", channel: 1 }],
  docs: [
    ...x(14, F, "2026-06-28", 40).map((d) => ({ ...d, customer: "M-OLD" })),
    ...x(30, F, "2026-06-28", 10).map((d) => ({ ...d, customer: "M-NEW" })),
    ...x(12, "2026-07-01", END, 45).map((d) => ({ ...d, customer: "M-NEW" })),
  ],
};

/**
 * 规则目前仍判错的窗口：键 = 场景编号@窗口起始日。verdict 是现在的实际结果，
 * needs 写清还缺什么。测试断言实际结果与此处一致：修好一个就必须删掉一行。
 */
export const KNOWN_GAPS = {
  "A1@2026-04-01": { verdict: "误报", needs: "补货提醒从 1.0 倍中位间隔起报" },
  "A2@2026-04-01": { verdict: "误报", needs: "月初按折算月比环比" },
  "A3@2026-04-01": { verdict: "误报", needs: "月初按折算月比环比" },
  "A4@2026-04-01": { verdict: "误报", needs: "补货提醒从 1.0 倍中位间隔起报" },
  "B1@2026-02-02": { verdict: "误报", needs: "备货后的允许间隔没有按上一单大小放宽" },
  "B2@2026-02-02": { verdict: "误报", needs: "备货后的允许间隔没有按上一单大小放宽" },
  "B2@2026-04-10": { verdict: "误报", needs: "备货月被当作环比、季度的基数" },
  "B3@2026-09-09": { verdict: "误报", needs: "备货后的允许间隔没有按上一单大小放宽" },
  "B4@2026-09-26": { verdict: "误报", needs: "节假日日历（新输入）" },
  "C1@2026-11-06": { verdict: "误报", needs: "备货后的允许间隔没有按上一单大小放宽" },
  "D1@2026-05-15": { verdict: "晚报", needs: "缓慢下滑要与上年同期或更长基线比较" },
  "D2@2026-04-15": { verdict: "晚报", needs: "台阶式下滑第一个季度内报出" },
  "E1@2026-05-13": { verdict: "误报", needs: "一次性大单不应成为下滑基数" },
  "F1@2026-08-01": { verdict: "误报", needs: "产品主数据的换代关系（新输入）" },
  "F2@2026-09-15": { verdict: "晚报", needs: "品种流失按金额占比判断" },
  "F3@2026-09-15": { verdict: "漏报", needs: "品种流失按金额占比判断" },
  "G1@2026-04-01": { verdict: "误报", needs: "逐张单据日期（月汇总分不出分车送货）" },
  "G2@2026-04-01": { verdict: "误报", needs: "逐张单据日期（月汇总分不出分车送货）" },
  "M1@2026-04-01": { verdict: "误报", needs: "月界摆动的月度客户不适用自然月环比" },
  "H2@2026-09-05": { verdict: "漏报", needs: "订单表路径把退单计为一次进货" },
  "H3@2026-09-05": { verdict: "漏报", needs: "订单表路径把零元单计为一次进货" },
  "I1@2026-10-20": { verdict: "漏报", needs: "新经销商二次进货规则（阈值待定）" },
  "I2@2026-10-16": { verdict: "漏报", needs: "新经销商二次进货规则（阈值待定）" },
  "J1@2026-04-10": { verdict: "误报", needs: "季节性客户的处理方式待定" },
  "K1@2026-04-01": { verdict: "误报", needs: "季度客户不适用滚动季度窗口" },
  "K2@2026-04-01": { verdict: "误报", needs: "补货提醒从 1.0 倍中位间隔起报" },
  "N1@2026-08-29": { verdict: "误报", needs: "备货后的允许间隔没有按上一单大小放宽" },
  "O1@2026-10-01": { verdict: "误报", needs: "未出库天数按今天而不是数据日期计算" },
  "P2@2026-11-20": { verdict: "漏报", needs: "不足一个自然年历史时的重点客户认定" },
  "Q1@2026-12-05": { verdict: "误报", needs: "未交付销售订单（新输入）" },
  "L1@2026-08-01": { verdict: "误报", needs: "金蝶客户状态（新输入）" },
  "L1@2026-10-01": { verdict: "误报", needs: "金蝶客户状态（新输入）" },
  "L1@2026-12-15": { verdict: "误报", needs: "金蝶客户状态（新输入）" },
};

/** 记账：场景集当前的总成绩。规则改动使它变化时，在同一个提交里更新。 */
export const TALLY = { 对: 8, 误报: 24, 漏报: 6, 晚报: 3 };
