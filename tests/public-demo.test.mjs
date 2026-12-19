import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { loadPublic, matchPage } from "../server/public-demo.mjs";

const revision = "0123456789abcdef";
const pack = () => ({
  revision,
  spaces: {
    demo: { "role-0": '{"space":"demo"}', "account-0": '{"id":0}' },
    test: { "role-0": '{"space":"test"}', "account-0": '{"id":1}' },
  },
});
function sqlite(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return db;
}

test("按需装载一个键，已有内容由数据库决定，版本与空间隔离", async (t) => {
  const db = sqlite(t);
  const bundle = pack();
  db.exec("CREATE TABLE sessions (id TEXT); INSERT INTO sessions VALUES ('untouched')");
  const count = () => db.prepare("SELECT count(*) AS n FROM crm_public_v3").get().n;
  assert.equal(await loadPublic(db, bundle, "demo", "role-0"), '{"space":"demo"}');
  assert.equal(count(), 1);
  bundle.spaces.demo["role-0"] = '{"changed":true}';
  assert.equal(await loadPublic(db, bundle, "demo", "role-0"), '{"space":"demo"}');
  assert.equal(await loadPublic(db, bundle, "test", "role-0"), '{"space":"test"}');
  assert.equal(count(), 2);
  bundle.revision = "aa11223344556677";
  assert.equal(await loadPublic(db, bundle, "demo", "role-0"), '{"changed":true}');
  assert.equal(count(), 3);
  assert.equal(db.prepare("SELECT id FROM sessions").get().id, "untouched");
  await assert.rejects(loadPublic(db, bundle, "staff", "role-0"), {status:400});
  await assert.rejects(loadPublic(db, bundle, "demo", "account-222"), {status:404});
  for (const key of ["role-9", "__proto__", "account-0' OR 1", "account-01"])
    await assert.rejects(loadPublic(db, bundle, "demo", key), {status:400});
  assert.equal(count(), 3);
});

test("D1 绑定大 JSON，竞争请求不覆盖，后续只执行一次 SELECT", async (t) => {
  const db = sqlite(t);
  const seen = [];
  const d1 = {
    prepare(sql) {
      seen.push(sql);
      const op = (args) => ({
        async first() { return db.prepare(sql).get(...args) ?? null; },
        async run() { db.prepare(sql).run(...args); return {success:true}; },
      });
      return {bind: (...args) => op(args), run: () => op([]).run()};
    },
  };
  const value = JSON.stringify({ text: "数据'".repeat(93000) });
  const bundle = pack();
  bundle.spaces.demo["role-0"] = value;
  const rows = await Promise.all(Array.from({length:4}, () => loadPublic(d1, bundle, "demo", "role-0")));
  assert.ok(rows.every(row => row === value));
  assert.equal(db.prepare("SELECT count(*) AS n FROM crm_public_v3").get().n, 1);
  assert.ok(seen.every(sql => Buffer.byteLength(sql) < 100000 && !sql.includes("数据")));
  seen.length = 0;
  await loadPublic(d1, bundle, "demo", "role-0");
  assert.equal(seen.length, 1);
  assert.match(seen[0], /^SELECT/);
});

test("数据库未绑定或不可用时返回 503，不能回退到打包文件", async () => {
  const broken = {prepare() { throw Error("storage unavailable: secret"); }};
  for (const db of [null,broken]) {
    await assert.rejects(loadPublic(db,pack(),"demo","role-0"), e=>e.status===503 && !e.message.includes("secret"));
  }
});

test("矩阵同成品的关系不拆页，先筛选再计数，拒绝未知或重复条件", () => {
  const record = {
    customer:"测试",channel:2,solutions:[{id:"0"},{id:"1"}],
    rows:Array.from({length:8}, (_,i) => ({
      name:String(i),links:[{product:"1",status:i<2?"testing":"lead"},{product:"0",status:"lead"}],
    })),
  };
  const query=(s) => matchPage(record,new URLSearchParams(s));
  const first=query("customer=0");
  assert.equal(first.total,8);
  assert.equal(first.rows.length,5);
  assert.ok(first.rows.every(r=>r.links.length===2));
  const filtered=query("customer=0&status=lead&product=1&page=1");
  assert.equal(filtered.total,6);
  assert.equal(filtered.offset,5);
  assert.equal(filtered.rows.length,1);
  assert.equal(filtered.rows[0].name,"7");
  assert.equal(filtered.rows[0].links.length,1);
  assert.equal(record.rows[7].links.length,2);
  assert.equal(query("customer=0&product=0&status=hold").total,0);
  for(const q of ["","role=2","customer=-1","customer=1&customer=3","customer=0&status=x","customer=0&product=4","customer=0&page=-1","customer=0&page=10001","customer=0&page=1&role=3"])
    assert.throws(()=>query(q), {status:400});
  assert.throws(()=>matchPage(null,new URLSearchParams("customer=0")), {status:404});
});
