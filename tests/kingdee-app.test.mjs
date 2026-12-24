import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createKingdeeClient,
  KingdeeError,
} from "../server/kingdee/client.mjs";

const config = {
  baseUrl: "https://erp.example.invalid/k3cloud",
  acctId: "sample-ledger-id",
  username: "sample-reader",
  appId: "sample-application/a+b=",
  appSecret: "sample-secret",
  expectedDataCenterName: "示例账套",
};
const context = {
  DBid: config.acctId,
  DataCenterName: config.expectedDataCenterName,
};
const spec = { formId: "SAMPLE_DOC", fields: ["FID"] };
const path = config.baseUrl + "/Kingdee.BOS.WebApi.ServicesStub.";
const login = path + "AuthService.LoginByAppSecret.common.kdsvc";
const query = path + "DynamicFormService.ExecuteBillQuery.common.kdsvc";
const logout = path + "AuthService.Logout.common.kdsvc";
const header = "kdservice-sessionid";

function errorCode(code) {
  return (error) =>
    error instanceof KingdeeError &&
    error.code === code &&
    !/sample-|示例账套|private-|erp\.example/.test(
      error.stack + JSON.stringify(error),
    );
}
function mock(respond, read = () => Response.json([[9]])) {
  const calls = [];
  const client = createKingdeeClient({
    ...config,
    fetchImpl: async (url, options) => {
      calls.push({ url, ...options, headers: new Headers(options.headers) });
      if (url === query) return read();
      if (url === logout) return Response.json(true);
      if (url === login) return respond();
      throw new Error("Unexpected RPC");
    },
  });
  return { client, calls, urls: () => calls.map((c) => c.url) };
}
const success = (Context = context, token = "sample-session") =>
  Response.json({ LoginResultType: 1, Context, KDSVCSessionId: token });

function assertSession(call, expected) {
  assert.equal(call.headers.get(header), expected);
  const tokens = call.headers
    .get("cookie")
    .split(/;\s*/)
    .filter((pair) => pair.toLowerCase().startsWith(header + "="))
    .map((pair) => pair.slice(header.length + 1));
  assert.deepEqual(tokens, [expected]);
}

test("应用授权须提供完整密钥和目标账套名，不能与密码混用", () => {
  for (const change of [
    { appId: undefined },
    { appSecret: undefined },
    { appId: " " },
    { appSecret: " " },
    { expectedDataCenterName: undefined },
    { expectedDataCenterName: " " },
    { password: "sample-password" },
    { password: "sample-password", appId: undefined },
  ]) {
    assert.throws(
      () => createKingdeeClient({ ...config, ...change }),
      errorCode("CONFIG"),
    );
  }
});

test("应用登录按原值提交具名参数，并发核验与只读查询共用同一会话", async () => {
  const { client, calls, urls } = mock(() => success());
  const [verified, rows] = await Promise.all([
    client.verifyAccount(),
    client.query(spec),
  ]);
  assert.deepEqual(verified, { verified: true });
  assert.deepEqual(rows, [{ FID: 9 }]);
  await client.logout();
  assert.deepEqual(urls(), [login, query, logout]);
  assert.deepEqual(JSON.parse(calls[0].body), {
    acctID: config.acctId,
    username: config.username,
    appId: config.appId,
    appSecret: config.appSecret,
    lcid: 2052,
  });
  for (const [i, call] of calls.entries()) {
    assert.equal(call.method, "POST");
    assert.equal(call.redirect, "error");
    assert.equal(call.headers.get(header), i ? "sample-session" : null);
    assert.equal(
      call.headers.get("cookie"),
      i ? header + "=sample-session" : null,
    );
    if (i) assert.doesNotMatch(call.body || "", /sample-|示例账套/);
  }
});

test("账套内码与中文名须同时精确匹配，组织名无法代替账套名，拒绝后注销本次会话", async () => {
  for (const candidate of [
    null,
    { DataCenterName: config.expectedDataCenterName },
    { ...context, DBid: "private-other" },
    { ...context, DataCenterName: "示例账套备份" },
    { ...context, DataCenterName: "示例账套 " },
    { DBid: config.acctId, CurrentOrganizationInfo: { Name: "示例账套" } },
    { ...context, DBId: "private-other" },
  ]) {
    const { client, calls, urls } = mock(() => success(candidate));
    await assert.rejects(client.query(spec), errorCode("ACCOUNT"));
    assert.deepEqual(urls(), [login, logout]);
    assert.equal(calls[1].headers.get(header), "sample-session");
  }
});

