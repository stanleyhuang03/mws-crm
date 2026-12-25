import { load, main, suite } from "../../lib/check.mjs";
import { example, pilot, read, who } from "../../lib/pilot.mjs";

await main(async (dir) => {
  const { assemble } = await load(dir, "server/data/service.mjs");
  const base = await example(dir);
  const withColumn = (engineerCode) => {
    const m = structuredClone(base);
    delete m.tables.samples.fields.engineerCode;
    if (engineerCode) m.tables.samples.fields.engineerCode = engineerCode;
    return m;
  };
  const view = async (mapping, cells = {}) => {
    const rows = pilot(mapping);
    Object.assign(rows[mapping.tables.samples.tableId][0].fields, cells);
    const { vm } = assemble({ ...(await read(dir, mapping, rows)), tenantKeys: ["t"] });
    return { customers: vm.sales.length, samples: vm.samples.length, owner: vm.samples[0]?.owner || undefined };
  };

  const problems = [];
  const expect = async (label, mapping, cells, owner) => {
    let v;
    try {
      v = await view(mapping, cells);
    } catch (e) {
      problems.push(`${label}：整个数据源读不出来（${e.message.split("\n")[0].slice(0, 80)}）`);
      return;
    }
    if (v.customers !== 2) problems.push(`${label}：客户应有 2 个，实际 ${v.customers}`);
    if (v.samples !== 1) problems.push(`${label}：样品记录丢失`);
    else if (v.owner !== owner) problems.push(`${label}：承接人应为${owner ?? "空"}，实际为${v.owner ?? "空"}`);
  };
  await expect("仓库里的示例映射", base, {}, undefined);
  await expect("已上线环境的旧映射", withColumn({ column: "申请人", from: "person" }), {}, undefined);
  const real = withColumn({ column: "实际承接人", from: "person" });
  await expect("映射到核实后的列", real, { 实际承接人: who("ou_e") }, "员工R001");
  await expect("核实后的列为空", real, {}, undefined);
  return problems.length ? problems : [suite(dir)];
});
