// Only call this on demo/fixtures.json. Real records must never be used to
// manufacture test data. IDs intentionally overlap so a stale cache is visible.
import masterdata from "./masterdata.json" with { type: "json" };

const aliases = new Map([
  ["丰禾商行", "海桥商行"],
  ["成记副食", "青洲副食"],
  ["广源调味", "和丰调味"],
  ["佳盛商贸", "新泉商贸"],
  ["瑞味食品", "云岭食品"],
  ["三和食品", "丰源食品"],
  ["好味餐饮", "北湾餐饮"],
  ["粤香厨房", "岭海厨房"],
  ["恒信商贸", "新港商贸"],
  ["广泰副食", "西桥副食"],
  ["合丰食品行", "楠溪食品行"],
  ["新源商行", "东亭商行"],
]);

// Keep city prefixes, distinct two-character shorthand, and the same name
// across every related record. Type 1 prospects have no customer account yet.
function clientName(original) {
  const city =
    masterdata.demo.cities.find((name) => original.startsWith(name)) ?? "";
  const stem = original.slice(city.length);
  return city + (aliases.get(stem) ?? stem) + "（测试）";
}

export function testFixtures(raw) {
  const fixtures = structuredClone(raw);
  for (const rows of [fixtures.sales, fixtures.portfolio, fixtures.samples]) {
    for (const row of rows) row.client = clientName(row.client);
  }
  // Keep year-to-date comparisons, underlying keys, and the first two months of
  // this quarter intact. Dealer demand falls while industrial demand increases.
  for (const row of fixtures.sales) {
    const [month, quarter] = row.now;
    const factor = [0.58, 1.38, 0.95, 1.04, 1.62, 0.85, 0.8, 1.22][row.id % 8];
    const revised = Math.round(month * factor);
    row.now = [revised, quarter - month + revised];
  }

  const due = masterdata.asOf;
  const scenarios = new Map([
    [500, { stock: 132, transit: 8, sold: 36, due }],
    [501, { stage: 4, due }],
    [503, { stage: 1, due }],
    [508, { app: "卤味鸡肉丸", usage: 28 }],
    [509, { app: "卤味鸡肉丸", stage: 3, due }],
    [511, { stage: 2, due }],
    [660, { app: "便携卤牛肉", stage: 4, due }],
    [662, { app: "春季鸡汤面", stage: 2, due }],
  ]);
  for (const row of fixtures.portfolio) {
    const scenario = scenarios.get(row.id);
    if (scenario) Object.assign(row, scenario);
  }
  for (const sample of fixtures.samples) {
    if (sample.id % 4 === 0) sample.hours += 6;
  }
  return fixtures;
}
