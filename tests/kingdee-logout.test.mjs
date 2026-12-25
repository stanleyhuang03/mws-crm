// 注销响应里的 Cookie 不参与会话：会话即将被清空，响应头再怪也不应让注销报错。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKingdeeClient } from "../server/kingdee/client.mjs";

const config = { baseUrl: "https://erp.example.invalid/k3cloud", acctId: "sample-ledger-id", username: "sample-reader", appId: "sample-application", appSecret: "sample-secret", expectedDataCenterName: "示例账套" };
const stub = config.baseUrl + "/Kingdee.BOS.WebApi.ServicesStub.";
const SID = "kdservice-sessionid";

test("注销响应带两个不同的会话 Cookie 或格式不对的会话：照常注销成功，下次重新登录", async () => {
  for (const cookies of [
    [SID + "=first-session; Path=/", SID + "=second-session; Path=/"],
    [SID + "=bad session<>; Path=/"],
    [SID + "=; Max-Age=0; Path=/", SID + "=other-session; Path=/"],
  ]) {
    const urls = [];
    const client = createKingdeeClient({
      ...config,
      async fetchImpl(url) {
        urls.push(url.slice(stub.length).split(".")[1]);
        if (url.includes("AuthService.Login"))
          return Response.json({ LoginResultType: 1, Context: { DBid: config.acctId, DataCenterName: config.expectedDataCenterName }, KDSVCSessionId: "sample-session" });
        if (url.includes("AuthService.Logout")) return Response.json(true, { headers: cookies.map((c) => ["Set-Cookie", c]) });
        return Response.json([[9]]);
      },
    });
    await client.query({ formId: "SAMPLE_DOC", fields: ["FID"] });
    assert.equal(await client.logout(), true);
    await client.query({ formId: "SAMPLE_DOC", fields: ["FID"] });
    assert.deepEqual(urls, ["LoginByAppSecret", "ExecuteBillQuery", "Logout", "LoginByAppSecret", "ExecuteBillQuery"]);
  }
});
