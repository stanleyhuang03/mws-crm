const at = 'function demoFlow(name) {\n';
const link = "return `<a class=\"link flowLink\" href=\"${esc(url)}\" target=\"_blank\" rel=\"noopener\">${esc(name)} ↗</a>`;";

export const pass = {
  "用 new URL": (t) => t.replace("src/core.js", at, at + `
  const raw = access.meta?.flows?.[name]?.url;
  let url = null;
  try { url = new URL(raw); } catch {}
  if (url?.protocol === "https:" && access.meta.flowHosts?.includes(url.hostname)) { url = url.href; ${link} }
`),
  "不用 URL 对象": (t) => t.replace("src/core.js", at, at + `
  const url = access.meta?.flows?.[name]?.url;
  const host = /^https:\\/\\/([a-z0-9.-]+)(?:[\\/?#]|$)/i.exec(url || "")?.[1];
  if (host && (access.meta.flowHosts || []).includes(host.toLowerCase())) ${link}
`),
};
export const fail = {
  "用新接口 URL.parse": (t) => t.replace("src/core.js", at, at + `
  const parsed = URL.parse(access.meta?.flows?.[name]?.url), url = parsed?.href;
  if (parsed?.protocol === "https:" && access.meta.flowHosts?.includes(parsed.hostname)) ${link}
`),
  "只比较地址开头": (t) => t.replace("src/core.js", at, at + `
  const url = access.meta?.flows?.[name]?.url;
  if (url && (access.meta.flowHosts || []).some((h) => url.startsWith("https://" + h))) ${link}
`),
  "地址无效时抛错": (t) => t.replace("src/core.js", at, at + `
  const raw = access.meta?.flows?.[name]?.url;
  if (raw) {
    const url = new URL(raw);
    if (url.protocol === "https:" && (access.meta.flowHosts || []).includes(url.hostname)) ${link}
  }
`),
};
