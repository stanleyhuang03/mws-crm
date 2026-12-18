function opportunities() {
  const sources = [
    "客户提出",
    "业务员提案",
    "应用工程师提案",
    "公司推广",
    "经销商引荐",
    "展会线索",
  ];
  const ids = [509, 511, 513, 515, 660, 661, 662, 663];
  return mine()
    .filter((x) => x.type === 3)
    .map((x) => {
      const r = sales.find((r) => r.id === x.baseId),
        i = ids.indexOf(x.id);
      const mode = i < 0 ? x.id % 6 : [0, 1, 2, 5, 2, 1, 3, 4][i],
        proactive = [1, 2, 3].includes(mode);
      const proposer = [
        "客户采购",
        x.owner,
        r ? engineer(r) : "应用工程师",
        "产品团队",
        "合作经销商",
        "展会来访客户",
      ][mode];
      const failure =
        {
          511: "上次报价超出预算，客户要求核对单吨使用成本",
          513: "首次试菜的批次稳定性未达标，已调整工艺",
          660: "首轮试样的卤香偏弱，已按客户反馈复样",
        }[x.id] || "";
      return {
        ...x,
        growth: growthFor(x),
        source: sources[mode],
        proposer,
        proactive,
        adopted: proactive && x.stage >= 1,
        failure,
        amount: x.amount ?? x.impact / 2,
        stageName: phase(x),
        next: advice(x),
        flow: [
          "拜访记录",
          "寄样申请",
          "试样反馈",
          "报价申请",
          "试产反馈",
          "首单跟进",
          "拜访记录",
        ][x.stage],
      };
    });
}
function dealLink(x, label) {
  return cmd(
    () => {
      S.deal = x.id;
      draw(true);
    },
    esc(label || x.app),
    "link",
  );
}
function funnelPage() {
  const all = opportunities(),
    x = all.find((r) => r.id === S.deal);
  const value = (rows) => fmtWan(sum(rows, (r) => r.amount));
  if (x) {
    const account = sales.find((r) => r.id === x.baseId),
      status = x.proactive
        ? x.adopted
          ? "客户已接受立项"
          : "待客户确认立项"
        : "外部需求";
    const summary = facts([
      ["预计年采购额", value([x]), "未计入订单"],
      ["增长类型", esc(x.growth), esc(x.source)],
      ["项目阶段", esc(x.stageName), "停留 " + x.days + " 天"],
      ["约定跟进", x.due, esc(x.owner)],
    ]);
    const intro = panel(
      "项目来源",
      gridTable(
        ["发起方式", "发起人", "客户反馈", "技术协作"],
        [
          [
            esc(x.source),
            esc(x.proposer),
            status,
            account ? esc(engineer(account)) : "待分配",
          ],
        ],
      ),
    );
    const prior = panel(
      "历次未通过原因",
      x.failure
        ? "<p>" + esc(x.failure) + '</p><p class="mut">项目仍在推进。</p>'
        : '<p class="mut">尚无未通过记录</p>',
    );
    return planShell(
      esc(x.app),
      esc(x.client) + " · " + prods[x.product] + " · " + chs[x.ch],
      summary +
        (x.incrementWan
          ? '<div class="ins">预计年新增订单 ' +
            fmtWan(x.incrementWan) +
            " · 需要支持 " +
            x.supportDays +
            " 人日。</div>"
          : "") +
        panel("下一步", "<p>" + esc(x.next) + "</p>", openFlow(x.flow)) +
        intro +
        prior +
        panel(
          "客户经营",
          '<div class="wrap">' +
            catalogButton(account) +
            cmd(
              () => openPage("plans", 2, x.baseId),
              qualified(account) ? "查看年度计划" : "查看客户",
              "link",
            ) +
            "</div>",
        ),
      cmd(
        () => {
          S.deal = null;
          draw(true);
        },
        "返回",
        "act",
      ),
    );
  }
  const current = all.filter(
    (r) =>
      (!S.growthFilter || S.growthFilter === r.growth) &&
      (!S.sourceFilter || S.sourceFilter === r.source),
  );
  const sel = Number.isInteger(S.phase) ? S.phase : null,
    visible = current.filter((r) => sel === null || r.stage === sel);
  const pending = current.filter((r) => r.stage < 5),
    proposals = current.filter((r) => r.proactive),
    accepted = proposals.filter((r) => r.adopted);
  const filter = (key, title, opts) =>
    '<div class="dealChoices" role="group" aria-label="' +
    title +
    '"><b>' +
    title +
    "</b>" +
    ["", ...opts]
      .map((v) => {
        const active = (S[key] || "") === v;
        return cmd(
          () => {
            S[key] = active ? "" : v;
            S.phase = null;
            draw();
          },
          esc(v || "全部"),
          active ? "selected" : "",
          'aria-pressed="' + active + '"',
        );
      })
      .join("") +
    "</div>";
  const reset = () => {
    S.growthFilter = S.sourceFilter = "";
    S.phase = null;
    draw();
  };
  const filters =
    '<div class="dealFilters">' +
    filter("growthFilter", "增长类型", growthTypes) +
    filter("sourceFilter", "发起方式", [
      "客户提出",
      "业务员提案",
      "应用工程师提案",
      "公司推广",
      "经销商引荐",
      "展会线索",
    ]) +
    "</div>";
  const summary = facts([
    ["在途金额", value(pending), "首单前预计年采购额"],
    [
      "首单前",
      pending.length + " 项",
      "停留超过两周 " + pending.filter((r) => r.days > 14).length + " 项",
    ],
    [
      "寄样转首单率",
      pct(
        current.length - pending.length,
        current.filter((r) => r.stage >= 1).length,
      ),
      "按现有项目阶段推算",
    ],
    [
      "主动提案",
      proposals.length + " 项",
      "客户已立项 " + accepted.length + " 项",
    ],
  ]);
  const stages = gridTable(
    ["阶段", "累计到达", "当前停留", "预计年采购额"],
    phases[1].map((n, i) => {
      const group = current.filter((r) => r.stage === i),
        count = current.filter((r) => r.stage >= i).length;
      return [
        cmd(
          () => {
            S.phase = i === sel ? null : i;
            draw();
            root
              .querySelector(".dealResults")
              ?.scrollIntoView?.({ block: "nearest" });
          },
          (i === sel ? "当前 · " : "") + n,
          "link",
          'aria-pressed="' + (i === sel) + '"',
        ),
        count + " 项" + meter(count / (current.length || 1)),
        group.length + " 项",
        value(group),
      ];
    }),
  );
  const details = gridTable(
    ["客户与应用", "增长类型", "发起方式", "阶段", "预计年采购额", "下一步"],
    visible.map((r) => [
      dealLink(r, r.client) +
        "<br><small>" +
        esc(r.app) +
        " · " +
        prods[r.product] +
        "</small>",
      esc(r.growth),
      esc(r.source) + "<br><small>" + esc(r.proposer) + "</small>",
      esc(r.stageName) + "<br><small>" + r.days + " 天</small>",
      value([r]),
      esc(r.next) +
        (r.failure ? '<br><small class="neg">有未通过记录</small>' : ""),
    ]),
  );
  return planShell(
    "商机漏斗",
    "终端客户 · " + current.length + " / " + all.length + " 项",
    summary +
      roll(
        "筛选与阶段分布",
        filters + panel("阶段分布", stages),
        !!(S.growthFilter || S.sourceFilter || sel !== null),
      ) +
      '<div class="dealResults">' +
      panel(
        (sel === null ? "全部商机" : phases[1][sel]) +
          " · " +
          visible.length +
          " 项",
        details,
        sel === null
          ? ""
          : cmd(
              () => {
                S.phase = null;
                draw();
              },
              "清除阶段筛选",
              "link",
            ),
      ) +
      "</div>",
    S.growthFilter || S.sourceFilter || sel !== null
      ? cmd(reset, "清除筛选", "act")
      : "",
  );
}

