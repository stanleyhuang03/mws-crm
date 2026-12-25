// Seeded SYNTHETIC dataset: three years of a fictional distributor-driven B2B
// seasoning business, emitted in the normalized model of server/data/schema.mjs
// (+ the `shipments` aggregate table, see Shipment in server/types.mjs), so it
// flows through the normal validate -> view-model -> scope pipeline.
//
// Purpose: performance tests and business-rule tests at realistic volume and
// SHAPE (Pareto revenue, long tail, seasonality, churn, injected events).
// Every company, person, open_id and tenant is invented. No cost/profit field
// exists anywhere. Same options (seed included) -> byte-identical tables.
//
// Pure: no I/O, no clock. CLI: scripts/generate-dataset.mjs. Benchmark:
// scripts/bench.mjs. Server: CRM_DATA_SOURCE=synthetic + CRM_ALLOW_FIXTURE=1.
import { TABLES } from "../schema.mjs";
import { elapsedShare } from "../shipments.mjs";

export const SYNTHETIC_TENANT = "synthetic-tenant";
export const DEFAULTS = Object.freeze({ seed: 7, customers: 1400, months: 36, asOf: "2026-12-15", scale: 1 });

// ------------------------------------------------------------------ business shape (tunable in one place)
export const SHAPE = Object.freeze({
  customersPerRep: 28, // 1400 customers -> 50 reps
  regions: [
    { name: "华南", weight: 0.32, cities: ["广州", "深圳", "佛山", "东莞", "汕头", "中山", "江门", "惠州"] },
    { name: "华东", weight: 0.3, cities: ["杭州", "宁波", "苏州", "南京", "无锡", "温州", "合肥", "嘉兴"] },
    { name: "华中", weight: 0.2, cities: ["武汉", "长沙", "郑州", "南昌", "宜昌", "株洲"] },
    { name: "西南", weight: 0.18, cities: ["成都", "重庆", "昆明", "贵阳", "南宁", "绵阳"] },
  ],
  managers: 5, // one per region, the largest region gets a second
  leads: 2,
  directors: 1,
  engineersPer1400: 6,
  channelMix: { 1: 400 / 1400, 2: 700 / 1400, 3: 300 / 1400 }, // 经销商 / 工业终端 / 餐饮终端
  monthlyRevenuePerRep: 1000, // 千元/月 -> 50 reps ≈ 6 亿元/年
  established: 0.7, // share of customers already buying before the window
  topShare: 0.3, topCount: 10 / 1400, // top 10 ≈ 30 %
  midShare: 0.5, midCount: 120 / 1400, // top 130 ≈ 80 %
  newSurvival4y: 0.25, // new customers: 25 % still buying after four years
  tailMonthlyChurn: 0.006,
  seniorReps: 3, // reps holding a large inherited book
  products: 60,
  families: [
    { name: "卤香膏", need: "卤制品增香", affinity: [3, 2, 3], size: 10 },
    { name: "肉韵膏", need: "肉制品提鲜", affinity: [2, 3, 2], size: 9 },
    { name: "骨汤料", need: "汤底与高汤", affinity: [2, 2, 3], size: 8 },
    { name: "烧味酱", need: "烧腊腌制", affinity: [2, 1, 3], size: 8 },
    { name: "鲜味粉", need: "复合调味粉", affinity: [3, 3, 1], size: 7 },
    { name: "腌制料", need: "预制菜腌制", affinity: [1, 3, 2], size: 7 },
    { name: "锅底料", need: "火锅与麻辣烫", affinity: [2, 1, 2], size: 6 },
    { name: "香辛油", need: "调味油", affinity: [1, 2, 1], size: 5 },
  ],
  reportedFamilies: 6, // flagship of the first N families is `reported`
});

// Spring Festival dates (pre-festival stocking peak, post-festival trough).
const FESTIVALS = {
  2019: "2019-02-05", 2020: "2020-01-25", 2021: "2021-02-12", 2022: "2022-02-01", 2023: "2023-01-22",
  2024: "2024-02-10", 2025: "2025-01-29", 2026: "2026-02-17", 2027: "2027-02-06", 2028: "2028-01-26",
  2029: "2029-02-13", 2030: "2030-02-03", 2031: "2031-01-23",
};

// ------------------------------------------------------------------ seeded randomness
function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
/** Independent stream per label: changing one part of the model does not reshuffle the others. */
export function rng(seed, label) {
  let a = hash32(seed + "/" + label);
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return {
    next,
    normal,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (p) => next() < p,
    logn: (sigma) => Math.exp(sigma * normal()),
    weighted(weights) {
      let total = 0;
      for (const w of weights) total += w;
      let x = next() * total;
      for (let i = 0; i < weights.length; i++) if ((x -= weights[i]) < 0) return i;
      return weights.length - 1;
    },
    hex: (n) => Array.from({ length: n }, () => Math.floor(next() * 16).toString(16)).join(""),
  };
}

// ------------------------------------------------------------------ dates (UTC day numbers)
const DAY = 86_400_000;
const toDay = (iso) => Date.parse(iso + "T00:00:00Z") / DAY;
const isoCache = new Map();
const isoOf = (day) => {
  let s = isoCache.get(day);
  if (!s) isoCache.set(day, (s = new Date(day * DAY).toISOString().slice(0, 10)));
  return s;
};
const absMonthOf = (day) => {
  const d = new Date(day * DAY);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};
const monthKey = (abs) => Math.floor(abs / 12) + "-" + String((abs % 12) + 1).padStart(2, "0");
const firstDayOfAbs = (abs) => Date.UTC(Math.floor(abs / 12), abs % 12, 1) / DAY;
const pad = (n, w) => String(n).padStart(w, "0");
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : 0;
};
function apportion(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (w / sum) * total);
  const out = raw.map(Math.floor);
  const order = raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; k < total - out.reduce((a, b) => a + b, 0); k++) out[order[k][1]]++;
  return out;
}

