#!/usr/bin/env node
// Offline check of a Bitable mapping against dumped API responses, before the
// pilot connects. Runs the exact production pipeline (bitable source →
// validation → shipments → view-model → signals → per-rep snapshot) through a
// fake Feishu client that reads files instead of the network.
//
//   node scripts/bitable-check.mjs --mapping <mapping.json> --dump <dir> [--as-of YYYY-MM-DD]
//
// <dir> holds one file per table id, <tableId>.json: the raw records/search
// response pages as returned by the API — an array of pages, or one page.
// A page is {code, data: {items, has_more}} or {items}; each item has
// record_id and fields. Columns not named in the mapping are dropped, as the
// API does with field_names.
//
// Output is counts only: no cell values, no people's names, no customer names.
// Exit code 1 when the mapping is invalid, a table cannot be read, a required
// table has no valid rows, or the service would refuse the data (too many
// excluded rows).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readMapping, createBitableSource } from "../server/data/sources/bitable.mjs";
import { assemble, GUARDED as REJECT_CHECKED } from "../server/data/service.mjs";
import { principalFor, scopeSnapshot } from "../server/data/scope.mjs";
import { CHANNELS, ROLES } from "../server/data/schema.mjs";
import { isMain } from "./is-main.mjs";

const REQUIRED = ["staff", "customers", "products", "shipments"];
// Same tables and default ratio as the service's refusal rule (service.mjs).

/** A FeishuClient whose bitableRecords reads <dir>/<tableId>.json. */
export function dumpClient(dir) {
  const seen = new Map(); // tableId -> {requested:Set, present:Set}
  return {
    seen,
    async *bitableRecords(appToken, tableId, { fieldNames } = {}) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(tableId)) throw Object.assign(Error("多维表格标识无效"), { code: 1254041 });
      let text;
      try {
        text = await readFile(join(dir, tableId + ".json"), "utf8");
      } catch {
        throw Object.assign(Error("缺少导出文件"), { code: 1254041 });
      }
      const pages = [JSON.parse(text)].flat();
      const s = seen.get(tableId) ?? { requested: new Set(fieldNames), present: new Set() };
      seen.set(tableId, s);
      for (const page of pages) {
        if (page?.code !== undefined && page.code !== 0) throw Object.assign(Error("导出页含错误码"), { code: page.code });
        for (const item of (page?.data ?? page)?.items ?? []) {
          const fields = {};
          for (const [k, v] of Object.entries(item.fields ?? {})) {
            if (!fieldNames || fieldNames.includes(k)) {
              fields[k] = v;
              s.present.add(k);
            }
          }
          yield { record_id: item.record_id, fields };
        }
      }
    },
  };
}

const groupCount = (rows, key) => {
  const out = new Map();
  for (const r of rows) out.set(key(r), (out.get(key(r)) ?? 0) + 1);
  return [...out].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
};

/**
 * @returns {Promise<{ok: boolean, lines: string[]}>}
 */
