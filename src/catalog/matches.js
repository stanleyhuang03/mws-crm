import { runNode, purchasePaths } from "../intelligence.js";
// Mounted only on demand. Each instance owns its handlers and active request.
const labels = {
  supplied: "已供货",
  need: "需求已确认",
  testing: "验证中",
  lead: "待核实",
  hold: "暂不推进",
};
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
export function mount(
  host,
  { customer, preview, close, downstreamNames, redirectUnauthorized },
) {
  let status = "",
    product = "",
    page = 0,
    record = null,
    chosen = null,
    route = -1,
    controller,
    disposed = false;
  const select = (key, list, current, caption) =>
    '<select aria-label="' +
    caption +
    '" data-filter="' +
    key +
    '"><option value="">' +
    caption +
    "</option>" +
    list
      .map(
        ([v, t]) =>
          '<option value="' +
          esc(v) +
          '" ' +
          (current === v ? "selected" : "") +
          ">" +
          esc(t) +
          "</option>",
      )
      .join("") +
    "</select>";
  const button = (key, label, cls = "") =>
    '<button type="button" class="' +
    cls +
    '" data-action="' +
    esc(key) +
    '">' +
    esc(label) +
    "</button>";
  function inspect() {
    const box = host.querySelector(".match-evidence");
    if (!box || !chosen) return;
    const [i, id] = chosen,
      row = record.rows[i],
      solution = record.solutions.find((s) => s.id === id);
    const link = row.links.find((x) => x.product === id);
    const answer = runNode("cross-sell", {
      row,
      link,
      route,
      channel: record.channel,
    });
    box.innerHTML =
      "<div><small>" +
      esc(
        [downstreamNames && row.subject, answer.source]
          .filter(Boolean)
          .join(" · "),
      ) +
      "</small><h3>" +
      esc(row.name) +
      " × " +
      esc(solution.name) +
      "</h3><p>" +
      esc(answer.basis) +
      '</p><p class="nodeCaution">' +
      esc(answer.caution) +
      '</p><div class="match-options">' +
      (link?.branch && link.status === "lead" && !link.conflict
        ? "<small>采购路径假设</small>" +
          purchasePaths
            .map((name, k) =>
              button("route:" + k, name, route === k ? "picked" : "").replace(
                "<button ",
                '<button aria-pressed="' + (route === k) + '" ',
              ),
            )
            .join("")
        : "") +
      "</div></div><div><small>下次拜访 · " +
      esc(answer.confidence) +
      "</small><h3>" +
      esc(answer.question) +
      "</h3><p>" +
      esc(answer.next) +
      "</p></div>";
  }
  function render() {
    const { rows, solutions, total, offset } = record;
    const cols = solutions.filter((s) => !product || s.id === product);
    const controls =
      select(
        "product",
        solutions.map((s) => [s.id, s.name]),
        product,
        "全部我方产品",
      ) + select("status", Object.entries(labels), status, "全部状态");
    const head = cols
      .map(
        (s) =>
          '<th scope="col">' +
          button("col:" + s.id, s.name) +
          "<small>" +
          esc(s.need) +
          "</small></th>",
      )
      .join("");
    const body = rows
      .map(
        (r, i) =>
          '<tr><th scope="row">' +
          esc(r.name) +
          "<small>" +
          esc((downstreamNames && r.subject) || r.source) +
          "</small></th>" +
          cols
            .map((s) => {
              const link = r.links.find((x) => x.product === s.id);
              if (!link && (product || status)) return "<td>·</td>";
              const known = link && Object.hasOwn(labels, link.status);
              const text = known ? labels[link.status] : "·";
              return (
                '<td><button type="button" data-action="cell:' +
                i +
                ":" +
                esc(s.id) +
                '" class="mc-' +
                (known ? link.status : "empty") +
                '" aria-label="' +
                esc(
                  r.name + " × " + s.name + " · " + (link ? text : "证据不足"),
                ) +
                '">' +
                text +
                "</button></td>"
              );
            })
            .join("") +
          "</tr>",
      )
      .join("");
    host.innerHTML =
      "<header><div><small>产品匹配</small><h1>" +
      esc(record.customer) +
      "</h1></div>" +
      button("close", "返回上一页", "act") +
      '</header><section class="panel"><header><h2>' +
      (record.channel === 1 ? "下游成品" : "客户成品") +
      ' × 我方产品</h2><div class="wrap">' +
      controls +
      '</div></header><p class="mut">圆点表示暂无适配依据。</p>' +
      (rows.length
        ? '<div class="match-scroll"><table><thead><tr><th>成品 / 应用</th>' +
          head +
          "</tr></thead><tbody>" +
          body +
          "</tbody></table></div>"
        : '<p class="empty">没有符合条件的应用</p>') +
      '<div class="match-pages"><small>' +
      (total
        ? offset +
          1 +
          "–" +
          (offset + rows.length) +
          " / " +
          total +
          " 个成品或应用"
        : "0 项") +
      "</small>" +
      (page ? button("prev", "上一页", "link") : "") +
      (offset + rows.length < total ? button("next", "下一页", "link") : "") +
      (status || product ? button("reset", "全部显示", "link") : "") +
      "</div>" +
      (rows.length
        ? '<section class="match-evidence" aria-live="polite"></section>'
        : "") +
      "</section>";
    if (rows.length) {
      let i = rows.findIndex((r) => r.links.some((l) => l.branch));
      if (i < 0) i = 0;
      choose(
        i,
        (rows[i].links.find((l) => l.branch) || rows[i].links[0]).product,
      );
    }
  }
  function choose(i, id) {
    chosen = [i, id];
    route = -1;
    for (const b of host.querySelectorAll('button[data-action^="cell:"]'))
      b.setAttribute(
        "aria-pressed",
        String(b.dataset.action === "cell:" + i + ":" + id),
      );
    inspect();
  }
  async function load() {
    controller?.abort();
    const req = new AbortController();
    controller = req;
    const context = { ...host.closest?.("#mws")?.dataset };
    const target = ["test", "staff-test"].includes(context.space)
      ? context.space
      : preview
        ? "example"
        : "state";
    const url =
      "/crm/" +
      target +
      "/matches?" +
      new URLSearchParams({
        customer: String(customer),
        status,
        product,
        page: String(page),
      });
    host.setAttribute("aria-busy", "true");
    host.innerHTML =
      "<header>正在读取客户应用…" +
      button("close", "返回上一页", "act") +
      "</header>";
    try {
      const isDemoFile =
        preview && context.view === "static" && target !== "staff-test";
      const res = await fetch(
        isDemoFile
          ? (target === "test"
              ? "/crm/test-data/account-"
              : "/crm/demo/account-") +
              customer +
              ".json"
          : url,
        { signal: req.signal, cache: "no-store" },
      );
      if (
        disposed ||
        req !== controller ||
        host.closest?.("#mws")?.dataset.space !== context.space
      )
        return;
      if (redirectUnauthorized?.(res)) return;
      if (!res.ok) throw Error("request");
      let json = await res.json();
      if (isDemoFile) json = filterDemo(json, status, product, page);
      if (
        disposed ||
        req !== controller ||
        host.closest?.("#mws")?.dataset.space !== context.space
      )
        return;
      record = json;
      render();
    } catch {
      if (!disposed && req === controller)
        host.innerHTML =
          "<header>暂时无法读取客户产品资料。" +
          button("retry", "重试", "link") +
          button("close", "返回上一页", "act") +
          "</header>";
    } finally {
      if (!disposed && req === controller) host.removeAttribute("aria-busy");
    }
  }
  function click(e) {
    const action = e.target.closest("[data-action]")?.dataset.action;
    if (!action) return;
    const [k, v, id] = action.split(":");
    if (k === "close") return close();
    if (k === "cell") {
      choose(+v, id);
      host
        .querySelector(".match-evidence")
        ?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (k === "route") {
      route = route === +v ? -1 : +v;
      inspect();
      host
        .querySelector('[data-action="route:' + v + '"]')
        ?.focus?.({ preventScroll: true });
      return;
    }
    if (k === "next") page++;
    if (k === "prev") page = Math.max(0, page - 1);
    if (k === "reset") {
      product = status = "";
      page = 0;
    }
    if (k === "col") {
      product = product === v ? "" : v;
      page = 0;
    }
    load();
  }
  function change(e) {
    if (e.target.dataset.filter === "status") status = e.target.value;
    else if (e.target.dataset.filter === "product") product = e.target.value;
    else return;
    page = 0;
    load();
  }
  host.addEventListener("click", click);
  host.addEventListener("change", change);
  load();
  return () => {
    disposed = true;
    controller?.abort();
    host.removeEventListener("click", click);
    host.removeEventListener("change", change);
  };
}

// Limited to one synthetic account. Staff data must always be filtered upstream.
export function filterDemo(record, status, product, page) {
  const rows = record.rows
    .map((r) => ({
      ...r,
      links: r.links.filter(
        (l) =>
          (!status || l.status === status) &&
          (!product || l.product === product),
      ),
    }))
    .filter((r) => r.links.length);
  const offset = page * 5;
  return {
    ...record,
    rows: rows.slice(offset, offset + 5),
    total: rows.length,
    offset,
    demo: true,
  };
}
