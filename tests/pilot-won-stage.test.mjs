// 示例映射下，已成交的商机是结束状态：不再触发「阶段停滞」提醒。全部为虚构数据。
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBitableSource, validateMapping } from "../server/data/sources/bitable.mjs";
import { assemble } from "../server/data/service.mjs";
import { computeSignals } from "../server/data/signals.mjs";
import { check } from "../scripts/bitable-check.mjs";

const example = JSON.parse(await readFile(new URL("../config/bitable-mapping.example.json", import.meta.url), "utf8"));
const who = (id) => [{ id }];
const link = (id) => ({ link_record_ids: [id] });

function base(m) {
  const opp = (n, stage, since) => ({ record_id: "recE" + n, fields: { 关联客户: link("recC1"), 阶段: stage, 阶段变更日期: since, 销售负责人: who("ou_a") } });
  return {
    [m.staff.tableId]: [{ record_id: "recS1", fields: { 编码: "S001", 员工名称: "员工S001", 人员: who("ou_a"), "人员.职务": "业务员" } }],
    [m.staff.join.tableId]: [{ record_id: "recR1", fields: { "人员 2": who("ou_a"), 所属区域: "南区", 在职状态: "在职", Q1目标: 3000, Q2目标: 3000, Q3目标: 3000, Q4目标: 3000 } }],
    [m.customers.tableId]: [{ record_id: "recC1", fields: { 金蝶客户编码: "C001", 客户名称: "虚构食品厂", 客户类别: "咸味-工业", 业务员姓名: who("ou_a") } }],
    [m.products.tableId]: [{ record_id: "recP1", fields: { 产品编码: "P1", 产品名称: "虚构产品" } }],
    [m.orders.tableId]: [{ record_id: "recO1", fields: { 订单内码: "SO1", 订单日期: "2026-12-01", 金蝶客户编码: "C001", 订单状态: "已审核" } }],
    [m.orderLines.tableId]: [{ record_id: "recL1", fields: { 订单内码: "SO1", 产品编码: "P1", 销售金额: 12000 } }],
    [m.engagements.tableId]: [opp(1, "成交", "2026-10-01"), opp(2, "报价", "2026-11-01"), opp(3, "试单", "2026-12-10")],
    [m.samples.tableId]: [],
    [m.customerTasks.tableId]: [],
  };
}

async function run(mappingJson) {
  const mapping = validateMapping(mappingJson);
  const tables = base(mapping.tables);
  const feishu = { async *bitableRecords(app, table) { yield* tables[table] ?? []; } };
  const loaded = await createBitableSource({ feishu, mapping, asOf: "2026-12-15" }).load();
  const { dataset, vm } = assemble({ ...loaded, tenantKeys: ["t"] });
  const signals = computeSignals({ dataset, viewmodel: vm, asOf: dataset.asOf, policy: dataset.policy });
  return { vm, signals, tables };
}

test("成交 75 天的商机不再提醒阶段停滞；仍在推进的商机照常提醒", async () => {
  const { vm, signals } = await run(example);
  const [won, quoting, trial] = vm.portfolio;
  assert.deepEqual([won.stage, won.done], [5, true], "成交：阶段仍是首单，状态为已结束");
  assert.deepEqual([quoting.stage, quoting.done, trial.done], [3, false, false]);
  const stalls = signals.filter((s) => s.kind === "sampleStall");
  assert.deepEqual(stalls.map((s) => s.caseId), [quoting.id], "只有停在报价 44 天的商机提醒");
  assert.match(stalls[0].reason, /第 4 阶段已停留 44 天/);
});

test("映射核对：最高阶段到不了终点、又没有映射 done 时给出提示", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "won-stage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dump = async (mappingJson) => {
    for (const [tableId, records] of Object.entries(base(validateMapping(mappingJson).tables)))
      await writeFile(join(dir, tableId + ".json"), JSON.stringify([{ code: 0, data: { items: records, has_more: false } }]));
    const path = join(dir, "mapping.json");
    await writeFile(path, JSON.stringify(mappingJson));
    return (await check({ mappingPath: path, dumpDir: dir, asOf: "2026-12-15" })).lines.join("\n");
  };
  const fine = await dump(example);
  assert.match(fine, /信号按类型：sampleStall 1/);
  assert.doesNotMatch(fine, /一直触发阶段停滞/);
  const old = structuredClone(example);
  delete old.tables.engagements.fields.done;
  assert.match(await dump(old), /提示：engagements 的阶段最高映射到 5.*一直触发阶段停滞/);
});
