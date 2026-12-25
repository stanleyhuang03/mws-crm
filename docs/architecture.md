# 架构说明

本文说明员工服务和前端如何协作。字段级定义见[数据契约](data-contract.md)，信号规则见 [signals.md](signals.md)，接手须知见 [AGENTS.md](../AGENTS.md)。

## 分层与数据流

### 读路径

```text
源系统           金蝶（客户、物料、出库）──可选 WebAPI──┐
                 飞书多维表格（任务、拜访、试样、设置）─┤
                                                       ▼
数据源           kingdee/source.mjs  可选按使用组织和业务编码读取金蝶主数据及出库
                 sources/bitable.mjs   按映射文件读表，把单元格转成规范值；订单 + 明细汇总为 shipments
                 sources/fixture.mjs   演示样本（演练）
                 sources/synthetic.mjs 三年模拟数据（演练、性能）
                                                       ▼
规范化表         schema.mjs  validateDataset：逐行校验，坏行排除并计数，不中断
                                                       ▼
出库推导         shipments.mjs  有 shipments 表时，推导本期/上年订单额（上年同月按已过天数折算，
                               dataQuality.baseline="prorated"）、新客、是否有基期
                                                       ▼
view-model       viewmodel.mjs  稠密序号 + 字段白名单 + 策略开关删除字段
系统信号         signals.mjs    只读出库与案例日期的确定性规则
                                                       ▼
缓存             service.mjs    TTL、单飞刷新、失败宽限、事件失效
                                                       ▼
岗位裁剪         scope.mjs      按登录主体过滤行、目标、信号
                                                       ▼
接口             GET /crm/state（快照）、GET /crm/state/matches（矩阵分页）
                                                       ▼
前端             src/  只读渲染；meta 缺失即拒绝加载
```

### 写路径

浏览器不写数据。写入的唯一路径：

1. 前端链接到 `GET /crm/flow?name=…&customer=…[&task=…]`。`name` 是界面显示的流程名称（可为中文，URL 编码），与注册表键精确匹配。
2. 服务端校验会话，重新鉴权客户，签发一次性 `crm_ref` 记入台账（状态 `opened`），把服务端取得的值填入表单网址后 302 跳转。
3. 业务员在飞书表单中提交。预填值可被修改，服务端只信任 `crm_ref`。
4. 飞书推送 `drive.file.bitable_record_changed_v1` 到 `POST /crm/feishu/events`。服务端先回 200，再异步按记录 ID 回读记录，核对 `crm_ref` 和提交人 open_id（多个流程共用一张表时由 `crm_ref` 决定所属流程），台账改为 `submitted`；非本人提交记为 `rejected_submitter`。
5. 审批类流程通过 `approval_instance` 事件按 `uuid = crm_ref` 更新为 `approved`/`rejected`/`canceled`/`reverted`。状态只升不降，乱序到达不会回退。
6. 台账变化或任何相关事件都调用 `data.invalidate()`，去抖后重新读取数据源。订单与订单明细占绝大部分分页，事件未涉及这两张表时沿用上次完整读取的出库汇总，其余表照常重读。TTL 到期一律完整读取。
7. 漏收事件时，对账任务每 `CRM_FLOW_RECONCILE_MINUTES` 分钟重读被监听的表，补上仍为 `opened` 的提交。超过 24 小时未提交记为 `expired`。
   期限按飞书记录的创建时间算：24 小时内提交、之后才收到事件或才对账到的，仍记为已提交。对账会多看过期不满 1 小时的编号，所以对账间隔超过 1 小时时这类提交只能靠事件补上。

`GET /crm/flows` 返回本人最近 7 天的流程记录。

## 模块职责

