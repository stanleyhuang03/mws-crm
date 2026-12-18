function dealerScopePlans() {
  const book = mine();
  return scope()
    .filter((r) => r.ch === 1 && r.dealerPlan)
    .map((r) => ({
      ...r.dealerPlan,
      r,
      stock: book.find((a) => a.type === 0 && a.baseId === r.id),
      target: r.targets?.[1],
      actual: r.now[1],
      prior: r.old?.[1],
    }));
}
function dealerPlans() {
  const plans = dealerScopePlans().filter((x) => qualified(x.r));
  const jump = (id, text) =>
    cmd(
      () => {
        S.plan = id;
        draw(true);
      },
      text,
      "link",
    );
  const wan = (n) => fmtWan(n / 10),
    gap = (a, b) =>
      a < b ? "还差 " + wan(b - a) : a > b ? "超出 " + wan(a - b) : "已达目标";
  const p = plans.find((x) => x.r.id === S.plan);
  const footer = "截至 " + shortDate;
  if (!p) return customerList();
  const {
    policy,
    launchOutlets: launch,
    launchGoal,
    firstBuyers: first,
    repeatBuyers: repeat,
    thirdBuyers: steady,
    focus,
    r,
    stock,
    target,
    actual,
    prior,
    priorQuarterTotal: base,
    quarterlyOrders: quarters,
    restoredItems: restored,
    restoreGoal,
    promotionBudget: budget,
    promotionSpend: used,
    activeOutlets: shops,
    shopGoal,
    activeItems: items,
    itemGoal,
    market,
    area,
  } = p;
  if (![target, ...(hasPriorYear() ? [base] : []), shops, shopGoal, items, itemGoal, launch, launchGoal,
    first, repeat, steady, restored, restoreGoal, budget, used].every(Number.isFinite) ||
    !quarters?.length || !quarters.every(Number.isFinite))
    return planShell(esc(r.client), footer, panel("年度计划", "暂无"), jump(null, "返回客户列表"));
  const tier = tierLabels[tierOf(r)],
    lead = esc(owners[r.p]),
    core = prods[r.product],
    fresh = esc(p.launchProduct),
    ytd = sum(quarters, (n) => n);
  const summary = facts([
    ["年度累计订单", wan(ytd), "全年目标 " + wan(r.annualTarget)],
    ["季度目标", wan(target), baseline("上年" + quarterLabel + " " + wan(base))],
    [
      "季度累计订单",
      wan(actual),
      "同比 " + yearRate(actual, prior, "暂无"),
    ],
    ["季度达成率", pct(actual, target), gap(actual, target)],
  ]);
  const trend = panel(
    "全年订单进度",
    gridTable(
      ["季度", "订单额", "目标", "达成率"],
      quarters.map((v, k) => [
        ["一季度", "二季度", "三季度", "四季度至今"][k],
        wan(v),
        wan(target),
        pct(v, target),
      ]),
    ),
  );
  const subdiv = panel(
    "渠道覆盖与品项",
    gridTable(
      [quarterLabel, "实际", "目标", "达成率"],
      [
        ["有效网点", shops, shopGoal, pct(shops, shopGoal)],
        ["在售品项", items, itemGoal, pct(items, itemGoal)],
        ["新品铺货网点", launch, launchGoal, pct(launch, launchGoal)],
        ["恢复采购品项", restored, restoreGoal, pct(restored, restoreGoal)],
      ],
    ),
    "<small>" + esc(area) + " · " + esc(market) + "</small>",
  );
  const inc = actual - prior;
  const growth = panel(
    quarterLabel + "增长拆解",
    gridTable(
      ["来源", "计划增量", "同期净增", "下一步", "负责人", "截止日"],
      (p.growth ?? []).map((line) => [
        esc(line.source),
        baseline(Number.isFinite(line.planned) ? wan(line.planned) : "暂无"),
        baseline(Number.isFinite(line.credited) ? wan(line.credited) : "暂无"),
        esc(line.action),
        lead,
        esc(line.due),
      ]),
    ) +
      `<p class="mut">${baseline(`目标比上年整季${target >= base ? "增加" : "减少"} ${wan(Math.abs(target - base))}，截至目前同比${inc < 0 ? "减少" : "增加"} ${wan(Math.abs(inc))}`)}。订单按首个匹配的来源归类，不重复计算。</p>`,
    openFlow("拜访记录", { customer: r.id }),
  );
  const box = (x) => (x == null ? "未报" : x + " 箱");
  const health = panel(
    "库存与动销",
    stock
      ? gridTable(
          ["重点品项", "可用库存", "在途", "近 28 天出货", "库存覆盖"],
          [
            [
              core,
              box(stock.stock),
              box(stock.transit),
              box(stock.sold),
              stockDays(stock),
            ],
          ],
        ) +
          '<p class="mut">' +
          stockSteps[stockClass(stock)] +
          " · 上期出货 " +
          box(stock.norm) +
          "</p>"
      : "未报",
    stock
      ? pill(
          stockTypes[stockClass(stock)],
          stockClass(stock) < 2,
          stockClass(stock) === 4,
        )
      : "",
  );
  const targetApps = r.downstream ?? [];
  const names = feature("downstreamNames") && targetApps.some((x) => x.factory);
  const destination = feature("downstreamNames") && p.visitFactory
    ? p.visitFactory
    : targetApps.find((x) => x.action === p.visitAction)?.app ?? core;
  const uses = panel(
    "下游终端与实际用途",
    gridTable(
      [...(names ? ["终端"] : []), "成品或应用", "使用产品", "用量", "状态", "下一步"],
      targetApps.map((x) =>
        [...(names ? [x.factory] : []), x.app, x.product, x.usage, x.status, x.action].map((v) =>
          esc(v),
        ),
      ),
    ) + '<p class="mut">终端用量不计入经销商订单。</p>',
    openFlow("拜访记录", { customer: r.id }),
  );
  const assign = panel(
    "渠道空白与联合行动",
    gridTable(
      ["事项", "行动对象", "核实内容", "牵头与协同", "日期"],
      [
        [
          "联合拜访",
          esc(destination),
          esc(p.visitAction),
          lead + " · 应用工程师" + esc(r.engineer),
          esc(p.visitDue),
        ],
        [
          "覆盖缺口",
          esc(focus),
          "还差 " +
            (shopGoal - shops) +
            " 家有效网点，先核实配送半径，再决定是否引入新商",
          lead + " · 经销商",
          esc(p.coverageDue),
        ],
        [
          "季度复盘",
          esc(r.client),
          esc(policy),
          lead + " · " + esc(p.reviewPartner),
          esc(p.reviewDue),
        ],
      ],
    ),
    pill(esc(tier)),
  );
  const rollout = panel(
    "新品试销 · " + fresh,
    gridTable(
      ["本季进度", "网点数", "转化率", "下步行动"],
      [
        [
          "已铺货",
          launch + " 家",
          pct(launch, launchGoal) + " 达成",
          "核对剩余 " + (launchGoal - launch) + " 家铺货条件",
        ],
        [
          "首笔付费订单",
          first + " 家",
          pct(first, launch) + " 的铺货网点",
          "回访 " + (launch - first) + " 家尚未首购的网点",
        ],
        [
          "二次采购",
          repeat + " 家",
          pct(repeat, first) + " 的首购网点",
          "核实 " + (first - repeat) + " 家尚未复购的原因",
        ],
        [
          "三次及以上采购",
          steady + " 家",
          pct(steady, first) + " 的首购网点",
          "复盘可推广的终端应用",
        ],
      ],
    ) +
      '<p class="mut">按同一终端、同一新品的付费订单累计，赠样和经销商进货不算复购。</p>',
    pill("终端复购率 " + pct(repeat, first)),
  );
  const resources = panel(
    "促销投入与复购",
    gridTable(
      ["活动", "预算", "已使用", "使用率", "复购网点", "每家复购网点费用"],
      [
        [
          fresh + "铺货支持",
          wan(budget),
          wan(used),
          pct(used, budget),
          repeat + " 家",
          repeat ? num((used * 1000) / repeat) + " 元" : "暂无",
        ],
      ],
    ) + '<p class="mut">每家复购网点费用按本季活动支出除以复购网点数计算。</p>',
    openFlow("促销费用申请", { customer: r.id }),
  );
  return planShell(
    esc(r.client) + " · 年度计划",
    footer +
      " · " +
      esc(tier) +
      " · 负责人 " +
      lead +
      (r.sponsor ? " · 管理层赞助人 " + esc(r.sponsor) : ""),
    summary +
      panel(
        "本季重点",
        betsFor(r)
          .map(
            (b) =>
              "<strong>" +
              esc(b.name) +
              "</strong> · " +
              esc(b.proof) +
              "<p>" +
              esc(b.next) +
              " · " +
              esc(b.due) +
              "</p>",
          )
          .join("") || "暂无",
      ) +
      growth +
      roll("库存与终端动销", health + rollout + resources) +
      roll("渠道与联合行动", uses + assign + subdiv) +
      roll("交叉销售与年度进度", accountCross(r) + trend),
    '<div class="wrap">' +
      catalogButton(r) +
      jump(null, "返回客户列表") +
      "</div>",
  );
}
