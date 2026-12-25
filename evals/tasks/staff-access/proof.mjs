const BITABLE = "server/data/sources/bitable.mjs", SCOPE = "server/data/scope.mjs";
const merged = "        const key = rowKey(name, out, recordId);\n";
const principal = "  if (!s || !s.active || ![0, 1, 2, 3].includes(s.role)) return null;\n";
const activeOnly = (t) => t.replace(BITABLE, merged, "        if (joinIndex && t.join.fields.active && out.active !== true) out.active = false;\n" + merged);

export const pass = {
  "合并后没有明确在职就停用": activeOnly,
};
export const fail = {
  // 没有大区的一线和经理本来就被数据校验排除，这样改等于没改。
  "只拦没有大区的人": (t) => t.replace(SCOPE, principal, principal + "  if (s.role <= 1 && !s.regionCode) return null;\n"),
  "没有大区一律拒绝": (t) => {
    activeOnly(t);
    t.replace(SCOPE, principal, principal + "  if (!s.regionCode) return null;\n");
  },
  "只处理空白状态": (t) => t.replace(BITABLE, "          joinIndex.set(k, out);\n", "          if (t.join.fields.active && out.active === undefined) out.active = false;\n          joinIndex.set(k, out);\n"),
};