| 模块 | 职责 | 不做什么 |
| --- | --- | --- |
| `server/main.mjs` | 组装依赖，启动 HTTP，定时清理与对账，优雅退出 | 不含业务逻辑 |
| `server/config.mjs` | 读取并校验环境变量，冻结配置 | 不回显密钥 |
| `server/http.mjs` | 路由表、会话检查、安全头、同源与 JSON 检查、限流、事件入口、审计日志 | 不直接读数据源 |
| `server/auth.mjs` | 登录跳转、回调、租户校验、签发会话 | 不申请任何数据权限 |
| `server/sessions.mjs` | 会话存储（进程内 Map）、HMAC 签名 Cookie | 不把身份写进 Cookie |
| `server/feishu/client.mjs` | 租户令牌缓存、重试、多维表格分页、授权码换取、用户信息 | 不记录令牌和响应正文 |
| `server/feishu/events.mjs` | 解密、验签、校验令牌、事件去重、事件归类 | 不处理业务 |
| `server/flows.mjs` | 流程注册表、网址展开、台账、事件匹配、对账 | 不发起审批 |
| `server/data/service.mjs` | 数据层门面（`DataService`，见 `server/types.mjs`） | 失败时不替换为演示数据 |
| `server/data/schema.mjs` | 表定义、类型与约束、逐行校验 | 原因中不回显单元格值 |
| `server/data/shipments.mjs` | 出库推导 | 不做日级同期比较 |
| `server/data/viewmodel.mjs` | 构建 view-model、白名单投影、策略开关、成本利润字段审计 | 不做岗位过滤 |
| `server/data/scope.mjs` | 身份 → 主体；快照裁剪；客户、任务、矩阵鉴权 | 不信任浏览器参数 |
| `server/data/signals.mjs` | 四条确定性规则：`cliff`、`replenish`、`sampleStall`、`rdReply` | 不读自报数据，不调用模型 |

## 请求生命周期

1. 设置安全响应头和 `X-Request-Id`。
2. 校验网址长度和格式，查路由表；未知路径 404，方法不符 405。
3. 除 `/healthz` 和事件回调外，按会话（无会话按 IP）令牌桶限流：容量 120，每秒补 2。超限 429。
4. 读取签名会话 Cookie，查服务端会话。每个请求都用当前数据重新解析主体；员工已停用或移出目录即撤销会话。
5. 处理请求。数据层每次调用都按当前数据重新推导主体，再裁剪或鉴权。
6. 错误映射：数据层 400/403/404/409/503 原样返回安全文案；飞书错误 502；其他 500。超出范围的客户返回 404，与不存在无法区分。
7. 请求结束写一行 JSON 审计日志：时间、编号、方法、路由、状态、耗时，以及员工编码、客户编号、备注（如有）。

## 安全模型

| 威胁 | 措施 |
| --- | --- |
| 伪造身份 | 只认服务端 OAuth 回调得到的身份。state 单次有效且绑定浏览器 Cookie，PKCE S256，授权码不重试 |
| 非本企业账号 | `FEISHU_TENANT_KEYS` 白名单；空白名单拒绝所有人 |
| 越权查看 | 范围只来自主体（`scope.mjs`）。一线业务看本人客户，大区经理看本区，项目负责人看全部，研发总监只看试样与研发信号 |
| 敏感字段外泄 | 字段白名单投影；策略开关在服务端删字段；成本利润字段名审计；月目标只对可见人员下发 |
| 会话窃取 | `__Host-` 前缀（HTTPS 时）、`HttpOnly`、`Secure`、`SameSite=Lax`；会话 ID 只是随机键，内容在服务端；退出、到期、员工删除事件都会撤销 |
| CSRF | 唯一的写请求 `POST /crm/logout` 要求同源（`Origin`/`Sec-Fetch-Site`）且为 JSON |
| 页面嵌入与脚本注入 | CSP（`default-src 'self'`、`frame-ancestors 'none'`）、`X-Frame-Options: DENY`、nosniff |
| 伪造事件 | 必须加密；验签 `sha256(timestamp + nonce + encryptKey + body)`；校验 Verification Token；按事件 ID 去重；非白名单租户忽略 |
| 表单预填被篡改 | 只信任 `crm_ref` + 提交人；预填值由服务端生成并逐个 URL 编码；网址域名受 `CRM_FLOW_HOSTS` 限制 |
| 日志泄露 | 不记录令牌、响应正文、单元格值；校验错误只写表、键、字段、原因 |
| 缓存泄露 | 所有响应 `Cache-Control: no-store` |

