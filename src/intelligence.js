// Pure decision nodes. No persistence, credentials, browser globals or outbound requests.
const registry = new Map();
const text = (x) => (typeof x === "string" ? x.trim().slice(0, 240) : "");
export const escapeText = (x) =>
  String(x)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export function registerNode(id, spec) {
  if (
    !/^[a-z][a-z0-9-]*$/.test(id) ||
    !Number.isInteger(spec.version) ||
    spec.version < 1 ||
    !text(spec.instruction) ||
    typeof spec.decide !== "function" ||
    registry.has(id)
  )
    throw Error("节点定义无效或重复");
  registry.set(id, Object.freeze({ ...spec }));
}

export function runNode(id, input) {
  const spec = registry.get(id);
  if (!spec) throw Error("判断节点不存在");
  const result = spec.decide(input ?? {});
  const { state, source, basis, caution, questions, next, confidence } = result;
  if (
    !/^[a-z-]+$/.test(state) ||
    !["待核实", "有记录", "已确认"].includes(confidence) ||
    ![source, basis, caution, next].every((x) => text(x)) ||
    !Array.isArray(questions) ||
    !questions.length ||
    !questions.every((x) => text(x))
  )
    throw Error("节点缺少依据或下一步");
  return {
    node: id,
    version: spec.version,
    state,
    confidence,
    source,
    basis,
    caution,
    questions,
    question: questions[0],
    next,
    mode: "rule",
  };
}

// Adapter contract for an authorized server only. The model can rank vetted
// questions, never author a conclusion, change a sales stage or create a task.
export async function runWithAdvisor(
  id,
  input,
  adapter,
  { timeoutMs = 1800 } = {},
) {
  const rule = runNode(id, input);
  if (typeof adapter !== "function" || rule.questions.length < 2) return rule;
  const intents = registry.get(id).intents?.[rule.state];
  if (
    !Array.isArray(intents) ||
    intents.length !== rule.questions.length ||
    !intents.every((x) => text(x))
  )
    return rule;
  const packet = {
    node: id,
    version: rule.version,
    instruction: registry.get(id).instruction,
    state: rule.state,
    confidence: rule.confidence,
    // Only transmit intent tags. An upstream question may contain customer details.
    choices: rule.questions.map((_, index) => ({
      index,
      intent: intents[index],
    })),
  };
  const controller = new AbortController();
  let timer;
  try {
    const result = await Promise.race([
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(Error("timeout"));
        }, timeoutMs);
      }),
      adapter(structuredClone(packet), { signal: controller.signal }),
    ]);
    if (
      !result ||
      Array.isArray(result) ||
      Object.keys(result).sort().join() !== "index,node,version" ||
      result.node !== id ||
      result.version !== rule.version ||
      !Number.isInteger(result.index) ||
      result.index < 0 ||
      result.index >= rule.questions.length
    )
      return rule;
    return {
      ...rule,
      question: rule.questions[result.index],
      mode: "assisted",
    };
  } catch {
    return rule;
  } finally {
    clearTimeout(timer);
  }
}

export const purchasePaths = ["客户自制自采", "客户指定代工", "供应商自主采购"];
registerNode("cross-sell", {
  intents: {
    lead: ["确认应用及采购主体", "询问当前改进需求"],
    supplied: ["回访当前使用效果", "了解相近应用"],
    testing: ["核对试验结论", "约定反馈责任和时间"],
    need: ["确认验收目标", "核实验证时间和用量"],
  },
  version: 1,
  instruction:
    "按证据状态选择最能验证采购权、应用需求或验收条件的一问。仅返回输入的 node、version 和候选 index。",
  decide({ row = {}, link, route = -1, channel }) {
    const source = text(row.source) || "缺少来源";
    const basis = text(link?.basis) || "这个组合暂无适配记录。";
    const advise = (state, confidence, caution, next, ...questions) => ({
      source,
      basis,
      state,
      confidence,
      caution,
      next,
      questions,
    });
    if (
      !text(row.source) ||
      !text(link?.basis) ||
      !["lead", "testing", "hold", "need", "supplied"].includes(link.status)
    )
      return advise(
        "unknown",
        "待核实",
        "未取得可追溯的应用依据。",
        "下次交流时先确认具体用途，暂不建议推品。",
        "这款成品的生产工艺和目标是什么？",
      );
    if (link.status === "hold" || link.conflict === true)
      return advise(
        "hold",
        "待核实",
        "存在暂停条件，先核对最近一次事实。",
        "暂停推荐，确认条件变化后再评估。",
        text(link.question) || "此前的限制条件有变化吗？",
      );
    if (link.status === "lead" && link.branch && route === 2)
      return advise(
        "external",
        "待核实",
        "假设采购权在上游，尚未核实。",
        "暂停向品牌方寄样，获得引荐后再跟进。",
        "可以引荐实际采购方吗？",
      );
    if (
      (link.evidenceKind === "catalog" || link.evidenceKind === "menu") &&
      link.status !== "lead"
    )
      return advise(
        "lead",
        "待核实",
        "仅有目录或菜单，缺少经确认的应用证据。",
        "先确认实际用途，暂不安排寄样。",
        "这款成品由谁生产和采购？",
      );
    if (link.status === "supplied")
      return advise(
        "supplied",
        "有记录",
        "已有应用只覆盖当前组合，不能推断其他产线。",
        "先核对实际用量和下次补货。",
        text(link.question) || "当前方案使用稳定吗？",
        "同一生产线还有哪款成品遇到类似问题？",
      );
    if (link.status === "testing")
      return advise(
        "testing",
        "有记录",
        "试样或报价尚未证明量产。",
        "回收已有项目反馈，避免重复寄样。",
        text(link.question) || "这次测试的验收结论是什么？",
        "由谁在何时确认试验结果？",
      );
    if (link.status === "need")
      return advise(
        "need",
        "有记录",
        "有需求记录，尚缺应用验证结论。",
        channel === 1
          ? "与经销商约定终端联访。"
          : "核对用量、验收目标和测试条件。",
        text(link.question) || "客户如何验收？",
        "谁能确认试验时间和目标用量？",
      );
    if (link.branch && route === 1)
      return advise(
        "contract",
        "待核实",
        "代工路径仅为假设，品牌方未必能指定原料。",
        "先核实品牌方和代工厂的分工。",
        "谁审核原料标准，代工厂能否参加验证？",
      );
    if (link.branch && route === 0)
      return advise(
        "internal",
        "待核实",
        "自制自采仅为假设，目录不能证明有采购需求。",
        "先确认决策人、用量和改进目标。",
        "当前方案最想改善什么？谁决定是否测试？",
      );
    return advise(
      "lead",
      "待核实",
      channel === 1
        ? "经销商进货不等于终端动销。"
        : "成品信息不足以证明采购权或替换意愿。",
      channel === 1
        ? "请经销商安排联访，保留供货路径。"
        : "先核实生产及采购主体，暂不列为已确认商机。",
      text(link.question) || "由谁生产并决定原料？",
      "该成品目前有什么具体问题？",
    );
  },
});

