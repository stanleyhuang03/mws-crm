// Synthetic examples only. These labels, applications and stages must not be
// used to infer an actual customer's purchases or product suitability.
const solutions = [
  ["潮汕老卤膏", "卤香"],
  ["肉香王膏", "肉香"],
  ["金汤酱", "汤底"],
  ["烧腊酱", "烧味"],
  ["鲜味调味粉", "增鲜"],
  ["弹力复配粉", "弹性"],
  ["保水复配粉", "保水"],
].map(([name, need], index) => ({ id: String(index), name, need }));

const stages = ["确认需求", "寄样待评", "应用验证", "报价确认", "试产或试菜"];
const dealerExamples = [
  ["团餐卤味", "禾谷中央厨房", "冷藏便当", "河畔餐饮", "连锁快餐"],
  ["鸭脖加工", "北园熟食厂", "休闲肉制品", "岭南卤味坊", "熟食零售"],
  ["酸汤米线", "青泉餐饮配送", "连锁汤锅", "晴川餐饮", "团餐供应"],
  ["烧味拼盘", "南苑食品厂", "外卖套餐", "新港配餐", "便当配送"],
];

function link(row, id, status, basis, question, next, branch = false) {
  const product = String(id);
  if (!row.links.some((item) => item.product === product)) {
    row.links.push({ product, status, basis, question, next, branch });
  }
}

function dealerRows(add, account) {
  const index = account.id % dealerExamples.length;
  const [, , name, subject, sector] = dealerExamples[index];
  const row = add(name, "经销商联访纪要", subject);
  const testing = index % 2 === 1;
  link(
    row,
    account.product,
    testing ? "testing" : "lead",
    testing
      ? "联访记录显示已安排试样，暂无量产确认。"
      : "经销商提到潜在新用途，终端采购权尚未确认。",
    "终端是否有权调整配方？谁能安排测试？",
    "与经销商约定联合拜访，保留原供货路径。",
  );
  link(
    row,
    (account.product + 1) % 5,
    "need",
    "经销商反馈终端愿意比较第二套方案，未确认采购。",
    "下次试用由哪家门店、哪位负责人验收？",
    "先请经销商安排对照验证，结果回到原拜访流程。",
  );
  link(
    add(sector, "渠道观察", "终端未披露"),
    4,
    "lead",
    "只有行业信息，未取得成品和用量资料。",
    "能否提供一份下游菜单或成品清单？",
    "先确认实际用途，不按经销商采购额估算机会。",
  );
}

function industrialRows(add) {
  for (const name of ["猪肉白菜水饺", "牛肉芹菜水饺"]) {
    const row = add(name, "春季目录 · 第 6 页");
    for (const product of [1, 4]) {
      link(
        row,
        product,
        "lead",
        "目录中有该成品。类似肉馅有" +
          solutions[product].need +
          "应用记录，但尚未确认生产和采购主体。",
        "馅料在哪里生产？两款口味由谁决定调味原料？",
        "先确认自制、指定代工或外购，暂不安排寄样。",
        true,
      );
    }
  }
  link(
    add("潮味鱼丸", "春季目录 · 第 2 页"),
    5,
    "lead",
    "同类产品有质构应用案例，本厂工艺尚未核实。",
    "现有弹性与口感是否达到验收标准？",
    "有明确问题再请应用工程师评估。",
  );
  const shrimp = add("手打虾滑", "春季目录 · 第 2 页");
  link(
    shrimp,
    6,
    "need",
    "拜访记录中客户明确提到冻融后失水，尚无试验结论。",
    "谁来确认对照条件和验收标准？",
    "与研发确认试验条件，再走原寄样申请。",
  );
  link(
    shrimp,
    5,
    "lead",
    "鱼丸应用不能直接推断虾滑也有同样需求。",
    "客户是否希望调整弹性？",
    "先核实目标口感。",
  );
  link(
    add("香卤鸡翅", "春季目录 · 第 8 页"),
    0,
    "hold",
    "拜访记录确认代工厂独立采购。",
    "客户是否愿意引荐代工厂？",
    "停止向品牌方直接寄样，取得引荐后按原流程跟踪。",
  );
}

function restaurantRows(add) {
  const noodles = add("招牌汤面", "门店菜单 · 第 3 页");
  link(
    noodles,
    2,
    "lead",
    "菜单展示汤面，汤底是否集中采购还不清楚。",
    "门店自制汤底还是总部统一配送？",
    "先确认决策人和试菜门店。",
    true,
  );
  link(
    noodles,
    4,
    "need",
    "区域厨务反馈各门店底味差异较大。",
    "厨务团队如何验收门店一致性？",
    "先确定对照门店与评价标准。",
  );
  link(
    add("卤味拼盘", "门店菜单 · 第 5 页"),
    0,
    "lead",
    "菜单新增卤味，供应链尚未核实。",
    "卤味是到店成品还是门店加工？",
    "先核实采购路径，成品外购时了解上游工厂。",
  );
  link(
    add("烧味饭", "门店菜单 · 第 7 页"),
    3,
    "hold",
    "门店反馈该单品已下架。",
    "是否仍有其他门店在售？",
    "等待菜单调整，暂不寄样。",
  );
}

function accountRows(account, records) {
  const rows = new Map();
  function add(name, source, subject = "") {
    const id = subject + "|" + name;
    if (!rows.has(id)) rows.set(id, { id, name, source, subject, links: [] });
    return rows.get(id);
  }
  const dealer = account.ch === 1;
  for (const x of records) {
    const [name, subject] = dealerExamples[account.id % dealerExamples.length];
    const row = dealer
      ? add(name, "联合走访记录", subject)
      : add(x.app, account.ch === 3 ? "客户菜单" : "产品目录");
    if (x.type === 3 && x.stage < 5) {
      link(
        row,
        x.product,
        x.stage >= 1 ? "testing" : "lead",
        "项目记录 · " + stages[x.stage] + "，约定跟进日 " + x.due + "。",
        "谁负责验收？目前最影响采用的是哪一项？",
        "核对现有项目记录，避免重复寄样。",
      );
    } else {
      const basis = dealer
        ? "下游联合走访确认该成品在用。进货量不能代替终端用量。"
        : x.type === 2
          ? "客户已确认该用途，近 28 天使用 " + x.usage + " 千克。"
          : "项目记录已确认首单及应用。";
      link(
        row,
        x.product,
        "supplied",
        basis,
        "现有方案的使用效果是否稳定？",
        "先核对实际使用和下次补货，再询问类似成品。",
      );
    }
  }
  if (dealer) dealerRows(add, account);
  if (account.ch === 2) industrialRows(add);
  if (account.ch === 3) restaurantRows(add);
  return Array.from(rows.values());
}

export function createCatalog({ sales, portfolio }) {
  const byId = new Map(
    sales.map((account) => [account.id, { account, records: [] }]),
  );
  for (const record of portfolio) {
    // A prospective distributor may share a fixture slot with an existing one.
    const entry = byId.get(record.baseId);
    if (
      !entry ||
      record.type === 1 ||
      entry.account.p !== record.p ||
      entry.account.client !== record.client ||
      entry.account.ch !== record.ch
    )
      continue;
    entry.records.push(record);
  }
  const catalog = new Map();
  for (const [id, { account, records }] of byId) {
    catalog.set(id, {
      customer: account.client,
      channel: account.ch,
      solutions,
      rows: accountRows(account, records),
    });
  }
  return catalog;
}
