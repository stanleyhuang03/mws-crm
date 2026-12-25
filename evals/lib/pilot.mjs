// 虚构的试点多维表格，单元格形状与飞书接口一致。供数据层题目的检查使用。
import { json, load } from "./check.mjs";

const day = (d) => Date.parse(d + "T00:00:00+08:00");
const txt = (t) => [{ type: "text", text: t }];
export const who = (id) => [{ id, name: "某人" }];
const link = (id) => ({ link_record_ids: [id] });

export const example = (dir) => json(dir, "config/bitable-mapping.example.json");

export const person = (id, code, title) => ({
  record_id: "recST" + code,
  fields: { 编码: txt(code), 员工名称: txt("员工" + code), 人员: who(id), "人员.职务": { type: 3, value: [title] } },
});
export const post = (n, id, fields) => ({ record_id: "recSR" + n, fields: { "人员 2": who(id), ...fields } });
const customer = (n, category, owner) => ({
  record_id: "recC" + n,
  fields: { 金蝶客户编码: txt("01.000" + n), 客户名称: txt("虚构客户" + n), 客户类别: category, 业务员姓名: who(owner) },
});

export function pilot(mapping) {
  const t = mapping.tables;
  return {
    [t.staff.tableId]: [person("ou_a", "S001", "业务员"), person("ou_b", "S002", "业务员"), person("ou_e", "R001", "研发助理")],
    [t.staff.join.tableId]: [
      post(1, "ou_a", { 所属区域: "华东", 在职状态: "在职" }),
      post(2, "ou_b", { 所属区域: "华南", 在职状态: "在职" }),
      post(3, "ou_e", { 在职状态: "在职" }),
    ],
    [t.customers.tableId]: [customer(1, "甜味-工业", "ou_a"), customer(2, "甜味-经销商", "ou_b")],
    [t.products.tableId]: [{ record_id: "recP01", fields: { 产品编码: txt("P01"), 产品名称: txt("虚构产品一") } }],
    [t.orders.tableId]: [
      { record_id: "recO1", fields: { 订单内码: "1001", 订单日期: txt("2026-12-03"), 金蝶客户编码: txt("01.0001"), 订单状态: "已审核" } },
      { record_id: "recO2", fields: { 订单内码: "1002", 订单日期: txt("2026-12-05"), 金蝶客户编码: txt("01.0002"), 订单状态: "已审核" } },
    ],
    [t.orderLines.tableId]: [
      { record_id: "recL1", fields: { 订单内码: "1001", 产品编码: txt("P01"), 销售金额: 12000 } },
      { record_id: "recL2", fields: { 订单内码: "1002", 产品编码: txt("P01"), 销售金额: 8000 } },
    ],
    [t.samples.tableId]: [
      { record_id: "recY1", fields: { 样品编号: "1", 关联客户: link("recC1"), 关联产品: link("recP01"), 申请人: who("ou_e"), 申请日期: day("2026-10-08"), 样品状态: "已寄送" } },
    ],
  };
}

/** 映射 + 记录 → 数据源原始表。 */
export async function read(dir, mapping, rows) {
  const { createBitableSource, validateMapping } = await load(dir, "server/data/sources/bitable.mjs");
  const feishu = {
    async *bitableRecords(_app, tableId, { fieldNames }) {
      for (const { record_id, fields } of rows[tableId] ?? [])
        yield { record_id, fields: Object.fromEntries(Object.entries(fields).filter(([k]) => fieldNames.includes(k))) };
    },
  };
  return createBitableSource({ feishu, mapping: validateMapping(structuredClone(mapping)), asOf: "2026-12-15" }).load();
}