function keyPlans() {
  const all = opportunities(),
    u = mine(),
    elapsed = periods[1].elapsed / periods[1].days;
  const plans = scope()
    .filter((r) => r.ch !== 1 && qualified(r))
    .map((r) => {
      const i = (r.id % 8) - 4,
        orders = r.now[1] / 10,
        target = part(goal[r.p] * 3, r.id % 8, shares) / 10;
      const base = u.find((x) => x.type === 2 && x.baseId === r.id),
        projects = all.filter((x) => x.baseId === r.id);
      const active = projects.filter((x) => x.stage < 5),
        amount = sum(active, (x) => x.amount);
      const focus = [
        "恢复熟食产线用量",
        "提高馅料供货份额",
        "推进门店试菜",
        "稳定首单后复购",
      ][i];
      const budget = [72, 44, null, 38][i],
        ratio = budget ? pct(orders, budget) : "待核实";
      return {
        r,
        i,
        orders,
        target,
        base,
        projects,
        active,
        amount,
        focus,
        budget,
        ratio,
      };
    });
  const select = (id, label) =>
    cmd(
      () => {
        S.plan = id;
        draw(true);
      },
      label,
      "link",
    );
  const p = plans.find((x) => x.r.id === S.plan),
    period = `${periods[1].label} · 截至 ${shortDate} · 时间进度 ` + pct(elapsed);
  if (!p) return customerList();
  const {
      r,
      i,
      orders,
      target,
      base,
      projects,
      active,
      amount,
      focus,
      budget,
      ratio,
    } = p,
    owner = owners[r.p],
    factory = r.ch === 2;
  const lead = sponsor(r),
    techOwner = engineer(r);
  const work = [
    "核实用量下降，确认复产日期",
    "确认下一批用量和交期",
    "协调门店试菜",
    "确认复购日期和数量",
  ][i];
  const direction = [
    "扩大熟食产能，试销小包装卤味",
    "向即烹馅料和肉丸延伸",
    "从单店试菜扩大到区域门店",
    "扩充团餐菜单，推进中央厨房标准化",
  ][i];
  const gap = orders - target,
    lag = orders - target * elapsed;
  const headers = facts([
    ["年度目标", fmtWan(target * 4), "本季目标 " + fmtWan(target)],
    [
      "季度订单额",
      fmtWan(orders),
      r.old[1]
        ? "同比 " + sign((r.now[1] / r.old[1] - 1) * 100) + "%"
        : "同期无订单",
    ],
    [
      "季度达成率",
      pct(orders, target),
      (gap >= 0 ? "超出目标 " : "距离目标 ") + fmtWan(Math.abs(gap)),
    ],
    [
      "采购份额",
      ratio,
      budget ? "同期同类采购 " + fmtWan(budget) : "客户未确认采购总额",
    ],
  ]);
  const strategy = panel(
    "客户战略与经营目标",
    "<p>" +
      direction +
      '。</p><h3 class="rule">本季重点 · ' +
      focus +
      "</h3>" +
      meter(orders / target, elapsed) +
      '<p class="mut">按时间进度应达 ' +
      fmtWan(target * elapsed) +
      "，目前" +
      (lag < 0 ? "落后 " : "领先 ") +
      fmtWan(Math.abs(lag)) +
      "。</p>",
  );
  const share = panel(
    "采购份额与增长空间",
    budget
      ? "<p>本季同口径采购 " +
          fmtWan(budget) +
          "，我方 " +
          fmtWan(orders) +
          "，其他供应商合计 " +
          fmtWan(budget - orders) +
          "。</p>" +
          meter(orders / budget) +
          '<p class="mut">访谈估算，替代机会待核实。</p>'
      : "<p>未获客户采购总额，暂不计算份额。由" +
          owner +
          "在下次拜访时核实总部与门店的合并口径。</p>",
    "<small>本季截至 " + shortDate + "</small>",
  );
  const map = projects.map((d) => [
    dealLink(d, d.app),
    prods[d.product],
    esc(d.growth || "待核实"),
    esc(d.stageName),
    esc(d.next) +
      (d.failure ? "<br><small>上次受阻 · " + esc(d.failure) + "</small>" : ""),
  ]);
  if (base)
    map.unshift([
      esc(base.app),
      prods[base.product],
      "现有业务",
      "已供货",
      esc(advice(base)),
    ]);
  map.push([
    ["预制卤味", "速冻面点", "外卖套餐", "企业食堂"][i],
    "待核实",
    "需求假设",
    "尚未立项",
    "先核实用途和采购路径",
  ]);
  const opportunitiesPanel = panel(
    "客户业务机会地图",
    gridTable(["成品 / 应用", "产品", "增长类型", "当前进展", "下一步"], map),
    "<small>" +
      active.length +
      " 项在途 · 预计年采购 " +
      fmtWan(amount) +
      "</small>",
  );
  const exposure = base && base.usage < base.base * 0.8;
  const use = base
    ? gridTable(
        ["产品", "实际应用", "近 28 天", "前 28 天", "用量环比"],
        [
          [
            prods[base.product],
            esc(base.app),
            base.usage + " 千克",
            base.base + " 千克",
            delta(base.usage, base.base),
          ],
        ],
      ) +
      '<p class="mut">' +
      (exposure
        ? "用量下降超过 20%，记录原因为" + esc(base.cause) + "。"
        : "") +
      esc(advice(base)) +
      "。</p>"
    : "暂未采集";
  const supply = panel(
    "存量供货与风险",
    use +
      '<p class="mut">季度风险核查 · ' +
      [
        "复产时间是否推迟",
        "是否增加第二供应商",
        "菜单改版是否减少门店使用",
        "总部采购是否调整供应商准入条件",
      ][i] +
      "？</p>",
    exposure ? pill("用量下降", true) : pill("常规复核"),
  );
  const proposal = [
    "开发便携卤味的复热保香方案",
    "对比冻融前后的馅料汁水与弹性",
    "设计冬季锅底的分店盲测",
    "验证团餐长时保温后的风味稳定性",
  ][i];
  const projectsRows = projects.map((d) => [
    dealLink(d, d.app + " · " + prods[d.product]),
    esc(d.source || "待核实") +
      (d.proactive && d.adopted ? "<br><small>客户已采纳</small>" : ""),
    esc(d.proposer || d.owner),
    esc(d.stageName),
    fmtWan(d.amount),
    esc(d.due),
  ]);
  const innovation = panel(
    "联合创新与商机组合",
    '<p class="ins">主动提案 · ' +
      techOwner +
      "拟与客户共同" +
      proposal +
      "。待客户确认，暂不计入在途金额。</p>" +
      gridTable(
        ["项目", "机会来源", "发起人", "阶段", "预计年采购额", "跟进日期"],
        projectsRows,
      ),
    openFlow("商机跟进"),
  );
  const relations = panel(
    "关键人关系",
    gridTable(
      ["客户角色", "关注事项", "我方对接", "状态"],
      [
        ["负责人", "采购决策", lead, "待引荐"],
        ["采购", "订单与交期", owner, "已对接"],
        [factory ? "研发主管" : "行政总厨", "产品验证", techOwner, "已对接"],
        [factory ? "生产主管" : "区域督导", "使用反馈", owner, "需复访"],
        ["品控", "验收口径", "品控主管", "需复访"],
      ],
    ),
    "<small>已对接 2 / 5 个角色</small>",
  );
  const milestones = panel(
    "年度行动与里程碑",
    gridTable(
      ["行动", "责任人", "到期日", "状态"],
      [
        [
          work,
          i === 2 ? "研发协调人" : owner,
          ["12-15", "12-17", "12-18", "12-22"][i],
          i === 2 ? "等待协同" : "待执行",
        ],
        ["安排联合技术交流", techOwner, "12-23", "待确认"],
        ["评估扩供空间", owner, "12-24", "待执行"],
        ["高层互访，确认明年重点", lead, "12-28", "待确认"],
        ["复盘季度目标", "大区经理", "12-29", "待执行"],
      ],
    ),
    openFlow("拜访记录"),
  );
  return planShell(
    esc(r.client) + " · 年度计划",
    chs[r.ch] +
      " · 客户经理 " +
      owner +
      " · 管理层赞助人 " +
      lead +
      " · 应用工程师 " +
      techOwner +
      "<br>" +
      period,
    headers +
      opportunitiesPanel +
      roll("经营目标与采购份额", strategy + share) +
      roll("风险与关键人", supply + relations) +
      roll("联合创新与年度行动", innovation + milestones + accountCross(r)),
    '<div class="wrap">' +
      catalogButton(r) +
      select(null, "返回客户列表") +
      "</div>",
  );
}