test("支持账套内码的不同大小写及仅 Cookie 会话，各客户端独立，注销后重新核验", async () => {
  let sequence = 0;
  const first = mock(() =>
    success(
      { DBID: config.acctId, DataCenterName: config.expectedDataCenterName },
      "sample-session-" + ++sequence,
    ),
  );
  const second = mock(() =>
    Response.json(
      {
        LoginResultType: 1,
        Context: {
          DBId: config.acctId,
          DataCenterName: config.expectedDataCenterName,
        },
      },
      { headers: { "Set-Cookie": "sample-id=second; Secure; Path=/" } },
    ),
  );
  await Promise.all([first.client.query(spec), second.client.query(spec)]);
  await first.client.logout();
  await first.client.query(spec);
  await second.client.query(spec);
  assert.deepEqual(first.urls(), [login, query, logout, login, query]);
  assert.deepEqual(second.urls(), [login, query, query]);
  const expected = [
    null,
    "sample-session-1",
    "sample-session-1",
    null,
    "sample-session-2",
  ];
  for (const [i, call] of first.calls.entries()) {
    assert.equal(
      call.headers.get("cookie"),
      expected[i] ? header + "=" + expected[i] : null,
    );
    assert.equal(call.headers.get(header), expected[i]);
  }
  for (const call of second.calls.slice(1)) {
    assert.equal(call.headers.get("cookie"), "sample-id=second");
    assert.equal(call.headers.has(header), false);
  }
});

test("应用拒绝、交互登录及会话缺失均停止，错误不包含上游原文或密钥", async () => {
  for (const [status, code] of [
    [-5, "AUTH"],
    [0, "AUTH"],
    ["1", "AUTH"],
    [1, "SESSION"],
  ]) {
    const { client, urls } = mock(() =>
      Response.json({
        LoginResultType: status,
        Context: context,
        Message: "private-message " + config.appSecret,
      }),
    );
    await assert.rejects(client.verifyAccount(), errorCode(code));
    assert.deepEqual(urls(), [login]);
  }
});

test("仅从 Cookie 获得的会话及跨页轮换值同步到请求头，注销使用最后一次轮换值", async () => {
  let page = 0;
  const { client, calls, urls } = mock(
    () =>
      Response.json(
        { LoginResultType: 1, Context: context },
        { headers: { "Set-Cookie": "KDService-SessionId=sample-one; Path=/" } },
      ),
    () =>
      ++page === 1
        ? Response.json([[9]], {
            headers: { "Set-Cookie": "kdservice-sessionid=sample-two; Path=/" },
          })
        : Response.json([], {
            headers: {
              "Set-Cookie": "KDSERVICE-SESSIONID=sample-three; Path=/",
            },
          }),
  );
  assert.deepEqual(await client.query({ ...spec, limit: 1 }), [{ FID: 9 }]);
  await client.logout();
  assert.deepEqual(urls(), [login, query, query, logout]);
  assertSession(calls[1], "sample-one");
  assertSession(calls[2], "sample-two");
  assertSession(calls[3], "sample-three");
});

test("登录响应中不同大小写的会话 Cookie 相互冲突时禁止查询", async () => {
  const { client, urls } = mock(() =>
    Response.json(
      { LoginResultType: 1, Context: context, KDSVCSessionId: "sample-one" },
      {
        headers: [
          ["Set-Cookie", "kdservice-sessionid=sample-one; Path=/"],
          ["Set-Cookie", "KDService-SessionId=sample-other; Path=/"],
        ],
      },
    ),
  );
  await assert.rejects(client.query(spec), errorCode("SESSION"));
  assert.ok(!urls().includes(query));
});

test("分页时删除会话，残留路由 Cookie 不得使已失效的会话继续使用", async () => {
  const { client, urls } = mock(
    () =>
      Response.json(
        { LoginResultType: 1, Context: context, KDSVCSessionId: "sample-one" },
        { headers: { "Set-Cookie": "route=edge; Path=/" } },
      ),
    () =>
      Response.json([[9]], {
        headers: { "Set-Cookie": "KDService-SessionId=; Max-Age=0; Path=/" },
      }),
  );
  await assert.rejects(
    client.query({ ...spec, limit: 1 }),
    errorCode("SESSION"),
  );
  await client.logout();
  assert.deepEqual(urls(), [login, query]);
});

