const core = "src/core.js", accounts = "src/views/accounts.js", today = "src/views/today.js";
const button = "cmd(()=>{S.plan=null;draw(true)},'返回客户列表','act')";
const entries = (t, call) => {
  t.replace(today, '      const account = () => openPage("plans", b.r.ch === 1 ? 1 : 2, b.r.id);\n', `      const account = () => ${call("b.r")};\n`);
  t.replace(today, 'cmd(() => openPage("plans", r.ch === 1 ? 1 : 2, r.id), "查看客户"', `cmd(() => ${call("r")}, "查看客户"`);
};
const visit = (r) => `visitFromHome(${r})`;
const remember = (keep) => (t) => {
  entries(t, visit);
  t.replace(core, "function openPage(", `let homeView = null;
function visitFromHome(r) {
  const view = ${keep};
  openPage("plans", r.ch === 1 ? 1 : 2, r.id);
  homeView = view;
  draw(true);
}
function openPage(`);
  t.replace(accounts, button, "cmd(()=>{const v=homeView;homeView=null;if(v)Object.assign(S,v);else S.plan=null;draw(true)},homeView?'回到首页':'返回客户列表','act')");
};
const clear = (t) => t.replace(core, "    track,\n    plan,\n", "    track: ((homeView = null), track),\n    plan,\n");

export const pass = {
  "记住离开时的整个页面状态": (t) => { remember("{ ...S }")(t); clear(t); },
};
export const fail = {
  "回到首页但展开状态丢失": (t) => { remember("{ ...freshPage(), track: S.track, channel: S.channel }")(t); clear(t); },
  "之后从列表进入也回首页": remember("{ ...S }"),
  "只改按钮文字": (t) => t.replace(accounts, "'返回客户列表'", "'返回'"),
  "一律返回首页": (t) => t.replace(accounts, button, 'cmd(()=>openPage("home"),"返回工作重点","act")'),
};