registerNode("dealer-intake", {
  intents: {
    screen: ["商议实际终端联访", "确认目标渠道"],
    pilot: ["确认试点及反馈人", "约定品项和试销期限"],
    territory: ["核对渠道重合", "核实配送能力"],
    launch: ["核实签收与上架", "了解首次售出情况"],
    "sell-through": ["区分已售门店与待支持门店", "评估首批补货对象"],
  },
  version: 1,
  instruction:
    "从核查网点、动销与复购的候选问题中选一项，优先验证影响下一步的缺口。只返回 node、version 和 index。",
  decide({ row = {}, stages = {} }) {
    const { stage, stores, launch } = row,
      { firstOrder, repeat } = stages;
    const count = (x) => Number.isInteger(x) && x >= 0;
    const valid =
      [stage, firstOrder, repeat].every(count) &&
      firstOrder > 0 &&
      repeat > firstOrder &&
      stage <= repeat;
    const site = count(stores) && count(launch) && launch > 0;
    const source = "新商跟进记录";
    const basis = !valid
      ? "缺少有效的开发阶段。"
      : stage < firstOrder
        ? "尚未进入首批铺货。"
        : site
          ? "登记铺货 " + stores + " 个网点，计划 " + launch + " 个。"
          : "缺少可核对的铺货和计划网点数。";
    const advise = (state, caution, next, ...questions) => ({
      source,
      basis,
      state,
      caution,
      next,
      questions,
      confidence: ["audit", "coverage", "blocked"].includes(state)
        ? "待核实"
        : "有记录",
    });
    if (!valid)
      return advise(
        "audit",
        "阶段缺失时无法判断进度。",
        "核对当前阶段",
        "最近确认的是哪一个节点？",
      );
    if (row.done === true)
      return advise(
        "closed",
        "历史节点不再派生跟进。",
        "已结案",
        "下一次合作由谁承接？",
      );
    if (row.conflict === true)
      return advise(
        "blocked",
        "记录存在渠道冲突。",
        "先核实授权边界",
        "哪些区域或终端与现有经销商重合？",
      );
    if (stage === 0)
      return advise(
        "screen",
        "口头承诺不能证明实际覆盖。",
        "核对目标终端",
        "能否带我们走访一家实际供货的终端？",
        "目前主要服务哪类终端？",
      );
    if (stage === firstOrder - 1)
      return advise(
        "pilot",
        "进货承诺不能代替下游意愿。",
        "确认首批试销",
        "哪家门店先试销，谁反馈销量？",
        "试销品项、数量和结束时间是什么？",
      );
    if (stage < firstOrder)
      return advise(
        "territory",
        "区域重合时先处理渠道冲突。",
        "核查仓配与授权",
        "哪些区域已代理同类产品？",
        "如何配送到首批网点？",
      );
    if (stage === repeat)
      return advise(
        "repeat",
        "二购记录不能单独证明终端持续动销。",
        "核对补货周期",
        "最近两批货分别用了多久？",
      );
    if (!site || !stores)
      return advise(
        "coverage",
        "缺少网点证据，无法判断动销。",
        "先核实实际铺货",
        "首批货在哪个网点上架，何时签收？",
      );
    if (stage === firstOrder)
      return advise(
        "launch",
        "铺货不等于售出。",
        "核实首批签收",
        "哪些网点已签收，哪些仍未上架？",
        "首家门店售出了多少？",
      );
    if (stage === repeat - 1)
      return advise(
        "reorder",
        "口头补货意向不能算作二购。",
        "确认补货单据",
        "实际补货单和到货日期确定了吗？",
      );
    return advise(
      "sell-through",
      "铺货网点数无法反映库存消化。",
      "回收终端销量",
      "哪些门店已售出，哪些还需要试吃支持？",
      "哪个网点最先需要补货？",
    );
  },
});

export function dealerHint(row, stages) {
  const r = runNode("dealer-intake", { row, stages });
  return (
    '<details class="decisionHint"><summary>' +
    escapeText(r.next) +
    "</summary><strong>" +
    escapeText(r.question) +
    "</strong><small>" +
    escapeText(r.source + " · " + r.confidence) +
    "</small><p>" +
    escapeText(r.basis) +
    " " +
    escapeText(r.caution) +
    "</p></details>"
  );
}