// ------------------------------------------------------------------ invented names
const SURNAMES = "赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦许何吕施张孔曹严华金魏陶姜谢邹喻柏窦章苏潘葛范彭鲁韦马方俞任袁柳鲍史唐薛雷贺倪汤殷罗毕郝安常乐于傅齐康伍余顾孟黄";
const GIVEN = "晓诚佳宁航青禾洋欣远言文然思嘉悦辰睿涵博浩宇泽轩逸舟岚雯琪婷楠瑶凯磊峰涛斌鹏昊霖哲";
const TRADE = "禾丰瑞源盛兴和信嘉润祥泰鑫福隆顺裕鸿昌茂永益达川汇新安康乐德宏锦聚华旺合友佳恒坤".split("");
const SUFFIX = {
  1: ["商行", "副食", "调味品经营部", "食品贸易", "商贸", "粮油调味"],
  2: ["食品", "食品科技", "肉制品", "速冻食品", "中央厨房", "休闲食品", "预制菜"],
  3: ["餐饮管理", "酒家", "连锁餐饮", "卤味连锁", "烧腊", "快餐", "火锅"],
};
const VARIANTS = ["经典型", "浓香型", "轻盐型", "商用装", "工业型", "餐饮型", "清香型", "特香型", "五香型", "鲜醇型", "低钠型", "复合型"];
const APPS = {
  1: ["连锁快餐", "卤味档口", "餐饮门店", "团餐厨房"],
  2: ["熟食产线", "速冻馅料", "卤味零食", "即食肉丸", "预制菜包"],
  3: ["广式烧味", "冬季汤锅", "餐饮门店", "团餐厨房"],
};
const CAUSES = ["门店闭店", "菜品换季", "菜单调整", "待客户确认", "产线检修", "采购节奏调整"];
const TASK_TEXT = [
  ["补货晚于惯例", "确认剩余库存和补货日期"],
  ["核实库存", "核实门店动销和在途库存"],
  ["试样待反馈", "约定复试日期，收回口味评价"],
  ["报价待确认", "核对用量和客户目标价"],
  ["排产待协调", "协调中试排期，回复交付日期"],
  ["首单待确认", "确认首单规格和采购日期"],
];
const SAMPLE_TEXT = [
  ["待客户试样", "约定客户测试人和反馈日"],
  ["待改样复测", "核对改样版本和复测时间"],
  ["标准品适配复核", "确认现有标准品能否直接应用"],
  ["待下游试销", "确定试销网点和样品规格"],
  ["待回收网点反馈", "收回网点试用结果和可接受价格"],
  ["待试产或试店", "明确生产线试产及验收条件"],
];
const FINISHED = ["卤鸡爪", "卤牛肉", "叉烧", "烧鹅", "速冻水饺", "肉丸", "火锅汤底", "酱香饼", "团餐卤肉", "冷藏便当", "即食鸡胸", "麻辣烫汤底", "香肠", "酱鸭", "梅菜扣肉"];
const LINK_TEXT = {
  supplied: ["联合走访确认该成品在用，进货量不能代替终端用量。", "现有方案的使用效果是否稳定？", "核对实际使用和下次补货。"],
  need: ["客户确认有比较第二套方案的需求，未确认采购。", "由哪位负责人验收对照样？", "安排对照验证并约定反馈日。"],
  testing: ["样品已在客户处验证。", "验证结论何时给出？", "跟进验证结果和量产条件。"],
  lead: ["拜访中提到潜在用途，采购权尚未确认。", "谁能安排测试？", "约定联合拜访，保留原供货路径。"],
  hold: ["客户暂缓调整配方。", "何时重新评估？", "季度回访时再确认。"],
};
const LINK_SOURCES = ["拜访记录", "联合走访记录", "技术交流纪要", "经销商联访纪要"];

function uniqueNames(r, count, make) {
  const seen = new Set();
  const out = [];
  for (let guard = 0; out.length < count; guard++) {
    let name = make();
    if (seen.has(name)) name = guard > count * 20 ? name + (out.length + 1) : null;
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

// ------------------------------------------------------------------ options
/** Normalizes and validates options; throws RangeError on nonsense. */
export function resolveOptions(options = {}) {
  const o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined && v !== "")) };
  const scale = Number(o.scale);
  const customers = Math.round(Number(o.customers) * scale);
  const months = Number(o.months);
  if (!Number.isFinite(scale) || scale <= 0) throw RangeError("scale 必须为正数");
  if (!Number.isInteger(customers) || customers < 8 || customers > 200_000) throw RangeError("customers 必须在 8–200000 之间");
  if (!Number.isInteger(months) || months < 1 || months > 120) throw RangeError("months 必须在 1–120 之间");
  if (typeof o.asOf !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(o.asOf) || isoOf(toDay(o.asOf)) !== o.asOf)
    throw RangeError("asOf 必须是 YYYY-MM-DD");
  return { seed: String(o.seed), customers, months, asOf: o.asOf, scale };
}

// ------------------------------------------------------------------ generator
/**
 * @param {{seed?:string|number, customers?:number, months?:number, asOf?:string, scale?:number}} [options]
 * @returns {{tenantKeys:string[], flowHosts:string[], tables:Record<string,object[]>, manifest:object}}
 *   `tables` follows server/data/schema.mjs TABLES (+ `shipments`); `manifest` describes
 *   the options, the window, product families and the injected events (not part of the model).
 */