## 失败行为

| 情况 | 行为 |
| --- | --- |
| 环境变量或映射文件错误 | 启动失败，只打印问题说明，退出码 1。`config.mjs` 校验的变量和多维表格映射一次列出全部问题；数据层的缓存参数、排除比例和金蝶映射每次报告一条 |
| 启动时数据源不可达 | 服务照常启动；`/healthz` 返回 503；业务请求 503，直到恢复 |
| 刷新失败，旧数据未超过 TTL + 宽限期 | 返回旧数据，`meta.stale = true`，前端提示「数据源暂不可用，显示的是某时刻的数据」 |
| 超过宽限期 | 503「业务数据暂时不可用」 |
| 失败后 | `CRM_DATA_RETRY_SECONDS` 内不再请求数据源 |
| 15 分钟无人使用 | `/healthz` 每小时才读一次数据源，见[部署手册第七节](deploy.md#7-健康检查)。人的请求不受影响，数据过期就重新读取 |
| 核心表（客户、期间指标）被排除的行超过 `CRM_DATA_MAX_REJECT_RATIO`（默认 0.2） | 本次刷新视为失败，防止半失败的同步让所有人的客户变少 |
| 客户表待处理的行（未分配负责人、尚未开户）超过 `CRM_DATA_MAX_PENDING_RATIO`（默认 0.5） | 同上。待处理行不是坏数据，单独计数：一名业务员离职不应中断服务，员工表或编码列大面积读空仍须拒绝 |
| 设置表无有效记录 | 刷新失败 |
| 信号计算异常 | 记录日志，信号为空，工作台照常 |
| 飞书 429/5xx | 最多重试 2 次，指数退避 |
| 读取飞书时连接中断 | 只重读中断的那一页，最多 2 次。写请求、授权码换取和超时不重试 |
| 任何情况 | **不用演示数据替代** |

## 前端构建

前端不是 ES 模块包，而是拼接成一个闭包：

- `scripts/build.mjs` 按 `parts` 数组的顺序读取 `src/*.js`，包进 `(function app(){ … })();`，生成 `dist/crm/app.js`。所有文件共享一个作用域，顶层名称不能重复。
- 当前顺序：`core`、`presence`、`caseRules`、`views/analytics`、`views/dealers`、`views/terminals`、`views/growth`、`views/commercial`、`views/inbox`、`views/accounts`、`views/today`、`views/reports`、`guide`、`render`、`transport`；`intelligence.js` 内联在 `core` 之后。后面的文件可以使用前面定义的名称；`transport` 最后，负责启动。
- `caseRules.js` 和 `intelligence.js` 带 `export`，构建时去掉 `export` 内联，测试可直接导入它们。
- `views/orderbook`（客户出库簿）排在 `views/accounts` 之前。
- 新增视图文件要加入 `parts`。构建会用 `vm.Script` 做语法检查。
- `src/catalog/matches.js` 是独立模块，不进闭包。
- 静态演示：构建同时生成 `demo/role-N.json` 和 `demo/account-ID.json`，以及测试空间用的 `test-data/` 同名文件，演示信号由真实规则（`signals.mjs`）在构建时计算。
- 员工模式：`server/main.mjs` 启动时调用同一个 `build()`，`http.mjs` 丢弃 `demo/*` 文件，并把 `index.html` 的 `data-view` 改成 `staff`。

## 运行模式

| 模式 | 入口 | 数据 |
| --- | --- | --- |
| static | `npm run dev` 或静态托管 `dist/` | `demo/role-N.json`、`demo/account-ID.json`，可切换岗位 |
| example | 原站的 `/crm/example`，由 `server/public-worker.mjs` 提供，路由文件经 `site-sync` 生成到原站仓库 | 见[站点交接](site.md) |
| staff | `npm run serve:staff` | `GET /crm/state`、`GET /crm/state/matches`，按登录身份 |
