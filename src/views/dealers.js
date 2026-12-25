function dealerScopePlans() {
  return scope()
    .filter((r) => r.ch === 1 && r.dealerPlan)
    .map((r) => ({
      ...r.dealerPlan,
      r,
      stock: (related.get(r.id)||[]).find((a) => a.type === 0 && a.p===r.p),
      target: r.targets?.[1],
      actual: r.now[1],
      prior: r.old?.[1],
    }));
}
function dealerPlans() {
  const plans = dealerScopePlans().filter((x) => qualified(x.r));
  const wan = (n) => Number.isFinite(n)?fmtWan(n/10):"暂无",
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
  const rate = (n,g)=>Number.isFinite(n)&&Number.isFinite(g)&&g>0?pct(n,g):"暂无";
  const count = n=>Number.isFinite(n)?n+" 家":"暂无";
  const remaining=(goal,actual,label)=>Number.isFinite(goal)&&Number.isFinite(actual)&&goal>actual ? label(goal-actual) : "—";
  const tier = tierLabels[tierOf(r)],
    lead = esc(owners[r.p]),
    core = productName(r.product),
    fresh = esc(p.launchProduct),
    // The running quarter comes from the same shipment figure as the 本季 card;
    // the plan table only supplies the closed quarters.
    thisQuarter = Math.floor((month - 1) / 3),
    orders = (quarters ?? []).map((v, k) => (k === thisQuarter && Number.isFinite(actual) ? actual : v)),
    ytd = orders.length && orders.every(Number.isFinite)?sum(orders, (n) => n):null;
  const summary = facts([
    [amountLabel("本季订单", "本季净出库额"), wan(actual),'目标 '+wan(target)+' · '+gap(actual,target)],
    ['有效网点',count(shops),'目标 '+count(shopGoal)],
    ['新品二购率',rate(repeat,first),'首购 '+count(first)+' · 二购 '+count(repeat)]
  ]);
  const trend = panel(
    amountLabel("全年订单进度", "全年净出库额进度"),
    gridTable(
      ["季度", amountLabel("订单额", "净出库额"), "目标", "达成率"],
      orders.map((v, k) => [
        (k + 1) + " 季度",
        wan(v),
        k===thisQuarter?wan(target):"—",
        k===thisQuarter?rate(v,target):"—",
      ]),
    ), '<small>年度累计 '+wan(ytd)+' / '+wan(r.annualTarget)+'</small>',
  );
  const subdiv = panel(
    "渠道覆盖与品项",
    gridTable(
      [quarterLabel, "实际", "目标", "达成率"],
      [
        ["有效网点", shops, shopGoal, rate(shops, shopGoal)],
        ["在售品项", items, itemGoal, rate(items, itemGoal)],
        ["新品铺货网点", launch, launchGoal, rate(launch, launchGoal)],
        ["恢复采购品项", restored, restoreGoal, rate(restored, restoreGoal)],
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
        baselineAt(1, Number.isFinite(line.planned) ? wan(line.planned) : "暂无"),
        baselineAt(1, Number.isFinite(line.credited) ? wan(line.credited) : "暂无"),
        esc(line.action),
        lead,
        esc(line.due),
      ]),
    ) +
      '<p class="mut">'+baselineAt(1, '本季同期净增 '+wan(Number.isFinite(prior)?inc:null)+' · 上年整季 '+wan(base))+'</p>',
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
              esc(core),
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
    ) + '<p class="mut">终端用量不计入经销商' + amountLabel("订单", "净出库额") + '。</p>',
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
          remaining(shopGoal,shops,n=>"还差 "+n+" 家有效网点，核实配送半径"),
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
          count(launch),
          rate(launch, launchGoal) + " 达成",
          remaining(launchGoal,launch,n=>"核对剩余 "+n+" 家铺货条件"),
        ],
        [
          "首笔付费订单",
          count(first),
          rate(first, launch) + " 的铺货网点",
          remaining(launch,first,n=>"回访 "+n+" 家尚未首购的网点"),
        ],
        [
          "二次采购",
          count(repeat),
          rate(repeat, first) + " 的首购网点",
          remaining(first,repeat,n=>"核实 "+n+" 家尚未复购的原因"),
        ],
        [
          "三次及以上采购",
          count(steady),
          rate(steady, first) + " 的首购网点",
          "复盘可推广的终端应用",
        ],
      ],
    ) +
      '<p class="mut">按同一终端、同一新品的付费订单累计，赠样和经销商进货不算复购。</p>',
    pill("终端复购率 " + rate(repeat, first)),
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
          rate(used, budget),
          count(repeat),
          repeat && Number.isFinite(used) ? num((used * 1000) / repeat) + " 元" : "暂无",
        ],
      ],
    ) + '<p class="mut">每家复购网点费用按本季活动支出除以复购网点数计算。</p>',
    openFlow("促销费用申请", { customer: r.id }),
  );
  const bet=betsFor(r)[0];
  const next=bet?.next||p.visitAction;
  const focusPanel=next?panel('下一步','<h3>'+esc(next)+'</h3><p class="mut">'+esc((bet?[bet.name,bet.proof,bet.due]:[destination,p.visitDue]).filter(Boolean).join(' · '))+'</p>',openFlow("拜访记录",{customer:r.id})):"";
  return planShell(
    esc(r.client) + " · 年度计划",
    footer + " · " + esc(tier) + " · 负责人 " + lead +
      (r.sponsor ? " · 管理层赞助人 " + esc(r.sponsor) : ""),
    accountNext(r,focusPanel)+summary+health+
      roll("新品试销与促销费用",rollout+resources)+
      roll("下游终端与联合行动",uses+assign+subdiv)+
      roll("增长拆解与年度进度",accountCross(r)+growth+trend),
    accountNavigation(r),
  );
}