export function generate(options) {
  const opt = resolveOptions(options);
  const { seed, customers: N, months } = opt;
  const R = (label) => rng(seed, label);
  const asOfDay = toDay(opt.asOf);
  const asOfAbs = absMonthOf(asOfDay);
  const startAbs = asOfAbs - months + 1;
  const startDay = firstDayOfAbs(startAbs);
  const [asY, asM, asD] = opt.asOf.split("-").map(Number);

  // ---- regions & staff
  const nReps = Math.max(SHAPE.regions.length, Math.round(N / SHAPE.customersPerRep));
  const repsPerRegion = apportion(nReps, SHAPE.regions.map((g) => g.weight));
  const regions = SHAPE.regions.map((g, i) => ({ code: "R" + pad(i + 1, 2), name: g.name }));
  const nEngineers = Math.max(2, Math.round((N / 1400) * SHAPE.engineersPer1400));
  const rs = R("staff");
  const people = uniqueNames(rs, nReps + SHAPE.managers + SHAPE.leads + SHAPE.directors + nEngineers, () => rs.pick(SURNAMES) + rs.pick(GIVEN) + (rs.chance(0.6) ? rs.pick(GIVEN) : ""));
  const openId = () => "ou_syn_" + rs.hex(24);
  const reps = [];
  repsPerRegion.forEach((n, g) => {
    for (let k = 0; k < n; k++) reps.push({ code: "S" + pad(reps.length + 1, 3), region: g, weight: rs.logn(0.3), senior: false });
  });
  // Inherited books: the first rep of the largest regions.
  for (let g = 0; g < Math.min(SHAPE.seniorReps, regions.length); g++) {
    const first = reps.find((p) => p.region === g);
    if (first) first.senior = true;
  }
  let nameIx = 0;
  const staff = reps.map((p) => ({
    code: p.code, name: people[nameIx++], openId: openId(), role: 0,
    regionCode: regions[p.region].code, monthlyTarget: 0, active: true, engineer: false,
  }));
  const bigRegion = repsPerRegion.indexOf(Math.max(...repsPerRegion));
  for (let k = 0; k < SHAPE.managers; k++)
    staff.push({
      code: "M" + pad(k + 1, 2), name: people[nameIx++], openId: openId(), role: 1,
      regionCode: regions[k < regions.length ? k : bigRegion].code, monthlyTarget: 0, active: true, engineer: false,
    });
  for (let k = 0; k < SHAPE.leads; k++)
    staff.push({ code: "L" + pad(k + 1, 2), name: people[nameIx++], openId: openId(), role: 2, regionCode: null, monthlyTarget: 0, active: true, engineer: false });
  for (let k = 0; k < SHAPE.directors; k++)
    staff.push({ code: "D" + pad(k + 1, 2), name: people[nameIx++], openId: openId(), role: 3, regionCode: null, monthlyTarget: 0, active: true, engineer: false });
  const engineerCodes = [];
  for (let k = 0; k < nEngineers; k++) {
    const code = "E" + pad(k + 1, 2);
    engineerCodes.push(code);
    staff.push({ code, name: people[nameIx++], openId: null, role: null, regionCode: null, monthlyTarget: 0, active: true, engineer: true });
  }

  // ---- products: families, life cycle trends, guide prices
  const rp = R("products");
  const products = [];
  const productMeta = [];
  const sizes = apportion(SHAPE.products, SHAPE.families.map((f) => f.size));
  SHAPE.families.forEach((fam, f) => {
    for (let v = 0; v < sizes[f]; v++) {
      const i = products.length;
      // v=0 flagship: old and slowly declining; late variants: launched inside the window and growing.
      const young = v >= sizes[f] - 2 && rp.chance(0.6);
      const launch = young ? startDay + rp.int(90, Math.max(91, (months - 4) * 30)) : -Infinity;
      const trend = v === 0 ? -0.02 - rp.next() * 0.06 : young ? 0.12 + rp.next() * 0.1 : -0.06 + rp.next() * 0.09;
      products.push({
        code: "P" + pad(i + 1, 3),
        name: fam.name + "·" + VARIANTS[v % VARIANTS.length] + (v >= VARIANTS.length ? v : ""),
        need: fam.need,
        reported: v === 0 && f < SHAPE.reportedFamilies,
      });
      productMeta.push({ family: f, variant: v, launch, trend, guide: rp.int(14, 58), popularity: 1 / (1 + v * 0.6) });
    }
  });
  const reportedIx = products.map((p, i) => (p.reported ? i : -1)).filter((i) => i >= 0);

  // ---- seasonality per channel (index: day - startDay)
  const span = asOfDay - startDay + 1;
  const season = { 1: new Float64Array(span), 2: new Float64Array(span), 3: new Float64Array(span) };
  const amp = { 1: 0.55, 2: 0.3, 3: 0.45 };
  const fests = Object.values(FESTIVALS).map(toDay);
  for (let i = 0; i < span; i++) {
    const day = startDay + i;
    const m = new Date(day * DAY).getUTCMonth() + 1;
    let pre = 0, post = 0;
    for (const F of fests) {
      if (day >= F - 35 && day < F) pre = 1;
      if (day >= F && day <= F + 12) post = 1;
    }
    for (const ch of [1, 2, 3])
      season[ch][i] = 1 + amp[ch] * pre - 0.6 * amp[ch] * post - (m === 7 || m === 8 ? 0.08 : 0) + (m === 9 ? 0.05 : 0);
  }

  // ---- customers: channel, size (Pareto by rank), life cycle, owner
  const rc = R("customers");
  const nEst = Math.round(N * SHAPE.established);
  const channelCounts = apportion(N, [1, 2, 3].map((c) => SHAPE.channelMix[c]));
  const channels = [];
  channelCounts.forEach((n, k) => { for (let j = 0; j < n; j++) channels.push(k + 1); });
  for (let i = channels.length - 1; i > 0; i--) {
    const j = Math.floor(rc.next() * (i + 1));
    [channels[i], channels[j]] = [channels[j], channels[i]];
  }
  const sizeMu = { 1: 0.2, 2: 1.0, 3: 0.5 };
  const sizeSigma = { 1: 1.6, 2: 1.1, 3: 0.9 };
  const cust = channels.map((ch, i) => ({ i, ch, established: i < nEst, score: rc.normal() * sizeSigma[ch] + sizeMu[ch] }));
  const est = cust.filter((c) => c.established).sort((a, b) => b.score - a.score);
  const monthlyTotal = nReps * SHAPE.monthlyRevenuePerRep;
  const nTop = Math.max(1, Math.round(N * SHAPE.topCount));
  const nMid = Math.max(1, Math.round(N * SHAPE.midCount));
  const nTail = Math.max(1, est.length - nTop - nMid);
  const tailShare = 1 - SHAPE.topShare - SHAPE.midShare - 0.02; // ~2 % comes from new customers
  const geo = (k, n, ratio) => (Math.pow(ratio, k) * (1 - ratio)) / (1 - Math.pow(ratio, n));
  est.forEach((c, rank) => {
    let w;
    if (rank < nTop) w = SHAPE.topShare * geo(rank, nTop, 0.9);
    else if (rank < nTop + nMid) w = SHAPE.midShare * geo(rank - nTop, nMid, Math.pow(0.163, 1 / nMid));
    else w = tailShare * geo(rank - nTop - nMid, nTail, Math.exp(-3.4 / nTail));
    c.rank = rank;
    c.level = w * monthlyTotal * rc.logn(0.08);
    c.growth = rank < nTop + nMid ? 0.03 + rc.normal() * 0.06 : 0.01 + rc.normal() * 0.1;
  });
  const newHazard = 1 - Math.pow(SHAPE.newSurvival4y, 1 / 48);
  for (const c of cust) {
    if (c.established) {
      c.first = startDay - rc.int(0, 60);
      const hazard = c.rank < nTop + nMid ? 0 : SHAPE.tailMonthlyChurn;
      c.end = Infinity;
      for (let m = 0; m < months; m++) if (rc.chance(hazard)) { c.end = startDay + m * 30.44 + rc.int(0, 29); break; }
    } else {
      c.rank = Infinity;
      c.level = monthlyTotal * 0.0003 * rc.logn(0.9);
      c.growth = 0.05 + rc.normal() * 0.15;
      c.first = startDay + rc.int(0, span - 1);
      c.end = Infinity;
      for (let d = c.first; d <= asOfDay; d += 30) if (rc.chance(newHazard)) { c.end = d + rc.int(0, 29); break; }
    }
    const L = c.level;
    c.cycle = (L > 800 ? 7 : L > 200 ? 10 : L > 60 ? 15 : L > 20 ? 25 : L > 5 ? 40 : 60) * (c.ch === 3 ? 0.8 : 1) * (0.85 + rc.next() * 0.4);
    c.jitter = 0.22;
  }
  // Region and owner. Big accounts lean to the senior rep of the region (inherited books).
  const repsIn = regions.map((_, g) => reps.filter((p) => p.region === g));
  for (const c of cust) {
    c.region = rc.weighted(repsPerRegion);
    const pool = repsIn[c.region];
    const senior = pool.find((p) => p.senior);
    c.owner = senior && c.rank < nTop + 50 && rc.chance(0.45) ? senior : pool[rc.weighted(pool.map((p) => p.weight))];
  }
  // Codes in shuffled order so the code reveals neither rank nor region.
  const order = cust.map((c) => [rc.next(), c]).sort((a, b) => a[0] - b[0]).map(([, c]) => c);
  order.forEach((c, k) => (c.code = "C" + pad(k + 1, 5)));
  const cities = SHAPE.regions.map((g) => g.cities);
  const usedNames = new Set();
  for (const c of order) {
    let name;
    do {
      const trade = rc.pick(TRADE) + rc.pick(TRADE);
      name = (c.ch === 3 && rc.chance(0.5) ? "" : rc.pick(cities[c.region])) + trade + rc.pick(SUFFIX[c.ch]);
    } while (usedNames.has(name));
    usedNames.add(name);
    c.name = name;
  }

  // Baskets: main product is a reported flagship (customers.productCode must be reported).
  const rb = R("baskets");
  for (const c of cust) {
    const famW = SHAPE.families.map((f) => f.affinity[c.ch - 1]);
    const main = reportedIx[rb.weighted(reportedIx.map((i) => famW[productMeta[i].family]))];
    const k = Math.max(1, Math.min(14, Math.round(1 + Math.log2(c.level + 1) * 1.5 + rb.normal() * 0.8)));
    const basket = [main];
    const weights = products.map((_, i) => famW[productMeta[i].family] * productMeta[i].popularity);
    for (let guard = 0; basket.length < k && guard < 200; guard++) {
      const j = rb.weighted(weights);
      if (!basket.includes(j)) basket.push(j);
    }
    const raw = basket.map((_, idx) => (idx === 0 ? 2.5 : 1) * -Math.log(1 - rb.next()));
    const sum = raw.reduce((a, b) => a + b, 0);
    c.basket = basket.map((j, idx) => {
      const share = raw[idx] / sum;
      return { j, share, q: Math.min(1, 0.3 + share * 3 + (c.cycle < 12 ? 0.3 : 0)) };
    });
  }

  // ---- injected events (rules must catch these)
  const re = R("events");
  const byRank = est.slice();
  const events = {};
  const stop = byRank[Math.min(2, byRank.length - 1)];
  stop.cutoff = asOfDay - 40;
  events.keyAccountStop = { customerCode: stop.code, lastOrderDate: isoOf(stop.cutoff), daysSilent: 40 };
  const dealer = byRank.find((c, k) => k >= nTop + nMid && c.ch === 1 && c !== stop) ?? byRank.find((c) => c.ch === 1 && c !== stop);
  if (dealer) {
    dealer.cycle = 30;
    dealer.jitter = 0.04;
    dealer.cutoff = asOfDay - 90;
    events.dealerLate = { customerCode: dealer.code, intervalDays: 30, lastOrderDate: isoOf(dealer.cutoff), cyclesLate: 2 };
  }
  const dropper = byRank.find((c, k) => k >= nTop && c.ch === 2 && c.basket.length >= 4 && c !== dealer);
  if (dropper) {
    const dropped = dropper.basket[1];
    dropped.q = 1;
    dropper.dropJ = dropped.j;
    dropper.dropAfter = asOfDay - 120;
    events.productDropped = { customerCode: dropper.code, productCode: products[dropped.j].code, stoppedAfter: isoOf(dropper.dropAfter) };
  }
  const decliner = byRank.find((c, k) => k >= 3 && k < nTop + 30 && ![stop, dealer, dropper].includes(c));
  if (decliner) {
    decliner.declineFrom = asOfDay - 183;
    events.decline = { customerCode: decliner.code, from: isoOf(decliner.declineFrom), factor: 0.6 };
  }
  // Dormant: no shipment in the last 12 months. Natural churn makes most; top up to a minimum.
  const minDormant = Math.max(5, Math.round(N * 0.01));
  const dormantNatural = cust.filter((c) => c.end <= asOfDay - 366);
  for (const c of est.slice().reverse()) {
    if (dormantNatural.length >= minDormant || months < 14) break;
    if (c.end > asOfDay - 366 && !c.cutoff) {
      c.end = asOfDay - 366 - re.int(1, Math.max(1, Math.min(300, span - 400)));
      dormantNatural.push(c);
    }
  }

  // ---- simulate orders -> shipments + metrics
  const ro = R("orders");
  const shipments = [];
  const monthStart = toDay(`${asY}-${pad(asM, 2)}-01`);
  const qStart = Date.UTC(asY, Math.floor((asM - 1) / 3) * 3, 1) / DAY;
  const lastYearDay = Date.UTC(asY - 1, asM - 1, Math.min(asD, new Date(Date.UTC(asY - 1, asM, 0)).getUTCDate())) / DAY;
  const pmStart = Date.UTC(asY - 1, asM - 1, 1) / DAY;
  const pqStart = Date.UTC(asY - 1, Math.floor((asM - 1) / 3) * 3, 1) / DAY;
  const pyStart = Date.UTC(asY - 1, 0, 1) / DAY;
  const pyEnd = Date.UTC(asY, 0, 1) / DAY - 1;
  for (const c of order) {
    const days = [];
    const end = Math.min(c.end, c.cutoff ?? Infinity, asOfDay);
    let d = c.established ? Math.max(startDay, c.first + ro.int(0, Math.round(c.cycle))) : c.first;
    while (d <= end) {
      days.push(d);
      d += Math.max(1, Math.round(c.cycle * Math.exp(c.jitter * ro.normal())));
    }
    if (c.cutoff !== undefined) {
      while (days.length && days.at(-1) > c.cutoff - 3) days.pop();
      days.push(c.cutoff);
    }
    if (!days.length) days.push(Math.min(asOfDay, Math.max(startDay, c.first)));
    const agg = new Map(); // abs*1000 + j -> {amount, orders, last}
    const m = { monthNow: 0, quarterNow: 0, monthPrior: 0, quarterPrior: 0, priorYear: 0, t12: 0 };
    const t12Product = new Map();
    for (const day of days) {
      const idx = day - startDay;
      const yrs = idx / 365.25;
      let life = c.established ? Math.pow(1 + c.growth, yrs) : Math.min(1, 0.25 + (0.75 * (day - c.first)) / 270) * Math.pow(1 + c.growth, Math.max(0, (day - c.first) / 365.25));
      if (c.declineFrom !== undefined && day >= c.declineFrom) life *= 0.6;
      const s = season[c.ch][idx];
      const abs = absMonthOf(day);
      let total = 0;
      let lines = 0;
      for (let b = 0; b < c.basket.length; b++) {
        const { j, share, q } = c.basket[b];
        const pm = productMeta[j];
        if (day < pm.launch) continue;
        if (j === c.dropJ && day > c.dropAfter) continue;
        if (b > 0 && !ro.chance(q)) continue;
        const amount = Math.max(0.05, ((c.level * share * c.cycle) / 30.44 / (b > 0 ? q : 1)) * s * life * Math.pow(1 + pm.trend, yrs) * ro.logn(0.25));
        const key = abs * 1000 + j;
        let a = agg.get(key);
        if (!a) agg.set(key, (a = { amount: 0, orders: 0, last: day }));
        a.amount += amount;
        a.orders++;
        a.last = day;
        total += amount;
        lines++;
        if (day > asOfDay - 365 && products[j].reported) t12Product.set(j, (t12Product.get(j) ?? 0) + amount);
      }
      if (!lines) continue;
      if (day >= monthStart) m.monthNow += total;
      if (day >= qStart) m.quarterNow += total;
      if (day >= pmStart && day <= lastYearDay) m.monthPrior += total;
      if (day >= pqStart && day <= lastYearDay) m.quarterPrior += total;
      if (day >= pyStart && day <= pyEnd) m.priorYear += total;
      if (day > asOfDay - 365) m.t12 += total;
    }
    const keys = [...agg.keys()].sort((a, b) => a - b);
    let lastDay = -Infinity;
    for (const key of keys) {
      const a = agg.get(key);
      shipments.push({
        customerCode: c.code,
        productCode: products[key % 1000].code,
        month: monthKey(Math.floor(key / 1000)),
        amount: r2(a.amount),
        orders: a.orders,
        lastOrderDate: isoOf(a.last),
      });
      if (a.last > lastDay) lastDay = a.last;
    }
    const gaps = [];
    for (let k = Math.max(1, days.length - 6); k < days.length; k++) gaps.push(days[k] - days[k - 1]);
    c.metrics = m;
    c.lastDay = lastDay;
    c.firstDay = days[0];
    c.interval = gaps.length ? Math.max(1, Math.round(median(gaps))) : Math.round(c.cycle);
    let bestJ = c.basket[0].j;
    for (const [j, v] of t12Product) if (v > (t12Product.get(bestJ) ?? 0)) bestJ = j;
    c.mainJ = products[bestJ].reported ? bestJ : c.basket[0].j;
  }

  // ---- customer master + metrics
  const customers = [];
  const customerMetrics = [];
  const sortedCust = order; // already in code order
  for (const c of sortedCust) {
    const m = c.metrics;
    const age = Math.max(0, asOfDay - c.lastDay);
    customers.push({
      code: c.code, name: c.name, channel: c.ch, ownerCode: c.owner.code, regionCode: regions[c.region].code,
      productCode: products[c.mainJ].code, priorYearNetWan: r1(m.priorYear / 10), isNew: c.firstDay > asOfDay - 365,
    });
    const guide = productMeta[c.mainJ].guide;
    const discount = Math.min(0.1, Math.max(-0.03, Math.log10(1 + c.level) * 0.025 + rc.normal() * 0.015));
    customerMetrics.push({
      customerCode: c.code, monthNow: r1(m.monthNow), quarterNow: r1(m.quarterNow), monthPrior: r1(m.monthPrior),
      quarterPrior: r1(m.quarterPrior), ageDays: age, intervalDays: c.interval, lateDays: age - c.interval,
      guidePrice: guide, price: r2(guide * (1 - discount)),
    });
  }
  // Rep targets: last-12-month book × 1.05–1.15, rounded to 10 千元.
  const book = new Map();
  for (const c of cust) book.set(c.owner.code, (book.get(c.owner.code) ?? 0) + c.metrics.t12 / 12);
  for (const s of staff) if (s.role === 0) s.monthlyTarget = Math.max(50, Math.round(((book.get(s.code) ?? 0) * (1.05 + rs.next() * 0.1)) / 10) * 10);

  // ---- tasks, engagements, samples, catalog links (realistic volumes, dates around asOf)
  const rt = R("activity");
  const dateNear = (lo, hi) => isoOf(asOfDay + rt.int(lo, hi));
  const isActive = (c) => asOfDay - c.lastDay <= 180;
  const customerTasks = [];
  const engagements = [];
  const samples = [];
  const catalogLinks = [];
  const assigneeFor = (c) => (rt.chance(0.08) ? "区域经理" : rt.chance(0.04) ? "项目负责人" : c.owner.code);
  const prospects = new Set();
  for (const c of sortedCust) {
    const m = c.metrics;
    const impact = Math.round(m.t12 / 12);
    const late = asOfDay - c.lastDay - c.interval;
    const active = isActive(c);
    if (active && (late > c.interval * 0.5 || rt.chance(0.3))) {
      const [reason, next] = late > c.interval * 0.5 ? TASK_TEXT[0] : TASK_TEXT[rt.int(1, TASK_TEXT.length - 1)];
      customerTasks.push({
        customerCode: c.code, reason, next, due: dateNear(-7, 14), done: rt.chance(0.1), assignee: assigneeFor(c),
        priority: c.rank < nTop + nMid || late > c.interval, exec: rt.chance(0.15), impact,
      });
    }
    if (!active && !rt.chance(0.05)) continue;
    const common = () => ({
      productCode: products[rt.chance(0.6) ? c.mainJ : rt.pick(reportedIx)].code,
      stage: rt.int(0, 6), age: rt.int(0, 90), impact, base: rt.int(20, 200), usage: rt.int(5, 160),
      cause: rt.pick(CAUSES), launch: rt.int(0, 30), stores: c.ch === 3 ? rt.int(3, 60) : rt.int(0, 8),
      app: rt.pick(APPS[c.ch]), due: dateNear(-12, 20), assignee: assigneeFor(c), done: rt.chance(0.12),
    });
    const add = (type, extra) => engagements.push({ code: "G" + pad(engagements.length + 1, 6), type, customerCode: c.code, ...common(), ...extra });
    if (c.ch === 1) {
      if (rt.chance(0.6)) {
        const norm = rt.int(20, 300);
        const sold = Math.round(norm * (0.6 + rt.next() * 0.8));
        add(0, {
          norm, sold, stock: rt.chance(0.2) ? null : rt.int(0, norm), transit: rt.chance(0.7) ? 0 : rt.int(1, 80),
          gap: asOfDay - c.lastDay - c.interval, interval: c.interval, elapsed: asOfDay - c.lastDay,
        });
      }
      if (rt.chance(0.15)) {
        let name;
        do name = rt.pick(cities[c.region]) + rt.pick(TRADE) + rt.pick(TRADE) + rt.pick(SUFFIX[1]);
        while (usedNames.has(name) || prospects.has(name));
        prospects.add(name);
        add(1, { prospectName: name, days: rt.int(1, 45) });
      }
    } else {
      if (rt.chance(0.5)) add(2, {});
      if (rt.chance(c.rank < nTop + nMid ? 0.6 : 0.2)) {
        const extra = { days: rt.int(1, 30) };
        const stage = rt.int(0, 6);
        if (stage >= 2) Object.assign(extra, { incrementWan: r1(3 + rt.next() * 40), supportDays: rt.int(2, 15) });
        if (stage >= 5) extra.production = dateNear(-60, 0);
        if (stage >= 6) extra.amount = r1(5 + rt.next() * 80);
        add(3, { ...extra, stage });
      }
    }
    // Samples: application engineers, last ~18 months.
    const nSamples = rt.chance(c.ch === 1 ? 0.15 : 0.4) ? rt.int(1, 3) : 0;
    for (let k = 0; k < nSamples; k++) {
      const date = asOfDay - rt.int(0, 540);
      const old = date < asOfDay - 120;
      const won = date < asOfDay - 60 && rt.chance(0.35);
      const [reason, next] = won ? ["已下首单", "核对首单应用结果"] : rt.pick(SAMPLE_TEXT);
      samples.push({
        code: "Y" + pad(samples.length + 1, 6), customerCode: c.code, engineerCode: rt.pick(engineerCodes),
        productCode: products[rt.pick(reportedIx)].code, date: isoOf(date), group: rt.int(0, 4), won,
        days: rt.int(1, 5), hours: r1(2 + rt.next() * 28), impact, reason, next,
        due: old ? isoOf(date + rt.int(14, 60)) : dateNear(-10, 20), done: old ? rt.chance(0.9) : rt.chance(0.15),
      });
    }
    // Catalog (finished product × our product) links.
    if (rt.chance(0.45)) {
      const rows = rt.int(1, 4);
      const pairs = new Set();
      for (let k = 0; k < rows; k++) {
        const subject = c.ch === 1 ? rt.pick(TRADE) + rt.pick(TRADE) + rt.pick(["中央厨房", "食品厂", "餐饮"]) : "";
        const finishedProduct = rt.pick(FINISHED);
        const nLinks = rt.int(1, 3);
        for (let l = 0; l < nLinks; l++) {
          const j = rt.chance(0.5) ? rt.pick(c.basket).j : rt.int(0, products.length - 1);
          const pair = subject + "|" + finishedProduct + "|" + j;
          if (pairs.has(pair)) continue;
          pairs.add(pair);
          const status = ["supplied", "need", "testing", "lead", "hold"][rt.weighted([35, 15, 20, 20, 10])];
          const [basis, question, next] = LINK_TEXT[status];
          catalogLinks.push({
            code: "L" + pad(catalogLinks.length + 1, 6), customerCode: c.code, subject, finishedProduct,
            productCode: products[j].code, status, basis, question, next, source: rt.pick(LINK_SOURCES), branch: rt.chance(0.1),
          });
        }
      }
    }
  }

  events.dormant = order.filter((c) => c.lastDay <= asOfDay - 366).map((c) => c.code);

  const tables = {
    settings: [{ asOf: opt.asOf, keyAccountWan: 100 }],
    regions,
    staff,
    products,
    flows: [],
    customers,
    customerMetrics,
    customerTasks,
    engagements,
    samples,
    catalogLinks,
    shipments,
  };
  enrichForSchema(tables, {
    r: R("enrich"), asOf: opt.asOf, asOfDay, months, cust: order, engineerCodes, reportedIx,
    familyOfProduct: new Map(products.map((p, i) => [p.code, productMeta[i].family])),
    familyOfIndex: (j) => productMeta[j].family, keyRank: nTop + nMid,
  });
  return {
    tenantKeys: [SYNTHETIC_TENANT],
    flowHosts: [],
    tables,
    manifest: {
      generator: "server/data/sources/synthetic.mjs",
      fictional: true,
      options: opt,
      window: { from: monthKey(startAbs), to: monthKey(asOfAbs) },
      products: products.map((p, i) => ({ code: p.code, family: SHAPE.families[productMeta[i].family].name })),
      seniorReps: reps.filter((p) => p.senior).map((p) => p.code),
      events,
      counts: Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.length])),
    },
  };
}

