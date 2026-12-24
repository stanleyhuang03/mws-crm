import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createKingdeeClient,
  KingdeeError,
} from "../server/kingdee/client.mjs";

const config = {
  baseUrl: "https://erp.example.invalid",
  acctId: "demo-account",
  username: "demo-reader",
  password: "mock-only",
};
const spec = {
  formId: "SAMPLE_DOC",
  fields: ["FID", "FEntryID", "FProduct.FNumber"],
  order: "FID ASC,FEntryID ASC",
  filter: "FStatus = 'C'",
  limit: 2,
};
const success = () =>
  Response.json(
    { LoginResultType: 1 },
    {
      headers: [
        ["Set-Cookie", "testToken=abc==; Secure; HttpOnly; Path=/K3Cloud"],
        ["Set-Cookie", "route=west; Path=/"],
      ],
    },
  );
const make = (fetchImpl) => createKingdeeClient({ ...config, fetchImpl });
function checkError(code) {
  return (e) =>
    e instanceof KingdeeError &&
    e.code === code &&
    !/mock-only|private-record|abc==|demo-reader|demo-account/.test(
      e.stack + JSON.stringify(e),
    );
}

test("金蝶只发两种读取请求，复用及轮换会话，稳定跨页映射明细和长编码", async () => {
  const calls = [];
  const client = make(async (url, opts) => {
    calls.push({ url, opts });
    if (calls.length === 1) return success();
    if (calls.length === 2)
      return new Response('[[5,1,"A"],[5,2,null]]', {
        headers: { "Set-Cookie": "testToken=def; Path=/K3Cloud/; Secure" },
      });
    return new Response('[[9007199254740993,1,"B"]]');
  });
  assert.deepEqual(Object.keys(client), [
    "query",
    "sample",
    "verifyAccount",
    "currentOrganization",
    "describe",
    "logout",
  ]);
  const rows = await client.query(spec);
  assert.deepEqual(rows, [
    { FID: 5, FEntryID: 1, "FProduct.FNumber": "A" },
    { FID: 5, FEntryID: 2, "FProduct.FNumber": null },
    { FID: "9007199254740993", FEntryID: 1, "FProduct.FNumber": "B" },
  ]);
  await client.query(spec);
  assert.equal(calls.length, 4);
  for (const [i, { url, opts }] of calls.entries()) {
    const rpc =
      i === 0
        ? "AuthService.ValidateUser"
        : "DynamicFormService.ExecuteBillQuery";
    assert.equal(
      url,
      config.baseUrl +
        "/K3Cloud/Kingdee.BOS.WebApi.ServicesStub." +
        rpc +
        ".common.kdsvc",
    );
    assert.equal(opts.method, "POST");
    assert.equal(opts.redirect, "error");
    const envelope = JSON.parse(opts.body);
    assert.equal(envelope.format, 1);
    assert.equal(envelope.useragent, "ApiClient");
    assert.equal(envelope.v, "1.0");
    assert.match(envelope.rid, /^\d+$/);
    assert.ok(Number.isFinite(Date.parse(envelope.timestamp)));
    const args = JSON.parse(envelope.parameters);
    if (i === 0) {
      assert.equal(opts.headers.Cookie, undefined);
      assert.deepEqual(args, [
        config.acctId,
        config.username,
        config.password,
        2052,
      ]);
      continue;
    }
    assert.equal(
      opts.headers.Cookie,
      i === 1 ? "testToken=abc==; route=west" : "testToken=def; route=west",
    );
    assert.ok(!opts.body.includes(config.password));
    assert.equal(args.length, 1);
    assert.deepEqual(JSON.parse(args[0]), {
      FormId: spec.formId,
      FieldKeys: spec.fields.join(","),
      TopRowCount: 0,
      StartRow: i === 2 ? 2 : 0,
      Limit: 2,
      FilterString: spec.filter,
      OrderString: spec.order,
    });
  }
});

