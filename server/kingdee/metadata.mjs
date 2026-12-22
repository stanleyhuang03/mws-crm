function invalid() {
  throw new TypeError("金蝶表单字段定义无效");
}

function labelOf(names) {
  if (names == null) return "";
  if (!Array.isArray(names)) invalid();
  const name =
    names.find((n) => n?.Key === 2052 || n?.Key === "2052") ??
    (names.length === 1 ? names[0] : undefined);
  return typeof name?.Value === "string" ? name.Value : "";
}

// QueryBusinessInfo may include defaults and operations. Project only field
// labels and their identifiers for the server-side mapping check.
export function normalizeBusinessInfo(formId, payload) {
  const result = payload?.Result;
  const info = result?.NeedReturnData;
  if (
    typeof formId !== "string" ||
    !formId.trim() ||
    result?.ResponseStatus?.IsSuccess !== true ||
    !Array.isArray(info?.Entrys) ||
    (typeof info.Id === "string" &&
      info.Id.toLowerCase() !== formId.toLowerCase())
  )
    invalid();

  const fields = [];
  for (const entry of info.Entrys) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) invalid();
    if (entry.Fields == null) continue;
    const entity = entry.Key ?? "";
    if (typeof entity !== "string" || !Array.isArray(entry.Fields)) invalid();
    for (const field of entry.Fields) {
      const key = field?.Key;
      if (typeof key !== "string" || !key.trim()) invalid();
      fields.push({ entity, key, label: labelOf(field.Name) });
    }
  }
  if (!fields.length) invalid();
  return fields;
}
