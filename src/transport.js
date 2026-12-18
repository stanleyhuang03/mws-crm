async function api(path, args) {
  if (root.dataset.view === "static") {
    const role = new URL(path, location.origin).searchParams.get("role") || "0";
    if (args || !/^example(?:[?]role=[0-3])?$/.test(path))
      throw Error("只读演示");
    const file = await fetch("/crm/demo/role-" + role + ".json", {
      cache: "no-store",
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
      : { cache: "no-store" },
  );
  if (response.status === 401) {
    await fetch("/crm/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    throw Error("登录过期");
  }
  const json = await response.json();
  if (!response.ok) throw Error(json.error || "操作未成功");
  return json;
}
async function logout() {
  await api("logout", {});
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
async function loadRole(i) {
  if (!access.preview) return;
  const request = ++roleRequest;
  root.setAttribute?.("aria-busy", "true");
  try {
    const next = await api("example?role=" + i);
    if (request !== roleRequest) return;
    useSnapshot(next);
    changeRole(i);
  } catch {
    if (request === roleRequest) {
      S.notice = "岗位数据暂时不可用，已保留当前视图。";
      draw();
    }
  } finally {
    if (request === roleRequest) root.removeAttribute?.("aria-busy");
  }
}
async function boot() {
  if (location.hash.startsWith("#access="))
    history.replaceState(null, "", "/crm/");
  access = await api(root.dataset.view === "staff" ? "state" : "example");
  useSnapshot(access);
  changeRole(access.role);
}
boot().catch(() => {
  root.innerHTML =
    '<div class="loading">未能加载工作台。<a href="/crm/">重新连接</a></div>';
});