test("无权查询时仍注销当前应用会话，保留原始 HTTP 状态且不重试", async () => {
  for (const status of [401, 403]) {
    const { client, calls, urls } = mock(
      () => success(),
      () => new Response("private-message", { status }),
    );
    await assert.rejects(
      client.query(spec),
      (err) => errorCode("HTTP")(err) && err.status === status,
    );
    await client.logout();
    assert.deepEqual(urls(), [login, query, logout]);
    assertSession(calls[2], "sample-session");
  }
});

test("单行核验同时限制总行数和页长，首行存在时不会读取第二页", async () => {
  const { client, calls, urls } = mock(() => success());
  assert.deepEqual(await client.sample(spec), [{ FID: 9 }]);
  await client.logout();
  assert.deepEqual(urls(), [login, query, logout]);
  const packet = JSON.parse(
    JSON.parse(JSON.parse(calls[1].body).parameters)[0],
  );
  assert.equal(packet.StartRow, 0);
  assert.equal(packet.Limit, 1);
  assert.equal(packet.TopRowCount, 1);
});

test("注销只接受明确布尔成功，兼容 .NET 文本，拒绝 HTML 或错误状态", async () => {
  for (const response of [
    "True",
    "true",
    "False",
    "false",
    "not true",
    "<html>True</html>",
  ]) {
    const client = createKingdeeClient({
      ...config,
      async fetchImpl(url, opts) {
        if (url === login) return success();
        assert.equal(url, logout);
        assert.deepEqual(JSON.parse(JSON.parse(opts.body).parameters), []);
        return new Response(response);
      },
    });
    await client.verifyAccount();
    if (/^true$/i.test(response)) assert.equal(await client.logout(), true);
    else await assert.rejects(client.logout(), errorCode("LOGOUT"));
    assert.equal(await client.logout(), true);
  }
});

test("组织编码来自当前组织内码，元数据仅读指定表单的字段名称", async () => {
  for (const wrong of [false, true]) {
    const calls = [];
    const client = createKingdeeClient({
      ...config,
      async fetchImpl(url, opts) {
        calls.push(url);
        if (url === login)
          return success({ ...context, CurrentOrganizationInfo: { ID: 37 } });
        const data = JSON.parse(
          JSON.parse(JSON.parse(opts.body).parameters)[0],
        );
        if (url === query) {
          assert.equal(data.FormId, "ORG_Organizations");
          assert.equal(data.FilterString, "FOrgId=37");
          assert.equal(data.FieldKeys, "FOrgId,FNumber");
          assert.equal(data.Limit, 1);
          return Response.json([[wrong ? 38 : 37, "0009"]]);
        }
        assert.match(
          url,
          /DynamicFormService\.QueryBusinessInfo\.common\.kdsvc$/,
        );
        assert.equal(opts.headers[header], "sample-session");
        assert.deepEqual(data, { FormId: "BD_Customer" });
        return Response.json({
          Result: {
            ResponseStatus: { IsSuccess: true },
            NeedReturnData: {
              Id: wrong ? "Other" : data.FormId,
              Entrys: [
                {
                  Key: "FHead",
                  Fields: [
                    {
                      Key: "FName",
                      Name: [{ Key: 2052, Value: "名称" }],
                      DefValue: "private",
                    },
                  ],
                },
              ],
            },
          },
        });
      },
    });
    await assert.rejects(client.describe("OUT_OF_SCOPE"), errorCode("CONFIG"));
    assert.equal(calls.length, 0);
    if (wrong) {
      await assert.rejects(client.currentOrganization(), errorCode("RESPONSE"));
      await assert.rejects(
        client.describe("BD_Customer"),
        errorCode("RESPONSE"),
      );
    } else {
      assert.equal(await client.currentOrganization(), "0009");
      assert.deepEqual(await client.describe("BD_Customer"), [
        { entity: "FHead", key: "FName", label: "名称" },
      ]);
    }
  }
});
