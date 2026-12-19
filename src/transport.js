function redirectUnauthorized(response) {
  if (root.dataset.view !== "staff" || response.status !== 401) return false;
  location.replace("/crm/auth/login");
  return true;
}
function spaceControl(){
 const staff=root.dataset.view==="staff";
 if(staff&&!access.canTest)return "";
 const choices=staff?[["staff","员工数据"],["staff-test","测试数据"]]:[["demo","演示数据"],["test","测试数据"]];
 return '<label class="pick spacePick"><select data-space="true" aria-label="数据空间">'+choices.map(([id,title])=>'<option value="'+id+'" '+(root.dataset.space===id?'selected':'')+'>'+title+'</option>').join('')+'</select></label>';
}
function sourcePath(space,role){
 if(space==="staff")return "state";
 if(space==="staff-test")return "staff-test";
 return (space==="test"?"test":"example")+(role?"?role="+role:"");
}
async function api(path, args, signal) {
  if (root.dataset.view === "static") {
    const role = new URL(path, location.origin).searchParams.get("role") || "0";
    if (args || !/^(?:example|test)(?:[?]role=[0-3])?$/.test(path))
      throw Error("只读演示");
    const file = await fetch((path.startsWith("test")?"/crm/test-data/role-":"/crm/demo/role-") + role + ".json", {
      cache: "no-store",signal,
    });
    if (!file.ok) throw Error("未能读取演示数据");
    return file.json();
  }
  const response = await fetch(
    "/crm/" + path,
    args
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(args),
        }
      : { cache: "no-store",signal },
  );
  if (redirectUnauthorized(response)) return null;
  const json = await response.json();
  if (!response.ok) throw Error(json.error || "操作未成功");
  return json;
}
async function logout() {
  if (await api("logout", {}) === null) return;
  location.replace("/crm/");
}
let roleRequest = 0;
const related = new Map();
function useSnapshot(next) {
  useMeta(next.meta);
  access = next;
  sales = next.sales;
  samples = next.samples;
  portfolio = next.portfolio;
  related.clear();
  for (const row of portfolio) {
    if (!related.has(row.baseId)) related.set(row.baseId, []);
    related.get(row.baseId).push(row);
  }
}
let activeSwitch;
function loadRole(i){
 if(!access.preview || ![0,1,2,3].includes(i)) return;
 return switchContext(root.dataset.space,i);
}
async function switchContext(space,role){
 const staff=root.dataset.view==="staff";
 if(staff?!(space==="staff"||space==="staff-test"&&access.canTest):!["demo","test"].includes(space))return;
 const request=++roleRequest;
 activeSwitch?.abort();
 activeSwitch=typeof AbortController==="function"?new AbortController():null;
 root.setAttribute?.("aria-busy","true");
 const old=access, oldSpace=root.dataset.space;
 try{
  const next=await api(sourcePath(space,role),undefined,activeSwitch?.signal);
  if(!next||request!==roleRequest)return;
  if(next.role!==role||next.preview===staff||next.space&&next.space!==space||
    (space==="staff-test"&&next.space!=="staff-test"))throw Error("数据空间不匹配");
  useSnapshot(next);
  root.dataset.space=space;
  changeRole(next.role);
 }catch{
  if(request===roleRequest){
    root.dataset.space=oldSpace;
    if(access!==old){useSnapshot(old);changeRole(old.role)}
    S.notice="切换失败，仍在原数据空间。";draw();
  }
 }finally{if(request===roleRequest)root.removeAttribute?.("aria-busy")}
}
async function boot(){
 if(location.hash.startsWith("#access=")) history.replaceState(null,"","/crm/");
 const staff=root.dataset.view==="staff";
 root.dataset.space=staff?"staff":"demo";
 const preloaded=!staff&&root.dataset.view==="example"&&document.getElementById("crm-initial");
 const next=preloaded?.textContent?JSON.parse(preloaded.textContent):await api(staff?"state":"example");
 if(!next)return;
 useSnapshot(next);
 changeRole(access.role);
}
boot().catch(() => {
  root.innerHTML =
    '<div class="loading">未能加载工作台。<a href="/crm/">重新连接</a></div>';
});
