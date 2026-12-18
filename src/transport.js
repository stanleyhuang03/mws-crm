function redirectUnauthorized(response) {
  if (root.dataset.view !== "staff" || response.status !== 401) return false;
  location.replace("/crm/auth/login");
  return true;
}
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
async function loadRole(i) {
  if (!access.preview) return;
  const request = ++roleRequest;
  root.setAttribute?.("aria-busy", "true");
  try {
    const next = await api("example?role=" + i);
    if (!next || request !== roleRequest) return;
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
  const next = await api(root.dataset.view === "staff" ? "state" : "example");
  if (!next) return;
  useSnapshot(next);
  changeRole(access.role);
}
boot().catch(() => {
  root.innerHTML =
    '<div class="loading">未能加载工作台。<a href="/crm/">重新连接</a></div>';
});