test("无效地址、字段、顺序、条件和页长在任何请求前被拒绝", async () => {
  for (const baseUrl of [
    "http://erp.example.invalid",
    "https://mock-only@erp.example.invalid",
    "https://erp.example.invalid?q=private-record",
  ]) {
    assert.throws(
      () => createKingdeeClient({ ...config, baseUrl }),
      checkError("CONFIG"),
    );
  }
  let requests = 0;
  const client = make(async () => {
    requests++;
    return success();
  });
  for (const change of [
    { formId: "" },
    { fields: ["FID", "fid"] },
    { fields: ["FNo,Name"] },
    { order: "" },
    { order: "FID TOP" },
    { filter: "FNo=1; DELETE" },
    { limit: 2001 },
    { limit: 0 },
    { limit: 1.5 },
    { maxRows: -1 },
  ]) {
    await assert.rejects(
      client.query({ ...spec, ...change }),
      checkError("CONFIG"),
    );
  }
  assert.equal(requests, 0);
});

test("交互登录、错误口令或缺失会话均停止，不重试或强制登录", async () => {
  for (const [status, code] of [
    [-5, "AUTH"],
    [0, "AUTH"],
    [1, "SESSION"],
  ]) {
    let requests = 0;
    const client = make(async () => {
      requests++;
      return Response.json({
        LoginResultType: status,
        Message: "private-record",
      });
    });
    await assert.rejects(client.query(spec), checkError(code));
    assert.equal(requests, 1);
  }
});

test("缺列、错误数组和原始错误响应不传递原文，网络异常与超时不泄露上下文", async () => {
  for (const body of [
    "response_error:private-record",
    '[[{"Result":{"ResponseStatus":{"IsSuccess":false,"Errors":["private-record"]}}}]]',
    "[[1,2]]",
    '{"error":"private-record"}',
    "not-json",
  ]) {
    let i = 0;
    const client = make(async () => (i++ ? new Response(body) : success()));
    await assert.rejects(client.query(spec), checkError("RESPONSE"));
  }
  await assert.rejects(
    make(async () => {
      throw new Error("private-record");
    }).query(spec),
    checkError("NETWORK"),
  );
  await assert.rejects(
    make(async () => new Response("private-record", { status: 403 })).query(
      spec,
    ),
    checkError("HTTP"),
  );
  const client = createKingdeeClient({
    ...config,
    timeoutMs: 15,
    fetchImpl: async (_, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new Error("private-record")),
          { once: true },
        );
      }),
  });
  await assert.rejects(client.query(spec), checkError("TIMEOUT"));
});

test("查询长度恰到上限允许返回，超过上限或重复明细拒绝整批结果", async () => {
  for (const [next, error] of [
    [[], null],
    [[[1, 3, "third"]], "LIMIT"],
    [[[1, 2, "second"]], "ORDER"],
  ]) {
    const pages = [
      success(),
      Response.json([
        [1, 1, "first"],
        [1, 2, "second"],
      ]),
      Response.json(next),
    ];
    const client = make(async () => pages.shift());
    const p = client.query({ ...spec, maxRows: error === "ORDER" ? 3 : 2 });
    if (error) await assert.rejects(p, checkError(error));
    else assert.equal((await p).length, 2);
    assert.equal(pages.length, 0);
  }
});

test("同客户端并发仅读取一次登录，过期后仅下一次显式查询重新登录", async () => {
  let logins = 0,
    reads = 0;
  const client = make(async (url) => {
    if (url.includes("ValidateUser")) {
      logins++;
      return success();
    }
    return ++reads === 3
      ? new Response("", { status: 401 })
      : Response.json([]);
  });
  await Promise.all([client.query(spec), client.query(spec)]);
  assert.equal(logins, 1);
  await assert.rejects(client.query(spec), checkError("HTTP"));
  assert.equal(logins, 1);
  await client.query(spec);
  assert.equal(logins, 2);
});

test("分页接口忽略偏移量时提前停止，不反复读取重复页面", async () => {
  let n = 0;
  const client = make(async () =>
    n++ === 0
      ? success()
      : Response.json([
          [5, 1, "A"],
          [5, 2, "B"],
        ]),
  );
  await assert.rejects(
    client.query({ ...spec, maxRows: 9 }),
    checkError("ORDER"),
  );
  assert.equal(n, 3);
});
