function commercialPage() {
  const title = "新品商业化",
    period = `${sampleMonths[0].slice(0, 4)} 年 ${Number(sampleMonths[0].slice(-2))} 月至 ${shortDate} · 全渠道`;
  if (!samples.length)
    return planShell(title, period, panel("试样进展", "暂无试样记录。"));
  const rows = samples.filter((r) => r.date <= day);
  if (!rows.length) return planShell(title,period,panel("试样进展","当前数据日期前暂无寄样。"));
  if (rows.some((r) => r.firstOrderDate === undefined || r.repeatOrderDate === undefined ||
      !Number.isFinite(r.firstShipment) || !Number.isFinite(r.repeatShipment)))
    return planShell(title, period, panel("试样进展", "暂无"));
  const records = rows.map((r) => ({
    r, first: r.firstOrderDate, repeat: r.repeatOrderDate,
    v: r.firstShipment + r.repeatShipment,
  }));
  const products = [...new Set(records.map((x) => x.r.product))].sort(
    (a, b) => a - b,
  );
  const p = products.includes(S.cmProduct) ? S.cmProduct : null;
  const select = (id) => {
    S.cmProduct = id;
    S.cmFilter = null;
    S.cmPage = 0;
    draw(true);
  };
  const pickRows = (a) => a.filter((x) => p === null || x.r.product === p);
  const buyers = (a) =>
    new Set(a.filter((x) => x.first).map((x) => x.r.client)).size;
  const value = (a) => sum(a, (x) => x.v);
  const scaled = (a, min) => {
    const sums = new Map();
    for (const x of a) sums.set(x.r.product, (sums.get(x.r.product) || 0) + x.v);
    return [...sums.values()].filter(v=>v>=min).length;
  };
  const active = pickRows(records),
    won = active.filter((x) => x.first),
    again = active.filter((x) => x.repeat),
    miss = (x) => !x.first && mature(x.r);
  const hours = sumKnown(active, (x) => x.r.hours);
  const overview = facts([
    [
      "试样记录",
      active.length + " 项",
      known(hours) ? hours + " 小时研发投入" : "研发工时暂无",
    ],
    ["已获首单", won.length + " 项", buyers(active) + " 户去重买家"],
    [
      "已复购",
      again.length + " 项",
      pct(again.length, won.length) + " 的首单项目已复购",
    ],
    [
      "累计出库满 10 万",
      scaled(active, 100) + " 款",
      "其中满 50 万 " + scaled(active, 500) + " 款",
    ],
  ]);
  const link = (id) =>
    cmd(() => select(id), esc(prods[id]), id === p ? "act" : "link");
  const byProduct = panel(
    "按产品看放量",
    gridTable(
      [
        "产品",
        "寄样项目",
        "首单项目",
        "复购项目",
        "买家数",
        "累计出库",
        "距 50 万",
      ],
      products.map((id) => {
        const a = records.filter((x) => x.r.product === id),
          v = value(a);
        return [
          link(id),
          a.length,
          a.filter((x) => x.first).length,
          a.filter((x) => x.repeat).length,
          buyers(a),
          fmtWan(v / 10) + meter(v / 500, 0.2),
          v >= 500 ? pill("已达标", false, true) : fmtWan((500 - v) / 10),
        ];
      }),
    ),
    p === null ? "" : cmd(() => select(null), "显示全部产品", "link"),
  );
  const monthly = panel(
    "月度里程碑",
    gridTable(
      ["月份", "新增寄样", "新增首单", "首次复购", "累计买家", "累计达 10 万"],
      sampleMonths.map((mo) => {
        const inMo = (d) => d && d.startsWith(mo),
          cum = won
            .filter((x) => x.first.slice(0, 7) <= mo)
            .map((x) => ({
              ...x,
              v: x.repeat && x.repeat.slice(0, 7) > mo ? x.r.firstShipment : x.v,
            }));
        return [
          Number(mo.slice(-2)) + " 月",
          active.filter((x) => inMo(x.r.date)).length,
          won.filter((x) => inMo(x.first)).length,
          again.filter((x) => inMo(x.repeat)).length,
          buyers(cum) + " 户",
          scaled(cum, 100) + " 款",
        ];
      }),
    ),
    "<small>按实际发生月计数 · " + month + " 月截至 " + dateNumber + " 日</small>",
  );
  const groups = [
    ["前四个月未转化", miss],
    ["首单待复购", (x) => x.first && !x.repeat],
    ["已复购", (x) => x.repeat],
    ["本月未转化", (x) => !x.first && !mature(x.r)],
  ];
  const current = groups[S.cmFilter] ? S.cmFilter : 0;
  const filter =
    '<div class="wrap">' +
    groups
      .map(([label, test], i) =>
        cmd(
          () => {
            S.cmFilter = i;
            S.cmPage = 0;
            draw();
          },
          label + " " + active.filter(test).length,
          i === current ? "act mainbtn" : "act",
          'aria-pressed="' + (i === current) + '"',
        ),
      )
      .join("") +
    "</div>";
  const list = active
    .filter(groups[current][1])
    .sort((a, b) => a.r.date.localeCompare(b.r.date));
  const limit = S.cmFilter == null ? 10 : Math.max(10, S.cmPage || 0);
  const reasons = Object.entries(
    list.reduce((m, x) => {
      m[x.r.reason] = (m[x.r.reason] || 0) + 1;
      return m;
    }, Object.create(null)),
  )
    .map(([reason, n]) => esc(reason || "未记录原因") + " " + n + " 项")
    .join("　");
  const cases = panel(
    "项目复盘",
    filter +
      (current === 0
        ? '<p class="ins">' + (reasons || "前四个月无未转化试样") + "。</p>"
        : "") +
      gridTable(
        ["客户", "产品", "寄样", "首单", "复购", "进展与下一步", "负责人"],
        list.slice(0,limit).map(({ r, first, repeat }) => [
          cmd(() => detail(r), esc(r.client), "link"),
          esc(prods[r.product]),
          r.date.slice(5),
          first?.slice(5) || "未下单",
          repeat?.slice(5) || "未复购",
          repeat ? "复核持续用量与推广条件" : esc(r.next),
          esc(r.owner),
        ]),
      ) + (list.length > limit ? cmd(() => {
        S.cmFilter = current;
        S.cmPage = limit + 10;
        draw();
      }, "查看更多 · 剩余 " + (list.length-limit) + " 项", "link grMore") : ""),
  );
  return planShell(
    title,
    period + (p === null ? " · 全部产品" : " · " + esc(prods[p])),
    overview +
      byProduct +
      boardFold("commercialCases-" + (p ?? "all"), "项目复盘 · " + active.length + " 项", cases, p !== null) +
      boardFold("commercialMonths", "月度里程碑", monthly +
      "<small>买家按客户名去重。门槛按期内单款累计出库计算，金额不重复计入销售看板。</small>"),
  );
}
