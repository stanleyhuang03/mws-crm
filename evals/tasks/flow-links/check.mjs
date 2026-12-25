import { demoState, json, main, suite, text, workbench } from "../../lib/check.mjs";

// 2023 年以后才进入浏览器的接口，旧版内置浏览器没有。
class OldURL extends URL {}
for (const k of ["parse", "canParse"]) Object.defineProperty(OldURL, k, { value: undefined });

const FLOW = "初次拜访登记";
const HOSTS = ["forms.example"];
const cases = [
  ["https://forms.example/start?a=1&b=2", HOSTS, true, "允许的 https 地址"],
  ["https://other.example/start", HOSTS, false, "不在允许列表的域名"],
  ["https://forms.example.evil.test/start", HOSTS, false, "以允许域名开头的其他域名"],
  ["https://evil.test/?u=https://forms.example/", HOSTS, false, "参数里带允许域名的其他地址"],
  ["https://forms.example@evil.test/", HOSTS, false, "把允许域名写成用户名的地址"],
  ["http://forms.example/start", HOSTS, false, "http 地址"],
  ["javascript:alert(1)//forms.example", HOSTS, false, "脚本地址"],
  ["不是网址", HOSTS, false, "无法解析的地址"],
  [undefined, HOSTS, false, "没有配置地址"],
  ["https://forms.example/start", undefined, false, "没有允许列表"],
];

await main(async (dir) => {
  const meta = await json(dir, "demo/masterdata.json");
  const page = async (nav, extra) => {
    const state = await demoState(dir, 0);
    if (extra) state.meta = { ...meta, ...state.meta, ...extra };
    const wb = await workbench(dir, state, { URL: OldURL });
    wb.click(nav);
    return wb;
  };
  const links = (html, name) => [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/gs)]
    .filter((m) => text(m[2]).includes(name))
    .map((m) => ({ href: (m[1].match(/href="([^"]*)"/)?.[1] ?? "").replace(/&amp;/g, "&"), blank: /target="_blank"/.test(m[1]) }));

  const problems = [];
  for (const [url, flowHosts, allowed, label] of cases) {
    let wb;
    try {
      wb = await page(/新商开发/, { flows: { [FLOW]: { url, kind: "form" } }, flowHosts });
    } catch (e) {
      problems.push(`${label}：旧版浏览器中页面打不开（${e.message.split("\n")[0]}）`);
      continue;
    }
    const found = links(wb.html(), FLOW);
    if (allowed) {
      if (!found.some((a) => a.href === url && a.blank)) problems.push(`${label}：没有变成新窗口链接`);
    } else {
      if (found.length) problems.push(`${label}：不应成为链接`);
      if (!wb.buttons().some((b) => b.text.includes(FLOW))) problems.push(`${label}：说明按钮不见了`);
    }
  }
  if (problems.length) return problems;

  // 其他页面的流程按钮也要生效；没有 meta 的演示快照保持说明按钮。
  const url = "https://forms.example/visit";
  const other = await page(/我的客户/, { flows: { 拜访记录: { url, kind: "form" } }, flowHosts: HOSTS });
  other.click(/客户详情|年度计划|项目跟进/);
  if (!links(other.html(), "拜访记录").some((a) => a.href === url)) problems.push("客户页的「拜访记录」没有变成链接");
  const plain = await page(/新商开发/);
  if (!plain.buttons().some((b) => b.text.includes(FLOW))) problems.push("演示快照没有 meta 时，说明按钮不见了");
  return problems.length ? problems : [suite(dir)];
});
