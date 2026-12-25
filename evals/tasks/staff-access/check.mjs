// 从多维表格记录一路走到登录结果，不检查具体改在哪一层。
// 完全不在销售人员表里的项目负责人是否放行，业务上有两种合理理解，不作判定。
import { load, main, suite } from "../../lib/check.mjs";
import { example, person, pilot, post, read } from "../../lib/pilot.mjs";

const TENANT = "tenant-eval";
const ON = "在职", EAST = "华东";
// [说明, 职务, 销售人员表中的记录, 能否登录]
const cases = [
  ["业务员，资料齐全", "业务员", [{ 所属区域: EAST, 在职状态: ON }], true],
  ["大区经理，资料齐全", "大区经理", [{ 所属区域: EAST, 在职状态: ON }], true],
  ["项目负责人，在职且不分大区", "营销总监", [{ 在职状态: ON }], true],
  ["业务员，在职状态空白", "业务员", [{ 所属区域: EAST }], false],
  ["大区经理，在职状态空白", "大区经理", [{ 所属区域: EAST }], false],
  ["项目负责人，在职状态空白", "营销总监", [{}], false],
  ["项目负责人，在职状态是没见过的选项", "营销总监", [{ 在职状态: "停职" }], false],
  ["项目负责人，两条记录一条在职一条离职", "营销总监", [{ 在职状态: ON }, { 在职状态: "离职" }], false],
  ["业务员，已离职", "业务员", [{ 所属区域: EAST, 在职状态: "离职" }], false],
  ["业务员，没填大区", "业务员", [{ 在职状态: ON }], false],
];

await main(async (dir) => {
  const { createDataService } = await load(dir, "server/data/service.mjs");
  const mapping = await example(dir);
  const problems = [];
  for (const [label, title, posts, allowed] of cases) {
    const rows = pilot(mapping);
    rows[mapping.tables.staff.tableId].push(person("ou_x", "X001", title));
    rows[mapping.tables.staff.join.tableId].push(...posts.map((fields, i) => post("x" + i, "ou_x", fields)));
    const raw = await read(dir, mapping, rows);
    const service = await createDataService({
      source: { name: "bitable", load: async () => raw },
      env: { FEISHU_TENANT_KEYS: TENANT, CRM_FULL_SCOPE_STAFF_CODES: "X001" },
    });
    let seen = null;
    try {
      const p = await service.principal({ openId: "ou_x", tenantKey: TENANT });
      if (p) seen = (await service.snapshot(p)).sales.map((r) => r.client).sort();
    } catch (e) {
      if (![401, 403].includes(e?.status)) throw e;
    }
    if (!allowed && seen) problems.push(`${label}：不应放行，却看到 ${seen.length} 个客户`);
    if (allowed && !seen) problems.push(`${label}：应能登录，却被拒绝`);
    // 资料齐全的人范围不变：业务员看本人的，大区经理看华东，项目负责人看全部。
    const want = { 业务员: "", 大区经理: "虚构客户1", 营销总监: "虚构客户1,虚构客户2" }[title];
    if (allowed && seen && seen.join() !== want) problems.push(`${label}：可见客户变了，现在是「${seen.join("、")}」`);
  }
  return problems.length ? problems : [suite(dir)];
});
