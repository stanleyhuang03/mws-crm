// Example only. Import on the service side only after approval and review.
// Inputs are known system states, not raw notes or identifiers.
export const template = {
  version: 1,
  intents: { received: ["评价责任人", "评价时间"] },
  instruction:
    "从候选问题中选择先确认评价人或先确认评价时间。只返回 node、version、index。",
  decide({ received }) {
    return {
      state: received === true ? "received" : "unverified",
      source: "样品签收记录",
      basis: received === true ? "有签收记录。" : "缺少签收记录。",
      caution: "签收不能替代试样合格结论。",
      confidence: received === true ? "有记录" : "待核实",
      questions:
        received === true
          ? ["谁负责评价本次试样？", "预计哪天可以收到评价？"]
          : ["样品是否已交给试样负责人？"],
      next: received === true ? "核对试样安排" : "确认签收情况",
    };
  },
};
