// Each step points at an existing page. Opening the guide does not change
// business data, permissions, filters, or the selected data space.
const roleGuides = [
  [
    {
      title: "今天该先联系谁？",
      source: "拜访记录",
      input: "先看出库变化和截至日期。联系后只选结果、约定下次联系日。",
      effect:
        "经销商补货偏晚，先问货还够不够。若库存充足，就约下次核对，避免重复催单。",
      returnTo:
        "系统按出库节奏提示。没有提醒时看今天到期的事项，不用另填日报。",
      page: "home",
      track: 1,
      action: "看工作重点",
      anchor: ".contactCard, .agenda",
    },
    {
      title: "谁在跟进这张单？",
      source: "原表单或审批",
      input: "已有报价或寄样单，直接查看当前负责人和到期日，不要重报。",
      effect:
        "先做「待我处理」，再看「等待他人」。报价仍在复核，就核实回复时间，不提前承诺价格。",
      returnTo: "点开事项看对应流程。打开页面不算完成，以原单结果为准。",
      page: "inbox",
      action: "看我的待办",
      anchor: ".seg",
    },
    {
      title: "首批进货后，货卖出去了吗？",
      source: "初次拜访登记或拜访记录",
      input:
        "首次报备记名称、城市和渠道。已有客户沿用原记录，只记本次结果和回访日。",
      effect: "进了货却没铺开，先约联合拜访。网点已动销，再谈二次补货。",
      returnTo: "在新商开发展开「下一步」看建议，再点经销商核对跟进日。",
      page: "new",
      track: 1,
      action: "看新商开发",
      anchor: ".dataSheet tbody tr:first-child",
    },
    {
      title: "客户还有哪些产品值得问？",
      source: "拜访记录",
      input: "有获准使用的目录可附上。若只知道成品名，先问由谁采购，不猜用量。",
      effect:
        "目录只能提示用途。先问馅料是自产还是外购，供应商自行采购时先争取引荐。",
      returnTo:
        "打开客户的「成品 × 我方产品」。选一个交点，看证据和建议问题。",
      page: "plans",
      track: 2,
      action: "找终端客户",
      anchor: ".clientSheet tbody tr:first-child",
    },
    {
      title: "试样之后，怎样避免白等？",
      source: "商机跟进",
      input: "沿用项目。陪访人反馈试样结论，业务员只约下次确认日。",
      effect:
        "阶段停留过久，先核实客户有没有测试。未试就约时间，已试再商定复测标准。",
      returnTo: "在商机漏斗打开项目，核对卡点、下一步和责任人。",
      page: "funnel",
      track: 2,
      action: "看商机漏斗",
      anchor: ".summaryFacts",
    },
  ],
  [
    {
      title: "本周哪件事需要我介入？",
      source: "原审批或协作任务",
      input: "在业务员提交的原单里回复决定、接手人和承诺日期。",
      effect:
        "若有大客户预警，先核对出库日期。退货或节假日也会影响数字，先核实再干预。",
      returnTo: "在原任务答复发起人。让他知道何时可以向客户回复。",
      page: "home",
      track: 0,
      action: "看区域经营",
      anchor:
        ".cliffAlerts .panelHead, .managerTasks .tabletop, .lines .tabletop",
    },
    {
      title: "经销商异常，补货还是帮销？",
      source: "经销商拜访记录",
      input: "看金蝶出库节奏，仅在补货异常时问主推品的库存情况。",
      effect:
        "缺货与积压需要相反动作。库存不明时，先核实，别把未回传当成零库存。",
      returnTo: "在原任务确认补货、联访或暂缓。下次用实际动销复核决定。",
      page: "home",
      track: 1,
      action: "看经销渠道",
      anchor: ".tiles",
    },
    {
      title: "终端用量下降，先问什么？",
      source: "终端拜访记录",
      input: "请负责人核实一个变化及起始日期，例如产线停工或菜单调整。",
      effect:
        "停工就约复产后回访，份额流失再协调技术人员。不能仅看订单下降就安排降价。",
      returnTo: "告诉原负责人谁来支持、哪天复核，下一周期核对用量。",
      page: "home",
      track: 2,
      action: "看终端渠道",
      anchor: ".tiles",
    },
  ],
  [
    {
      title: "技术支持先给哪个项目？",
      source: "商机跟进",
      input: "以客户已确认的需求为据。在原项目说明需要谁支持和何时验证。",
      effect: "先解开试样或报价的卡点。客户已约定验收时间的项目优先协调。",
      returnTo: "在原协作任务答复能否支持、谁接手、何时交付。估算不计订单。",
      page: "home",
      track: 0,
      action: "看待决策事项",
      anchor: ".managerTasks .tabletop, .lines .tabletop",
    },
    {
      title: "交叉销售带来了多少新增？",
      source: "商机跟进或拜访记录",
      input: "直接查新增应用与引荐归属。若原单已有记录，不重复填报。",
      effect:
        "按客户和产品族查首次跨购，区分新用途与老品复购，避免同一单重复计算。",
      returnTo: "核对协作明细，向引荐人和原负责人同步验证结果与后续分工。",
      page: "growth",
      track: 0,
      action: "看增长来源",
      anchor: ".grMatrix",
    },
    {
      title: "新品首单后值得继续投入吗？",
      source: "试样反馈与金蝶出库",
      input: "复购和出库金额从业务单据读取。首单后停滞，只补未复购原因。",
      effect:
        "按产品比较买家数和复购。只有一家客户试买时，先核实复购条件再推广。",
      returnTo: "把继续试销、调整或暂停的决定回复给项目发起人。",
      page: "commercial",
      track: 0,
      action: "看新品商业化",
      anchor: ".summaryFacts",
    },
  ],
  [
    {
      title: "哪条研发答复已经到期？",
      source: "寄样申请与试样反馈",
      input: "先看请求日期和等待时长。在原项目写下一步试验和答复日。",
      effect:
        "等待研发答复和等待客户测试分开处理。没有超时提醒，查看本月试样。",
      returnTo: "把复测条件和时间给业务员，方便他约客户做下一轮验证。",
      page: "home",
      track: 0,
      action: "看研发项目",
      anchor:
        ".rdReplies .panelHead, .rdTasks h2, .analysisPanel .panelHead, .tiles",
    },
    {
      title: "客户要改样，先改哪一点？",
      source: "试样反馈",
      input:
        "沿用样品编号，补一项可验证差异。例如冷冻后弹性不足，注明比较条件。",
      effect:
        "区分应用工艺和产品适配问题。先做单项对照，再决定是否需要新配方。",
      returnTo:
        "在原流程写明复测方法、交付日期和验收人。配方细节留在研发系统。",
      page: "home",
      track: 2,
      action: "看终端验证",
      anchor: ".rdBar",
    },
    {
      title: "哪些技术可以复用？",
      source: "项目工时与出库记录",
      input:
        "沿用项目工时，首单与复购以交易记录为准。只需说明可复用的应用条件。",
      effect: "对照复购和投入，选出值得标准化的应用。记录不全时，先核对原单。",
      returnTo: "把适用场景和限制反馈给提案团队，下次先选已有方案。",
      page: "commercial",
      track: 0,
      action: "看产品放量",
      anchor: ".dataSheet tbody tr:first-child",
    },
  ],
];