export async function check({ mappingPath, dumpDir, client, asOf, maxReject = 0.2, maxPending = 0.5 }) {
  const lines = [];
  const say = (s = "") => lines.push(s);
  let mapping;
  try {
    mapping = await readMapping(mappingPath);
  } catch (e) {
    say("映射无效：");
    for (const p of e.problems ?? [e.message]) say("  - " + p);
    return { ok: false, lines };
  }
  const feishu = client ?? dumpClient(dumpDir);
  let loaded;
  try {
    loaded = await createBitableSource({ feishu, mapping, asOf }).load();
  } catch (e) {
    say("读取失败：");
    for (const p of e.problems ?? [e.message]) say("  - " + p);
    return { ok: false, lines };
  }

  const { report, dataset, vm } = assemble(loaded, { tenantKeys: ["check"] });
  let ok = true;
  say(`数据日期 ${dataset.asOf ?? "无"}`);
  say("");
  say("各表行数（读取 / 有效 / 排除）：");
  for (const [table, c] of Object.entries(report.counts)) {
    if (!c.loaded && !mapping.tables[table] && table !== "shipments") continue;
    say(`  ${table}: ${c.loaded} / ${c.valid} / ${c.excluded}`);
  }
  for (const [table, c] of Object.entries(report.counts)) if (c.pending) say(`  ${table}: 待处理 ${c.pending}（未分配负责人或尚未开户，不计为排除）`);
  for (const table of ["orders", "orderLines"]) if (loaded.excluded?.[table]) say(`  ${table}: 排除 ${loaded.excluded[table]}`);
  const skipped = Object.entries(loaded.skipped ?? {});
  if (skipped.length) {
    say("");
    say("按映射跳过（不计为错误）：");
    for (const [table, reasons] of skipped) for (const [reason, n] of Object.entries(reasons)) say(`  ${table} · ${reason}: ${n}`);
  }
  if (loaded.stats?.orders) {
    const s = loaded.stats.orders;
    say("");
    say(`订单汇总：订单 ${s.orders}（使用 ${s.ordersUsed}，按状态跳过 ${s.ordersSkipped}），明细 ${s.lines}（使用 ${s.linesUsed}，排除 ${s.linesExcluded}）`);
  }
  const missing = [];
  for (const [tableId, s] of feishu.seen) {
    const absent = [...s.requested].filter((c) => !s.present.has(c));
    if (absent.length) missing.push(`  ${tableId}: ${absent.join("、")}`);
  }
  if (missing.length) {
    say("");
    say("导出中从未出现的列（列名错误，或该列全部为空）：");
    for (const m of missing) say(m);
  }

  say("");
  if (!report.errors.length) say("错误：无");
  else {
    say(`错误 ${report.errors.length} 条（按 表 · 字段 · 原因 汇总）：`);
    for (const [k, n] of groupCount(report.errors, (e) => `${e.table} · ${e.field} · ${e.reason}`)) say(`  ${k}: ${n}`);
  }
  if (report.fatal) {
    say("");
    say("失败：缺少有效设置记录");
    say("结论：不能接入");
    return { ok: false, lines };
  }

  say("");
  const staffByRole = groupCount(dataset.staff, (s) => (s.engineer ? "应用工程师" : s.role === null ? "非 CRM 用户" : ROLES[s.role]));
  say("人员按岗位：" + staffByRole.map(([k, n]) => `${k} ${n}`).join("，"));
  say("人员可登录：" + dataset.staff.filter((s) => s.openId && principalFor(s.code, dataset)).length);
  say("客户按渠道：" + groupCount(dataset.customers, (c) => CHANNELS[c.channel]).map(([k, n]) => `${k} ${n}`).join("，"));
  say("区域数：" + dataset.regions.length + "，产品数：" + dataset.products.length);
  const months = [...new Set((dataset.shipments ?? []).map((s) => s.month))].sort();
  say(
    dataset.shipments
      ? `出库月汇总 ${dataset.shipments.length} 行，覆盖 ${months.length} 个月` + (months.length ? `（${months[0]} 至 ${months.at(-1)}）` : "")
      : "出库月汇总：未提供",
  );
  const dq = dataset.dataQuality, yes = (v) => (v ? "有" : "无");
  say(`上年基期：月 ${yes(dq.priorYear)}${dq.priorYearQuarter === undefined ? "" : " · 季 " + yes(dq.priorYearQuarter) + " · 上一完整自然年 " + yes(dq.priorCalendarYear)}${dq.historyFrom ? " · 出库历史自 " + dq.historyFrom : ""}${dq.baseline ? "（" + dq.baseline + "）" : ""}`);
  say(`跟进 ${vm.portfolio.length}，样品 ${vm.samples.length}`);
  // A base whose last stage option is "won" never reaches the model's final
  // stage (6): without a done mapping those cases stay open for good.
  const eng = mapping.tables.engagements?.fields;
  const top = eng?.stage?.map ? Math.max(...[...eng.stage.map.values()].filter(Number.isFinite)) : 6;
  if (top < 6 && !eng.done)
    say(`提示：engagements 的阶段最高映射到 ${top}，没有取值到达终点 6，也没有映射 done。成交的商机会一直触发阶段停滞提醒；请用 done 把结束状态（如成交）标为已结束。`);

  let signals = [];
  try {
    const { computeSignals } = await import("../server/data/signals.mjs");
    signals = computeSignals({ dataset, viewmodel: vm, asOf: dataset.asOf, policy: dataset.policy }) ?? [];
    say("信号按类型：" + (groupCount(signals, (s) => s.kind).map(([k, n]) => `${k} ${n}`).join("，") || "无"));
  } catch (e) {
    say("信号计算失败：" + (e?.name ?? "Error"));
  }

  let largest = 0;
  for (const s of dataset.staff) {
    if (s.role !== 0) continue;
    const p = principalFor(s.code, dataset);
    if (!p) continue;
    largest = Math.max(largest, Buffer.byteLength(JSON.stringify(scopeSnapshot(p, vm, signals))));
  }
  say(`最大一线业务快照：${(largest / 1024).toFixed(1)} KB`);

  say("");
  for (const table of REQUIRED) {
    if (!report.counts[table]?.valid) {
      ok = false;
      say(`失败：必需表 ${table} 没有有效行`);
    }
  }
  for (const table of REJECT_CHECKED) {
    const c = report.counts[table];
    if (c.loaded && c.excluded / c.loaded > maxReject) {
      ok = false;
      say(`失败：${table} 排除比例 ${((100 * c.excluded) / c.loaded).toFixed(1)}% 超过 ${maxReject * 100}%，服务会拒绝加载`);
    }
    if (c.loaded && c.pending / c.loaded > maxPending) {
      ok = false;
      say(`失败：${table} 待处理比例 ${((100 * c.pending) / c.loaded).toFixed(1)}% 超过 ${maxPending * 100}%，服务会拒绝加载`);
    }
  }
  for (const table of ["engagements", "samples"]) {
    const c = report.counts[table];
    if (c.loaded && c.excluded / c.loaded > maxReject)
      say(`提示：${table} 排除比例 ${((100 * c.excluded) / c.loaded).toFixed(1)}%。服务照常加载，这些行不会显示，项目负责人会看到条数，其他岗位看到「部分数据未能读取」；请核对源表。`);
  }
  say(ok ? "结论：可以接入" : "结论：不能接入");
  return { ok, lines };
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: { mapping: { type: "string" }, dump: { type: "string" }, "as-of": { type: "string" }, help: { type: "boolean" } },
  });
  if (values.help || !values.mapping || !values.dump) {
    console.log("用法：node scripts/bitable-check.mjs --mapping <映射文件> --dump <导出目录> [--as-of YYYY-MM-DD]");
    process.exit(values.help ? 0 : 1);
  }
  const rawReject = process.env.CRM_DATA_MAX_REJECT_RATIO;
  const maxReject = rawReject === undefined || rawReject === "" ? 0.2 : Number(rawReject);
  if (!(maxReject >= 0 && maxReject <= 1)) {
    console.error("CRM_DATA_MAX_REJECT_RATIO 必须是 0–1 之间的小数");
    process.exit(1);
  }
  const rawPending = process.env.CRM_DATA_MAX_PENDING_RATIO;
  const maxPending = rawPending === undefined || rawPending === "" ? 0.5 : Number(rawPending);
  if (!(maxPending >= 0 && maxPending <= 1)) {
    console.error("CRM_DATA_MAX_PENDING_RATIO 必须是 0–1 之间的小数");
    process.exit(1);
  }
  const { ok, lines } = await check({ mappingPath: values.mapping, dumpDir: values.dump, asOf: values["as-of"], maxReject, maxPending });
  console.log(lines.join("\n"));
  process.exit(ok ? 0 : 1);
}
