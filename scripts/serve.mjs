import { createServer } from "node:http";
import { extname } from "node:path";
import { build } from "./build.mjs";
const assets = await build();
const types = {
  ".js": "text/javascript",
  ".html": "text/html",
  ".json": "application/json",
  ".css": "text/css",
};
const port = Number(process.env.PORT || 4173);
createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!["GET", "HEAD"].includes(req.method)) {
    res.writeHead(405, { Allow: "GET, HEAD" });
    return res.end();
  }
  const path = req.url.split("?")[0];
  if (path === "/" || path === "/crm") {
    res.writeHead(302, { Location: "/crm/" });
    return res.end();
  }
  const key = path === "/crm/" ? "index.html" : path.slice(5);
  if (!path.startsWith("/crm/") || !assets.has(key)) {
    res.writeHead(404);
    return res.end();
  }
  res.setHeader("Content-Type", types[extname(key)] + "; charset=utf-8");
  res.end(assets.get(key));
}).listen(port, "127.0.0.1", () =>
  console.log("http://127.0.0.1:" + port + "/crm/"),
);
