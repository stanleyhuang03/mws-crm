function crossGrid(rs) {
  const data = rs.map((r) => {
    const now = mixOf(r),
      last = mixOf(r, true),
      total = sum(now, (n) => n);
    const cells = familyNames.map((family, j) => {
      const o = opportunityFor(r, j),
        v = now[j],
        prior = last[j],
        share = total ? v / total : 0;
      const known = ["试样中", "已确认需求"].includes(o.state);
      const marked =
        known ||
        (o.state === "已采购" && ["扩大份额", "新用途"].includes(o.kind));
      const adopted = isCross(r, j);
      return {
        r,
        j,
        family,
        v,
        prior,
        share,
        marked,
        adopted,
        o,
        key: r.id + ":" + j,
        total,
      };
    });
    return { r, total, cells, count: now.filter((n) => n > 0).length };
  });
  const filters = [
    "全部",
    "交叉销售",
    "份额提升",
    "新用途",
    "首次跨购",
    "待核实",
  ];
  const matches = (c, i) =>
    [
      true,
      c.marked && c.o.kind === "交叉销售",
      c.marked && c.o.kind === "扩大份额",
      c.marked && c.o.kind === "新用途",
      c.adopted,
      c.o.state === "待核实",
    ][i];
  const f = S.xFilter || 0,
    amount = S.xMode === 1,
    rows = data.filter((x) => x.cells.some((c) => matches(c, f)));
  const pages = Math.ceil(rows.length / 8),
    page = Math.max(0, Math.min(pages - 1, S.xPage || 0)),
    visible = rows.slice(8 * page, 8 * page + 8);
  const cells = visible
    .flatMap((row) => row.cells)
    .filter((c) => matches(c, f));
  const selected =
    cells.find((c) => c.key === S.xCell) ||
    cells.find((c) => c.marked) ||
    cells.find((c) => c.v > 0) ||
    cells[0];
  function repaint(next, focus) {
    const box = root.querySelector(".xgViewport"),
      left = box?.scrollLeft || 0;
    Object.assign(S, next);
    draw();
    const updated = root.querySelector(".xgViewport");
    if (updated) updated.scrollLeft = next.xPage == null ? left : 0;
    if (focus)
      root.querySelector(".xgInfo")?.scrollIntoView?.({ block: "nearest" });
  }
  const mode =
    '<div class="seg">' +
    ["户内占比", "金额（万元）"]
      .map((l, i) =>
        cmd(
          () => repaint({ xMode: i }),
          l,
          i === +amount ? "sel" : "",
          `aria-pressed="${i === +amount}"`,
        ),
      )
      .join("") +
    "</div>";
  const tabs =
    '<div class="xgTabs">' +
    filters
      .map((l, i) =>
        cmd(
          () => repaint({ xFilter: i, xPage: 0, xCell: null }),
          l,
          "",
          `aria-pressed="${i === f}"`,
        ),
      )
      .join("") +
    "</div>";
  const keys =
    '<div class="xgKeys">' +
    [
      ["None", "未购"],
      ["Low", "<10%"],
      ["Mid", "10–30%"],
      ["High", "30–60%"],
      ["Main", "≥60%"],
      ["Dot", "可跟进"],
    ]
      .map(
        ([cls, label]) =>
          '<span><i class="xg' + cls + '"></i>' + esc(label) + "</span>",
      )
      .join("") +
    "</div>";
  const cell = (c) => {
    const active = c.key === selected?.key,
      show = matches(c, f),
      intensity = !show
        ? "Other"
        : !c.v
          ? "None"
          : c.share >= 0.6
            ? "Main"
            : c.share >= 0.3
              ? "High"
              : c.share >= 0.1
                ? "Mid"
                : "Low";
    const label =
      c.r.client +
      " · " +
      c.family +
      " · " +
      money(c.v) +
      " 万元 · " +
      pct(c.v, c.total) +
      " · " +
      c.o.state;
    const value = c.v ? (amount ? money(c.v) : pct(c.v, c.total)) : "·";
    return (
      "<td>" +
      cmd(
        () =>
          repaint(
            {
              xCell: c.key,
              ...(show
                ? {}
                : {
                    xFilter: 0,
                    xPage: Math.floor(
                      data.findIndex((x) => x.r.id === c.r.id) / 8,
                    ),
                  }),
            },
            true,
          ),
        value,
        "xg" + intensity + (show && c.marked ? " xgMarked" : ""),
        `title="${esc(label)}" aria-label="${esc(label)}" aria-pressed="${active}"`,
      ) +
      "</td>"
    );
  };
  const matrix =
    '<div class="xgViewport"><table aria-label="' + amountLabel("客户与产品族订单矩阵", "客户与产品族净出库额矩阵") + '"><thead><tr><th>客户 / 已购产品族</th>' +
    familyNames.map((v) => '<th scope="col">' + esc(v) + "</th>").join("") +
    "</tr></thead><tbody>" +
    visible
      .map(
        ({ r, cells, count, total }) =>
          '<tr><th scope="row"><strong>' +
          esc(r.client) +
          "</strong><small>" +
          count +
          " 类 · " +
          money(total) +
          " 万</small></th>" +
          cells.map(cell).join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table></div>";
  const foot =
    '<div class="xgFoot"><small>' +
    (S.q ? quarterLabel + "至 " + shortDate : monthRange) +
    " · " +
    rows.length +
    amountLabel(" 户 · 占比按该户订单额计算，空格仅表示当期未购</small>", " 户 · 占比按该户净出库额计算，空格仅表示当期无净出库额</small>") +
    (pages > 1
      ? '<div class="row">' +
        (page
          ? cmd(() => repaint({ xPage: page - 1, xCell: null }), "上一页")
          : "") +
        "<small>" +
        (page + 1) +
        " / " +
        pages +
        "</small>" +
        (page + 1 < pages
          ? cmd(() => repaint({ xPage: page + 1, xCell: null }), "下一页")
          : "") +
        "</div>"
      : "") +
    "</div>";
  function inspect({ r, o, family, v, prior, total, marked, adopted }) {
    const evidence = !hasPriorYear() && o.evidence?.includes("同期") ? "无基期" : o.evidence;
    const action =
      S.role === 0
        ? cmd(
            () => openPage("plans", r.ch === 1 ? 1 : 2, r.id),
            qualified(r) ? "查看年度计划" : "查看客户",
            "link",
          )
        : cmd(() => detail(r), amountLabel("客户订单", "客户净出库额"), "link");
    return `<section class="xgInfo" aria-live="polite"><header><strong>${esc(r.client)} · ${esc(family)}</strong>${pill(esc(o.state), false, marked)}${adopted ? pill("首次跨购", false, true) : ""}${action}</header><div class="xgText"><div><small>${amountLabel("本期订单", "本期净出库额")} · 户内占比</small><b>${money(v)} 万元 · ${pct(v, total)}</b><br>${familyBase(`去年同期 ${money(prior)} 万元`)}</div><div><small>${esc(o.app)} · ${esc(o.kind)}</small>${esc(evidence)}</div><div><small>下一步 · ${esc(o.owner)}</small>${esc(o.action)}</div></div></section>`;
  }
  return panel(
    "客户 × 产品族",
    '<div class="xg"><div class="xgBar">' +
      tabs +
      keys +
      "</div>" +
      (selected
        ? matrix + foot + inspect(selected)
        : '<div class="empty">当前范围没有符合条件的记录</div>') +
      "</div>",
    mode,
  );
}

// Each order line belongs to exactly one growth quadrant.
// Cross-selling and introductions are secondary labels on those same lines.
function growthPage(rs) {
  const gross = total(rs),
    last = prev(rs),
    month = S.q ? "季度" : "月度",
    wan = (n) => fmtWan(n / 10);
  if (!rs.every((r) => hasFamilyData(r) && Number.isFinite(r.targets?.[S.q]) &&
    familyNames.every((_, j) => typeof r.newFamily?.[j] === "boolean" &&
      r.referringTeam?.[j] !== undefined)))
    return planShell("增长分析", periods[S.q].label, panel("增长来源", "暂无"));
  // The four quadrants split customers into new and existing; without the
  // whole prior calendar year nobody can be called new or existing.
  if (!hasPriorCalendarYear())
    return planShell("增长分析", periods[S.q].label, panel("增长来源", "暂无<p class=\"mut\">" + historyNote() + "，不能区分新客户和老客户。</p>"));
  const targetValue = sum(rs, (r) => r.targets[S.q]),
    lines = rs.flatMap((r) => {
      const actual = mixOf(r),
        prior = mixOf(r, true);
      return actual
        .map((a, j) => {
          const old = prior[j],
            cross = !r.isNew && a > 0 && isCross(r, j);
          return {
            r,
            j,
            a,
            old,
            cross,
            group: (r.isNew ? 2 : 0) + (r.newFamily[j] ? 1 : 0),
          };
        })
        .filter((x) => x.a || x.old);
    });
  const amt = (l) => sum(l, (x) => x.a),
    prior = (l) => familyPrior() ? sum(l, (x) => x.old) : null,
    ct = (l) => new Set(l.filter((x) => x.a > 0).map((x) => x.r.id)).size;
  const net = (n, o) => !hasPriorYear() ? "无基期" : o === null ? "暂无" :
    '<span class="' +
    (n < o ? "neg" : n > o ? "pos" : "mut") +
    '">' +
    sign((n - o) / 10) +
    " 万</span>";
  const names = [
    "老客户 · 现有产品",
    "老客户 · 新产品",
    "新客户 · 现有产品",
    "新客户 · 新产品",
    "交叉销售",
    "跨团队协作",
  ];
  const cross = lines.filter((x) => x.cross),
    joint = cross.filter((x) => x.r.referringTeam[x.j]);
  const subsets = range(4)
    .map((i) => lines.filter((x) => x.group === i))
    .concat([cross, joint]);
  const chosen = S.gQuad ?? null,
    subset = chosen == null ? lines : subsets[chosen],
    view = S.gView || 0;
  function change(opt) {
    Object.assign(S, { gLimit: 10, gOwner: null, gFamily: null }, opt);
    draw();
  }
  const grHeader =
    '<div class="wrap"><label class="pick"><select aria-label="增长分析渠道" data-set="scopeChannel">' +
    chs
      .map(
        (c, i) =>
          '<option value="' +
          i +
          '" ' +
          (S.channel === i ? "selected" : "") +
          ">" +
          c +
          "</option>",
      )
      .join("") +
    "</select></label>" +
    (S.role === 1 && access.preview
      ? pick("region", areas.map((a) => a + "大区"), "大区")
      : "") +
    pick("q", periods.map((p) => p.label), "期间") +
    "</div>";
  const summary = facts([
    [amountLabel("本期订单额", "本期净出库额"), wan(gross), baseline("上年同期 " + wan(last))],
    ["同比净增", net(gross, last), "变动 " + delta(gross, last)],
    ["目标达成率", pct(gross, targetValue), month + "目标 " + wan(targetValue)],
    [
      "距离目标",
      wan(Math.max(0, targetValue - gross)),
      "时间进度 " + pct(pace()),
    ],
  ]);
  const pickSubset = (i, html, cls) =>
    cmd(
      () => change({ gQuad: chosen === i ? null : i, gView: 0 }),
      html,
      cls + (chosen === i ? " grActive" : ""),
      'aria-pressed="' + (chosen === i) + '"',
    );
  const cells = range(4)
    .map((i) => {
      const l = subsets[i],
        a = amt(l),
        p = prior(l);
      return pickSubset(
        i,
        '<span class="spread wrap"><b>' +
          names[i] +
          "</b><small>" +
          ct(l) +
          ' 户</small></span><span class="spread wrap"><strong>' +
          wan(a) +
          "</strong><span>占 " +
          pct(a, gross) +
          "</span></span>" +
          meter(a / (gross || 1), null, i % 2 ? "var(--green)" : "var(--ac)") +
          '<span class="spread wrap"><small>同期 ' +
          familyBase(wan(p)) +
          "</small><span>净增 " +
          net(a, p) +
          "</span></span>",
        "grCell",
      );
    })
    .join("");
  const extras = [4, 5]
    .map((i) =>
      pickSubset(
        i,
        "<span><b>" +
          names[i] +
          "</b>　" +
          ct(subsets[i]) +
          " 户</span><strong>" +
          wan(amt(subsets[i])) +
          "</strong>",
        "grExtra",
      ),
    )
    .join("");
  const matrix = panel(
    "增长来源",
    '<div class="grMatrix">' +
      cells +
      '</div><div class="grExtras">' +
      extras +
      '</div><p class="mut">交叉销售与跨团队协作已计入上方' + amountLabel("订单", "净出库额") + '。</p>',
    chosen == null
      ? ""
      : cmd(() => change({ gQuad: null }), "清除筛选", "link"),
  );
  const owner = people(rs).includes(S.gOwner) ? S.gOwner : null,
    family = S.gFamily ?? null;
  const rows = subset.filter(
    (x) =>
      (owner == null || x.r.p === owner) && (family == null || x.j === family),
  );
  const tabs =
    '<div class="seg">' +
    ["客户", "产品族", "团队", "协作明细"]
      .map((label, i) =>
        cmd(
          () => change({ gView: i }),
          label,
          view === i ? "sel" : "",
          'aria-pressed="' + (i === view) + '"',
        ),
      )
      .join("") +
    "</div>";
  const heading =
    (chosen == null ? amountLabel("全部订单", "全部净出库额") : names[chosen]) +
    (owner != null ? " · " + esc(owners[owner]) : "") +
    (family != null ? " · " + esc(familyNames[family]) : "");
  const key = (x) => [x.r.id, x.j, x.r.p][view],
    focus = view === 3 ? rows.filter((x) => x.cross && x.r.referringTeam[x.j]) : rows;
  const more = S.gLimit || 10;
  let data, headers, count;
  if (view === 3) {
    headers = [
      "客户",
      "产品族",
      "客户负责人",
      "引荐团队",
      "技术协作",
      amountLabel("订单额", "净出库额"),
    ];
    count = focus.length;
    data = focus
      .slice()
      .sort((a, b) => b.a - a.a)
      .slice(0, more)
      .map((x) => [
        cmd(() => detail(x.r), esc(x.r.client), "link"),
        esc(familyNames[x.j]),
        esc(owners[x.r.p]),
        esc(x.r.referringTeam[x.j]),
        esc(x.r.engineer),
        wan(x.a),
      ]);
  } else {
    headers = [
      ["客户", "产品族", "负责人"][view],
      ["所属团队", "购买客户", "成交客户"][view],
      amountLabel("订单额", "净出库额"),
      amountLabel("同期订单额", "同期净出库额"),
      "净增",
      "同比",
      "交叉销售",
    ];
    const index = new Map();
    for (const row of rows) {
      const id = key(row);
      if (!index.has(id)) index.set(id, []);
      index.get(id).push(row);
    }
    count = index.size;
    data = [...index.values()].map(l=>({l,amount:amt(l)}))
      .sort((a,b)=>b.amount-a.amount)
      .slice(0, more).map(({l,amount}) => {
      const x = l[0],
        r = x.r,
        a = amount,
        p = prior(l);
      const title =
        view === 0
          ? cmd(() => detail(r), esc(r.client), "link")
          : view === 1
            ? cmd(
                () => change({ gFamily: x.j, gView: 0 }),
                esc(familyNames[x.j]),
                "link",
              )
            : cmd(() => change({ gOwner: r.p, gView: 0 }), esc(owners[r.p]), "link");
      return [
        title,
        view === 0 ? esc(areas[r.area]) + " · " + esc(owners[r.p]) : ct(l) + " 户",
        wan(a),
        familyBase(wan(p)),
        net(a, p),
        familyBase(changeRate(a, p)),
        wan(amt(l.filter((z) => z.cross))),
      ];
    });
  }
  const report = panel(
    heading,
    '<div class="grSummary">' +
      ct(focus) +
      " 户　" +
      wan(amt(focus)) +
      (view === 3
        ? amountLabel("　订单归属客户负责人", "　净出库额归属客户负责人")
        : "　净增 " + net(amt(focus), prior(focus))) +
      (owner != null || family != null
        ? cmd(
            () => change({ gView: owner != null ? 2 : 1 }),
            "返回汇总",
            "link",
          )
        : "") +
      "</div>" +
      gridTable(headers, data) +
      (more < count
        ? cmd(
            () => {
              S.gLimit = more + 10;
              draw();
            },
            "查看更多 · 剩余 " + (count - more) + " 项",
            "link grMore",
          )
        : ""),
    tabs,
  );
  return planShell(
    "增长分析",
    (S.role === 1 ? esc(areas[S.region]) + "大区" : "全部区域") +
      " · " +
      (S.track === 2 && !S.channel ? "全部终端" : chs[S.channel]) +
      ` · 截至 ${year} 年 ${shortDate}`,
    summary +
      matrix +
      (chosen == null ? boardFold("growthDetails",amountLabel("按客户、产品和团队查看订单", "按客户、产品和团队查看净出库额"),report) : report) +
      (S.showGrid
        ? crossGrid(rs)
        : cmd(
            () => {
              S.showGrid = true;
              draw();
              root.querySelector(".xg")?.scrollIntoView?.({ block: "center" });
            },
            "查看客户与产品族矩阵",
            "act",
          )),
    grHeader,
  );
}