// The schema is being extended by other work (families, per-family figures,
// targets, gates, signal policy, sample outcomes). Fill a table or field only
// when server/data/schema.mjs declares it, so the emitted model never carries
// anything the schema does not know, and the heaviest optional payload (all
// policy gates on) is what the benchmark measures.
const SIGNAL_DEFAULTS = { minOrdersForInterval: 3, lateRatio: 1.5, declinePct: 20, declineWindows: 2, sampleStallDays: 14, rdReplyDays: 7, dealerMinAnnualWan: 5 };
const FOCUS = ["口味复刻", "成本替代", "工艺适配", "新品开发", "稳定性改良"];
const NEW_FAMILIES = new Set([6, 7]); // 锅底料, 香辛油: growth families for reporting
function enrichForSchema(tables, ctx) {
  const { r, asOf, asOfDay, months, cust, engineerCodes } = ctx;
  const hasTable = (t) => Boolean(TABLES[t]);
  const has = (t, f) => Boolean(TABLES[t]?.fields?.[f]);
  const settings = tables.settings[0];
  if (has("settings", "priorYear")) settings.priorYear = months >= 13;
  if (has("settings", "features")) {
    const keys = Object.keys(TABLES.settings.fields.features.fields ?? {});
    settings.features = Object.fromEntries(keys.map((k) => [k, true]));
  }
  if (has("settings", "signals")) {
    const keys = Object.keys(TABLES.settings.fields.signals.fields ?? SIGNAL_DEFAULTS);
    settings.signals = Object.fromEntries(keys.filter((k) => k in SIGNAL_DEFAULTS).map((k) => [k, SIGNAL_DEFAULTS[k]]));
  }
  const byCode = new Map(cust.map((c) => [c.code, c]));

  if (hasTable("families")) {
    const famCode = (f) => "F" + pad(f + 1, 2);
    tables.families = SHAPE.families.map((f, i) => ({ code: famCode(i), name: f.name }));
    if (has("customers", "mainFamilyCode"))
      for (const c of tables.customers) c.mainFamilyCode = famCode(ctx.familyOfIndex(byCode.get(c.code).mainJ));
    if (hasTable("customerFamilies")) {
      // Same comparison basis as server/data/shipments.mjs (折算口径): the
      // prior-year month that matches the running month counts by its elapsed
      // share, so family rows compare like the customer totals above them.
      const share = elapsedShare(asOf);
      const [y, m] = asOf.split("-").map(Number);
      const cur = y * 12 + m - 1;
      const qs = cur - (cur % 3);
      const F = SHAPE.families.length;
      const acc = new Map(); // customer -> Float64Array(F*4) + first month per family
      for (const s of tables.shipments) {
        let a = acc.get(s.customerCode);
        if (!a) acc.set(s.customerCode, (a = { v: new Float64Array(F * 4), first: new Array(F).fill(Infinity), firstAny: Infinity }));
        const f = ctx.familyOfProduct.get(s.productCode);
        const mi = Number(s.month.slice(0, 4)) * 12 + Number(s.month.slice(5, 7)) - 1;
        if (mi === cur) a.v[f * 4] += s.amount;
        if (mi === cur - 12) a.v[f * 4 + 1] += s.amount * share;
        if (mi >= qs) a.v[f * 4 + 2] += s.amount;
        if (mi >= qs - 12 && mi <= cur - 12) a.v[f * 4 + 3] += s.amount * (mi === cur - 12 ? share : 1);
        if (mi < a.first[f]) a.first[f] = mi;
        if (mi < a.firstAny) a.firstAny = mi;
      }
      const rows = [];
      for (const c of tables.customers) {
        const a = acc.get(c.code);
        if (!a) continue;
        for (let f = 0; f < F; f++) {
          const first = a.first[f] > cur - 12 && a.first[f] !== Infinity && a.firstAny < a.first[f];
          const now = r1(a.v[f * 4]), prior = r1(a.v[f * 4 + 1]), qNow = r1(a.v[f * 4 + 2]), qPrior = r1(a.v[f * 4 + 3]);
          const state = (n, o) => (n > 0 ? (o > 0 ? "在供" : "新增") : o > 0 ? "停购" : "");
          rows.push({
            customerCode: c.code, familyCode: famCode(f), isNewFamily: NEW_FAMILIES.has(f), firstPurchase: first,
            referringTeam: first && r.chance(0.3) ? r.pick(["研发", "项目组", "大区"]) : null,
            monthNow: now, monthPrior: prior, quarterNow: qNow, quarterPrior: qPrior,
            mState: state(now, prior), mKind: "", mEvidence: "", mAction: "", mApp: "", mOwner: "",
            qState: state(qNow, qPrior), qKind: "", qEvidence: "", qAction: "", qApp: "", qOwner: "",
          });
        }
      }
      tables.customerFamilies = rows;
    }
  }
  for (const c of tables.customers) {
    const g = byCode.get(c.code);
    if (has("customers", "engineerCode") && c.channel !== 1 && g.rank < ctx.keyRank) c.engineerCode = r.pick(engineerCodes);
    if (has("customers", "annualTarget") && c.priorYearNetWan >= 5) {
      const annual = Math.round(c.priorYearNetWan * 10 * (1.03 + r.next() * 0.15)); // 千元
      c.annualTarget = annual;
      if (has("customers", "monthTarget")) c.monthTarget = Math.round(annual / 12);
      if (has("customers", "quarterTarget")) c.quarterTarget = Math.round(annual / 4);
    }
  }
  tables.samples.forEach((s, i) => {
    if (has("samples", "sampleNumber")) s.sampleNumber = i + 1;
    if (has("samples", "focusCategory")) s.focusCategory = r.pick(FOCUS);
    if (s.won && has("samples", "firstOrderDate")) {
      const first = Math.min(asOfDay, toDay(s.date) + r.int(20, 50));
      s.firstOrderDate = isoOf(first);
      if (has("samples", "firstShipment")) s.firstShipment = r1(2 + r.next() * 40);
      if (first + 30 <= asOfDay && r.chance(0.6) && has("samples", "repeatOrderDate")) {
        s.repeatOrderDate = isoOf(first + r.int(20, Math.min(90, asOfDay - first)));
        if (has("samples", "repeatShipment")) s.repeatShipment = r1(2 + r.next() * 60);
      }
    }
  });
  if (has("engagements", "shortName"))
    for (const e of tables.engagements) e.shortName = (e.prospectName ?? byCode.get(e.customerCode).name).replace(/^(广州|深圳|佛山|东莞|汕头|中山|江门|惠州|杭州|宁波|苏州|南京|无锡|温州|合肥|嘉兴|武汉|长沙|郑州|南昌|宜昌|株洲|成都|重庆|昆明|贵阳|南宁|绵阳)/, "").slice(0, 2);
  // Case dates read by server/data/signals.mjs (only if the schema declares them).
  for (const field of ["stageSince", "stageEnteredAt", "stageDate", "updatedAt", "lastUpdate"]) {
    if (has("engagements", field)) for (const e of tables.engagements) e[field] = isoOf(asOfDay - Math.min(e.age, r.int(0, 45)));
    if (has("samples", field)) for (const s of tables.samples) s[field] = isoOf(Math.max(toDay(s.date), asOfDay - r.int(0, 30)));
  }
  for (const field of ["rdSince", "rdRequestedAt", "requestedAt"])
    if (has("samples", field)) for (const s of tables.samples) s[field] = s.date;
}

