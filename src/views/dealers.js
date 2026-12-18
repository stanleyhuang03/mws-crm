function dealerScopePlans() {
  const book = mine();
  return scope()
    .filter((r) => r.ch === 1)
    .map((r) => {
      const i = r.id % 4,
        stock = book.find((a) => a.type === 0 && a.baseId === r.id);
      const target = part(3 * goal[r.p], i, shares),
        actual = r.now[1],
        prior = r.old[1],
        base = Math.max(
          prior,
          Math.round(target * [0.72, 0.81, 0.74, 0.68][i]),
        );
      const quarters = [0.93, 1.12, 0.84, 1.04].map((t, j) =>
        j === 3 ? actual : Math.round(target * t * [0.96, 1, 0.91, 0.85][i]),
      );
      const tier = "大客户",
        policy = [
          "管理层共同复盘，应用工程师陪访重点工厂",
          "新品培训与联合试销，按终端补货复盘",
          "按区域组织联合路演，验证新用途",
          "标准工具包支持，优先跟踪异常",
        ][i];
      const launch = [31, 27, 18, 9][i],
        launchGoal = [48, 32, 30, 24][i],
        first = [24, 18, 12, 6][i],
        repeat = [16, 7, 5, 2][i],
        steady = [9, 3, 2, 1][i];
      const focus = [
        "北部团餐园区",
        "西部卤味档口",
        "新城连锁门店",
        "近郊集中供餐点",
      ][i];
      return {
        tier,
        policy,
        launch,
        launchGoal,
        first,
        repeat,
        steady,
        focus,
        r,
        i,
        stock,
        target,
        actual,
        prior,
        base,
        quarters,
        ytd: sum(quarters, (n) => n),
        shops: [106, 83, 62, 37][i],
        shopGoal: [120, 90, 80, 60][i],
        items: [13, 11, 8, 6][i],
        itemGoal: [16, 12, 12, 10][i],
        market: ["餐饮配送", "卤味熟食", "连锁餐饮", "团餐供应"][i],
        area: ["中心城区", "沿海片区", "城东片区", "城郊片区"][i],
      };
    });
}
function dealerPlans() {
  const plans = dealerScopePlans().filter((x) => qualified(x.r)),
    elapsed = periods[1].elapsed / periods[1].days;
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
  const progress = (a, b) =>
    `<strong>${pct(a, b)}</strong>${meter(a / b, elapsed, a / b < elapsed ? "var(--gold)" : "var(--green)")}`;
  const p = plans.find((x) => x.r.id === S.plan);
  const footer = "截至 " + shortDate;
  if (!p) return customerList();
  const {
    tier,
    policy,
    launch,
    launchGoal,
    first,
    repeat,
    steady,
    focus,
    r,
    i,
    stock,
    target,
    actual,
    prior,
    base,
    quarters,
    ytd,
    shops,
    shopGoal,
    items,
    itemGoal,
    market,
    area,
  } = p;
  const lead = esc(owners[r.p]),
    core = prods[r.product],
    fresh = prods[(r.product + 1) % prods.length];
  const summary = facts([
    ["年度累计订单", wan(ytd), "全年目标 " + wan(target * 4)],
    ["季度目标", wan(target), "上年" + quarterLabel + " " + wan(base)],
    [
      "季度累计订单",
      wan(actual),
      "同比 " + (prior ? sign((actual / prior - 1) * 100) + "%" : "暂无"),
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
        ["恢复采购品项", [2, 1, 0, 1][i], 3, pct([2, 1, 0, 1][i], 3)],
      ],
    ),
    "<small>" + area + " · " + market + "</small>",
  );
  const weights = [
    [20, 45, 25, 10],
    [30, 25, 35, 10],
    [36, 32, 22, 10],
    [28, 25, 37, 10],
  ][i];
  const allocation = [
    [15, 33, 42, 10],
    [48, 22, 20, 10],
    [34, 36, 30, 0],
    [21, 18, 44, 17],
  ][i];
  const lines = ["新区域拓展", "新品导入", "流失品项恢复", "存量品项增长"];
  const moves = [
    "走访" + focus + "，确认首批铺货量",
    "核对" + fresh + "到店与二次订货",
    "复查停购清单，确认恢复采购条件",
    stock ? stockSteps[stockClass(stock)] : "核实库存和动销",
  ];
  const planned = [weights[2], weights[1], weights[3], weights[0]],
    credited = [allocation[2], allocation[1], allocation[3], allocation[0]];
  const inc = actual - prior;
  const growth = panel(
    quarterLabel + "增长拆解",
    gridTable(
      ["来源", "计划增量", "同期净增", "下一步", "负责人", "截止日"],
      lines.map((l, k) => [
        l,
        wan(part(target - base, k, planned)),
        wan(part(inc, k, credited)),
        moves[k],
        lead,
        [
          "12/23",
          "12/21",
          "12/25",
          stock ? stock.due.slice(5).replace("-", "/") : "12/17",
        ][k],
      ]),
    ) +
      `<p class="mut">目标比上年整季${target >= base ? "增加" : "减少"} ${wan(Math.abs(target - base))}，截至目前同比${inc < 0 ? "减少" : "增加"} ${wan(Math.abs(inc))}。订单按首个匹配的来源归类，不重复计算。</p>`,
    openFlow("拜访记录"),
  );
  const box = (x) => (x == null ? "未采集" : x + " 箱");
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
      : "未采集",
    stock
      ? pill(
          stockTypes[stockClass(stock)],
          stockClass(stock) < 2,
          stockClass(stock) === 4,
        )
      : "",
  );
  const budget = [20, 16, 12, 8][i],
    used = [13, 12, 9, 4][i];
  const targetApps = downstream(r);
  const uses = panel(
    "下游终端与实际用途",
    gridTable(
      ["终端", "成品或应用", "使用产品", "用量", "状态", "下一步"],
      targetApps.map((x) =>
        [x.factory, x.app, x.product, x.usage, x.status, x.action].map((v) =>
          esc(v || "待核实"),
        ),
      ),
    ) + '<p class="mut">终端用量不计入经销商订单。</p>',
    openFlow("拜访记录"),
  );
  const visit =
    targetApps.find((x) => /验证|试|导入|待/.test(x.status)) || targetApps[0];
  const assign = panel(
    "渠道空白与联合行动",
    gridTable(
      ["事项", "行动对象", "核实内容", "牵头与协同", "日期"],
      [
        [
          "联合拜访",
          esc(visit?.factory || "待确认终端"),
          esc(visit?.action || "确认实际成品、采购人及当前用量"),
          lead + " · 应用工程师" + esc(engineer(r)),
          ["12/17", "12/18", "12/21", "12/22"][i],
        ],
        [
          "覆盖缺口",
          focus,
          "还差 " +
            (shopGoal - shops) +
            " 家有效网点，先核实配送半径，再决定是否引入新商",
          lead + " · 经销商",
          "12/23",
        ],
        [
          "季度复盘",
          esc(r.client),
          policy,
          lead + " · " + (i === 0 ? esc(sponsor(r)) : "大区经理"),
          "12/29",
        ],
      ],
    ),
    pill(tier),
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
    openFlow("促销费用申请"),
  );
  return planShell(
    esc(r.client) + " · 年度计划",
    footer +
      " · " +
      tier +
      " · 负责人 " +
      lead +
      (i === 0 ? " · 管理层赞助人 " + esc(sponsor(r)) : ""),
    summary +
      panel(
        "本季重点",
        betsFor(r)
          .map(
            (b) =>
              "<strong>" +
              b.name +
              "</strong> · " +
              b.proof +
              "<p>" +
              b.next +
              " · " +
              b.due +
              "</p>",
          )
          .join("") || "核实本季补货与渠道覆盖",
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