const guideProgress = new Map();
function guideControl() {
  return cmd(
    openRoleGuide,
    icon("info") + "<span>使用指引</span>",
    "guideLaunch",
    'aria-label="使用指引" aria-haspopup="dialog"',
  );
}

// A step with its copy in the words of the current amount source.
function guideStep(step) {
  return Object.fromEntries(Object.entries(step).map(([k, v]) => [k, typeof v === "string" ? sourceWords(v) : v]));
}
function openRoleGuide() {
  const role = S.role,
    steps = roleGuides[role];
  if (!steps || root.querySelector(".crmGuide")) return;
  let index = guideProgress.get(role) ?? 0;
  const dialog = document.createElement("dialog");
  dialog.className = "crmGuide";
  dialog.setAttribute("aria-labelledby", "crmGuideTitle");
  const dismiss = () => {
    if (dialog.open) dialog.close();
    dialog.remove();
  };
  const show = () => {
    guideProgress.set(role, index);
    const step = guideStep(steps[index]);
    const last = index === steps.length - 1;
    dialog.innerHTML = `
      <header>
        <span>${esc(roles[role])} · 使用指引</span>
        <button type="button" data-guide="exit" aria-label="关闭指引">关闭</button>
      </header>
      <nav aria-label="选择步骤">${steps
        .map(
          (item, i) =>
            `<button type="button" data-guide="${i}" aria-label="第 ${i + 1} 步，${esc(item.title)}"${i === index ? ' aria-current="step"' : ""}>${i + 1}</button>`,
        )
        .join("")}</nav>
      <h2 id="crmGuideTitle" tabindex="-1">${esc(step.title)}</h2>
      <dl>
        <div><dt>${esc(step.source)}</dt><dd>${esc(step.input)}</dd></div>
        <div><dt>如何判断</dt><dd>${esc(step.effect)}</dd></div>
        <div><dt>跟进结果</dt><dd>${esc(step.returnTo)}</dd></div>
      </dl>
      <footer>
        <button type="button" data-guide="visit">${esc(step.action)}${icon("right")}</button>
        <button type="button" data-guide="next">${last ? "完成指引" : "下一步"}</button>
      </footer>`;
    dialog.scrollTop = 0;
    if (dialog.open) dialog.querySelector("h2").focus({ preventScroll: true });
  };
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    dismiss();
  });
  dialog.addEventListener("click", (e) => {
    const key = e.target.closest("button[data-guide]")?.dataset.guide;
    if (key === undefined) return;
    if (key === "exit") return dismiss();
    if (key === "visit") {
      dismiss();
      const step = steps[index];
      openPage(step.page, step.track ?? S.track);
      const main = root.querySelector("main");
      const anchor =
        main?.querySelector(step.anchor) ?? main?.querySelector("h1");
      if (!anchor) return;
      const fold = anchor.closest("details");
      if (fold) fold.open = true;
      anchor.classList.add("guideFocus");
      const oldTabIndex = anchor.getAttribute("tabindex");
      if (oldTabIndex === null) anchor.setAttribute("tabindex", "-1");
      anchor.focus({ preventScroll: true });
      anchor.scrollIntoView?.({ block: "center" });
      anchor.addEventListener(
        "blur",
        () => {
          anchor.classList.remove("guideFocus");
          if (oldTabIndex === null) anchor.removeAttribute("tabindex");
        },
        { once: true },
      );
      guideProgress.set(role, (index + 1) % steps.length);
      return;
    }
    if (key === "next" && index === steps.length - 1) {
      guideProgress.delete(role);
      dismiss();
      return;
    }
    index = key === "next" ? index + 1 : Number(key);
    show();
  });
  show();
  root.append(dialog);
  dialog.showModal();
  dialog.querySelector("h2").focus({ preventScroll: true });
}