/** Same hash for the same tables: used by the determinism test and printed by the CLI. */
export async function datasetHash(tables) {
  const { createHash } = await import("node:crypto");
  const h = createHash("sha256");
  for (const name of Object.keys(tables).sort()) h.update(name + "\n" + JSON.stringify(tables[name]) + "\n");
  return h.digest("hex");
}

// ------------------------------------------------------------------ data source
/** Options from env: CRM_SYNTHETIC_SEED / _CUSTOMERS / _MONTHS / _AS_OF / _SCALE. */
export function syntheticOptions(env = {}) {
  const num = (v) => (v === undefined || v === "" ? undefined : Number(v));
  return resolveOptions({
    seed: env.CRM_SYNTHETIC_SEED,
    customers: num(env.CRM_SYNTHETIC_CUSTOMERS),
    months: num(env.CRM_SYNTHETIC_MONTHS),
    asOf: env.CRM_SYNTHETIC_AS_OF,
    scale: num(env.CRM_SYNTHETIC_SCALE),
  });
}

/**
 * Same interface as createFixtureSource(). Simulated data must never silently
 * stand in for staff data: refused unless CRM_ALLOW_FIXTURE=1.
 */
export function createSyntheticSource({ env = {} } = {}) {
  if (env.CRM_ALLOW_FIXTURE !== "1")
    throw Object.assign(Error("CRM_DATA_SOURCE=synthetic 会用模拟数据代替员工数据，仅在设置 CRM_ALLOW_FIXTURE=1 时允许"), { config: true });
  const options = syntheticOptions(env);
  let cached = null; // deterministic: generate once per process
  return {
    name: "synthetic",
    options,
    async load() {
      cached ??= generate(options);
      return { tenantKeys: cached.tenantKeys, flowHosts: cached.flowHosts, tables: cached.tables };
    },
  };
}
