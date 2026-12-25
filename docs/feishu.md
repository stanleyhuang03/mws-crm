# 飞书企业自建网页应用上线手册

**当前状态**　仓库已包含员工服务（`server/`）：飞书登录、按岗位读取多维表格、事件回调、表单回传台账。它还没有在真实租户中验收。公开演示站只有虚构数据，不得加入飞书工作台作为员工入口。

本文以代码为准。部署步骤见[部署手册](deploy.md)，架构见[架构说明](architecture.md)。文中 `crm.example.com` 替换为实际域名。试点与正式环境分别建应用、分别配置凭据和域名。

## 一、发布对象

| 项目 | 界面评审 | 员工试点及正式发布 |
| --- | --- | --- |
| 入口 | 演示站或 `npm run dev`，仅虚构数据 | 企业控制的 HTTPS 地址 `<CRM_BASE_URL>/crm/` |
| 身份 | 可切换演示岗位 | 服务端经飞书 OAuth 确定，无岗位切换器 |
| 数据 | `demo/` | 多维表格（金蝶数据经同步任务写入） |
| 流程 | 仅提示未接入 | `/crm/flow` 跳转到预填表单，提交结果由事件回传 |

## 二、创建应用

1. **应用管理员**在[飞书开发者后台](https://open.feishu.cn/app)创建企业自建应用。在「凭证与基础信息」取得 App ID 和 App Secret，交给运维存入密钥管理（对应 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`）。
2. 在「应用能力 → 添加应用能力」添加「网页应用」。桌面端和移动端主页都设为 `<CRM_BASE_URL>/crm/`，选择在飞书客户端内打开。
3. 在「安全设置 → 重定向 URL」登记 `<CRM_BASE_URL>/crm/auth/callback`。必须与服务端拼出的地址逐字一致（协议、域名、端口、路径）。
4. 确认租户的 `tenant_key`，写入 `FEISHU_TENANT_KEYS`。不在列表中的组织一律拒绝登录。

## 三、登录流程（授权跳转，不使用 JSSDK）

代码不调用 `tt.requestAccess`，也不加载网页 SDK。飞书客户端内和外部浏览器走同一条跳转流程：

1. 未登录访问 `/crm/` → 302 到 `/crm/auth/login`。
2. 服务端生成一次性 `state`（10 分钟有效，绑定一个签名 Cookie）和 PKCE `code_verifier`，302 到 `https://accounts.feishu.cn/open-apis/authen/v1/authorize`，参数：`client_id`、`redirect_uri`、`response_type=code`、`state`、`code_challenge`、`code_challenge_method=S256`。**不带 `scope`**，只做身份认证。
3. 飞书回调 `/crm/auth/callback?code=…&state=…`。服务端核对 state 与 Cookie，state 用后即废。
4. 服务端用表单格式 `POST https://accounts.feishu.cn/oauth/v3/token` 换取用户令牌：`grant_type=authorization_code`、`client_id`、`client_secret`、`code`、`redirect_uri`、`code_verifier`。授权码不重试。旧的 v2 端点 `open-apis/authen/v2/oauth/token` 已标为历史版本，代码不用。
5. 用用户令牌调用 `GET https://open.feishu.cn/open-apis/authen/v1/user_info`，取 `open_id`、`tenant_key`（可选 `union_id`、`user_id`、`name`）。用户令牌用完即丢，不保存。
6. 校验租户 → 在员工目录中按 `open_id` 找员工 → 签发服务端会话，Cookie 为 `HttpOnly`、`SameSite=Lax`，HTTPS 下加 `Secure` 和 `__Host-` 前缀。
7. 拒绝授权、过期、租户不符、未开通，都显示中文说明页，不回退到演示数据。

**open_id 按应用区分。** 同一人在试点应用和正式应用中的 open_id 不同。员工目录表（`staff.openId`）须按环境分别维护。

## 四、权限与数据访问

只申请代码实际用到的权限。登录本身不申请任何用户数据权限。

| 用途 | 代码调用 | 需要的权限或设置 |
| --- | --- | --- |
| 登录 | 授权跳转、`oauth/v3/token`、`authen/v1/user_info` | 网页应用能力、重定向 URL；无需额外 scope（需实测） |
| 应用凭证 | `POST /open-apis/auth/v3/tenant_access_token/internal` | 无 |
| 读取业务表 | `POST /open-apis/bitable/v1/apps/:app/tables/:table/records/search`（每页 500） | 多维表格只读权限（如 `bitable:app:readonly`）；**并把应用添加为该多维表格的协作者（可阅读）** |
| 回读提交记录 | `POST …/records/batch_get`（每次 ≤100，`user_id_type=open_id`，含创建人） | 同上 |
| 订阅记录变更 | 事件 `drive.file.bitable_record_changed_v1` | 应用身份和用户身份都需要 `bitable:app`（已核实，范围偏大，可能影响审核）；还需对每个被监听的多维表格做文件订阅（代码未实现，见第九节） |
| 员工变动 | 事件 `contact.user.updated_v3`、`contact.user.deleted_v3` | 通讯录事件所需的读取权限（需实测最小权限） |
| 审批结果 | 事件 `approval_instance` | 审批事件订阅（需实测是否须按审批定义单独订阅） |
| 任务变化 | 事件 `task.task.updated_v1`、`task.task.update_user_access_v2` | 任务事件所需权限（需实测） |

**应用按授权范围读取，无法自动代表登录员工。** 应用可能比个人看到更多记录。所以行级过滤全部在服务端 `scope.mjs` 执行。不要因为「飞书里已经设了高级权限」而放松服务端过滤。

**添加协作者**：由多维表格所有者在该表的协作者或「文档应用」设置中添加本应用，授予可阅读权限（界面入口名称以租户客户端版本为准）。映射文件和流程注册表中出现的每个 `appToken` 都要添加。未添加时读取失败：若飞书返回表或字段配置类错误码，启动直接失败并列出表名；其他错误下服务照常启动，`/healthz` 为 503。

## 五、事件订阅

事件回调可选。不配置时 `POST /crm/feishu/events` 返回 404，数据只按缓存 TTL 刷新，表单提交只靠对账发现。

1. 开发者后台「事件与回调 → 加密策略」：生成 Encrypt Key，取得 Verification Token。分别写入 `FEISHU_EVENT_ENCRYPT_KEY` 和 `FEISHU_EVENT_VERIFICATION_TOKEN`。两项必须同时配置。
2. 订阅方式选「将事件发送至开发者服务器」，请求地址填 `<CRM_BASE_URL>/crm/feishu/events`。服务须先部署，保存时飞书发送加密的 `url_verification`，服务端校验 Token 后回 `challenge`。
3. 添加下表事件，发布应用版本后生效。

| 事件 | 服务端动作 |
| --- | --- |
| `drive.file.bitable_record_changed_v1` | 缓存失效；若是被监听的表单表，回读记录并更新流程台账 |
| `approval_instance` | 缓存失效；按 `uuid = crm_ref` 更新审批结果 |
| `task.task.updated_v1`、`task.task.update_user_access_v2` | 缓存失效 |
| `contact.user.updated_v3`、`contact.user.deleted_v3` | 缓存失效；立即撤销该 open_id 的全部会话 |

处理规则（`server/feishu/events.mjs`、`server/http.mjs`）：

- 只接受加密事件。验签 `sha256(timestamp + nonce + encryptKey + body)`，再核对 Token。
- 先回 200，再异步处理（飞书要求 3 秒内响应，审批事件按序推送，慢处理会阻塞后续事件）。
- 投递至少一次。按事件 ID 去重 12 小时，覆盖飞书约 7 小时的重试窗口。去重记录在进程内存，重启后清空。
- 不在 `FEISHU_TENANT_KEYS` 内的租户事件直接忽略。
- 一批事件合并为一次重读（默认去抖 5 秒）。与订单两表无关的事件不重读订单。若订单表未订阅记录变更事件，或订单列是引用其他表的公式，变化最迟在 TTL（默认 300 秒）到期时可见。

## 六、表单与回传

1. 在多维表格中建表单，表单里加一个文本字段存放 `crm_ref`（例如「CRM编号」）。
2. 取得表单分享链接（形如 `https://<租户>.feishu.cn/share/base/form/shrcn…`），写入流程注册表（参考 `config/flows.example.json`，由 `CRM_FLOWS_CONFIG` 指向）。注册表的键用界面上的流程名称（如 `拜访记录`），可以是中文，按原样精确匹配；主数据 `flows` 表须有同名记录。
3. 预填参数名由注册表的 `prefill` 决定，代码不写死。示例中的 `prefill_字段名` 尚未实测，须在三端验证。
4. 打开表单不算完成。只有记录到达、`crm_ref` 匹配、提交人是本人时，才记为已提交。
5. 审批应用链接（applink）不能预填字段，且 path 不能带 `?` 和 `#`（已核实）。需要预填的审批应采用「表单 → 代为发起审批」，当前代码未实现发起步骤。

## 七、频率限制

| 限制 | 来源 | 代码中的应对 |
| --- | --- | --- |
| 多维表格查询约 20 次/秒 | 已核实 | 各表并行读取、表内顺序分页；缓存 TTL 默认 300 秒；事件去抖。到期前有已登录员工的请求时提前刷新，有人使用期间完整读取的间隔短于 TTL（默认配置、读取 7 秒时实测短约 12%，每天 280 次升到 319 次）；健康检查不触发提前刷新，无人使用时次数不变 |
| 基础版租户有月度 API 调用总量上限 | 已核实 | 不要把 `CRM_DATA_TTL_SECONDS` 调得过小；对账间隔默认 15 分钟 |
| 429 和 5xx | — | 客户端最多重试 2 次，按 `Retry-After` 或指数退避。只读请求连接中断时同样重试 |

上线前按实际表数和行数估算每日调用量：每次刷新约等于「各表行数 ÷ 500 向上取整」之和。默认配置下每天约刷新「有人使用的小时数 × 12 ＋ 其余小时数」次，事件触发的重读另计。

## 八、试点发布与验收

1. 部署已评审的确定版本。记录提交号、镜像、环境和上一个可回滚版本。线上预览禁止连接生产数据。
2. 在飞书「版本管理与发布」创建版本，核对网页入口、重定向 URL、权限、事件和可用范围，按企业审批策略提交。权限、能力或事件订阅变化时重新提审。网站部署和飞书应用发布分别登记。
3. 用试点账号在飞书工作台打开应用。由信息化人员和业务代表逐项记录。未通过身份、越权或写入检查前不得扩大范围。

- [ ] 桌面端及手机端均能从工作台进入正确环境。已有有效会话时直接显示本人工作重点，重新打开不重复跳转。
- [ ] 拒绝授权、取消登录、断网、过期和退出后重试均有明确提示，无登录循环或样例回退。
- [ ] 非试点、错误租户、离职或已撤权账号均无法读取员工数据。切换身份后不显示上一人的缓存。
- [ ] 以两名不同区域的业务员验证搜索、客户详情、产品矩阵及汇总。直接替换客户编号或岗位参数仍不能越权，接口响应不包含敏感字段。
- [ ] 策略开关全部关闭时，下游终端名称、关键联系人、采购份额、客户策略、机会排序字段不出现在 `/crm/state` 响应中。
- [ ] 经销商查看下游应用和维护任务，终端查看商机及试样进度。仅符合分级条件的客户展示年度计划。
- [ ] 核对至少一条出库数据、一项飞书待办和一个多维表格来源。没有上年数据的客户显示「无基期」。
- [ ] 打开表单后不提交，状态保持「已打开」。本人提交后变为「已提交」；他人用同一链接提交不计入。
- [ ] 业务接口异常时展示错误或明确标识的最近更新时间，禁止用模拟数据补齐。验证长客户名、小屏矩阵滑动、分页、返回和重复点击。
- [ ] 记录实际负载下的首屏时间、接口延迟、错误率和源系统调用量。
- [ ] 在试点环境演练回滚，并由业务负责人确认后再扩大应用可用范围。

## 九、需在租户内实测

以下事实未经租户实测。代码按保守方式处理，上线前逐项验证并把结果记入发布登记。

- [ ] `accounts.feishu.cn/oauth/v3/token` 在本租户可用，返回 `access_token`；不带 `scope` 的授权能取到 `open_id` 和 `tenant_key`。
- [ ] 授权页在飞书桌面端、iOS、Android 的内置浏览器中都能完成，无需再次输入账号。
- [ ] 多维表格表单的预填参数（如 `prefill_字段名`）和隐藏参数在三端都生效。
- [ ] 记录变更事件需要对每个多维表格做文件订阅；订阅方式和所需身份。代码未实现订阅调用。
- [ ] 审批事件是否须按审批定义单独订阅。
- [ ] 通讯录、任务事件所需的最小权限。
- [ ] 长连接模式能否收到记录变更和审批事件（目前只用公网回调）。
- [ ] 应用身份读取时是否看到整表（代码已按「是」处理）。
- [ ] 空单元格、未勾选复选框是否从 `fields` 中省略；日期字段按哪个时区存储（映射文件 `timezone`，默认 `Asia/Shanghai`）。
- [ ] 基础版月度调用上限对本租户的具体数值。

已核实、并已影响设计的事实：令牌 v2 端点为历史版本，改用 v3 + PKCE；订阅记录变更需要两种身份的 `bitable:app`；多维表格查询约 20 次/秒，基础版有月度总量上限；事件至少投递一次、须 3 秒内响应、审批事件按序推送；审批 applink 不能预填，path 不能带 `?` 和 `#`；任务 v2 支持自定义完成跳转。

## 十、发布记录和回滚

每次变更留存下表。审批链接、测试账号和内部截图仅保存在受控系统，仓库中不放敏感内容。

| 发布日期 | 环境 | 提交编号及版本标签 | 部署编号 | 飞书版本 | 变更范围 | 验收人 | 回滚版本 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 待填写 | | | | | | | |

出现数据越权时，先阻断业务接口、撤销有风险的会话并收紧飞书可用范围。出现页面或服务回归时，重新部署上一次已验证的镜像，核对与其配套的环境变量和两个配置文件。若飞书权限、主页、重定向 URL 或事件订阅发生变化，单独恢复相应配置并按租户策略重新发布。回滚后复测登录、人员隔离、订单、矩阵和待办。不得把公开演示站用作员工服务的故障替代入口。

## 飞书官方资料

- [创建企业自建应用并配置网页主页](https://open.feishu.cn/document/embed-web-app-into-feishu-workbench/step-1-create-and-configure-an-app)
- [用户身份与 Open ID](https://open.feishu.cn/document/faq/trouble-shooting/how-to-obtain-openid)
- [申请接口权限](https://open.feishu.cn/document/server-docs/application-scope/introduction)
- [配置数据权限](https://open.feishu.cn/document/api-call-guide/calling-process/configure-app-data-permissions)
- [发布与审核自建应用](https://open.feishu.cn/document/best-practices/intro-to-custom-app-review?lang=zh-CN)
- [在飞书客户端使用网页应用](https://open.feishu.cn/document/client-docs/h5/development-guide/step-4)
