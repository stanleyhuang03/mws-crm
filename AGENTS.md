# AGENTS.md — 交接给编码代理与接手团队

本文件写给接手本仓库的编码代理和开发者。先读完本页，再改代码。代码是唯一事实来源；本页与代码不一致时，以代码为准并修正本页。

仓库公开。只写虚构数据。不要把真实客户、人员、订单、租户标识、应用凭据或公司经营数字写入代码、测试、文档或提交信息。

## 仓库地图

| 路径 | 内容 |
| --- | --- |
| `src/core.js`、`render.js`、`transport.js`、`caseRules.js` | 前端基础：状态、主数据（`useMeta`）、渲染、取数、流程链接 `openFlow` |
| `src/views/*.js` | 各页面视图（今日、客户、经销商、终端、分析、增长、报表、商务、待办） |
| `src/catalog/` | 应用矩阵，独立的动态模块，按客户分页加载 |
| `src/index.html`、`styles.css` | 入口与样式。`data-view` 属性决定静态演示还是员工模式 |
| `demo/masterdata.json` | 演示主数据（岗位、人员、区域、产品、渠道、周期、策略开关），作为快照的 `meta` 下发 |
| `demo/fixtures.json`、`derive.mjs`、`catalog.mjs` | 演示原始样本、推导字段（见 [DERIVED.md](demo/DERIVED.md)）、矩阵构造 |
| `demo/staff-directory.json` | 虚构员工目录（open_id → 员工），供 fixture 演练 |
| `server/main.mjs` | 员工服务入口：配置 → 构建前端 → 飞书客户端 → 数据层 → 流程 → HTTP |
| `server/config.mjs` | 环境变量校验，一次列出全部问题 |
| `server/http.mjs` | 路由、会话校验、安全响应头、CSRF、限流、事件回调、审计日志 |
| `server/auth.mjs`、`sessions.mjs` | 飞书 OAuth（state + PKCE S256）、服务端会话与签名 Cookie |
| `server/feishu/client.mjs`、`events.mjs` | 飞书 OpenAPI 客户端；事件解密、验签、去重、归类 |
| `server/flows.mjs` | 表单/审批回传：一次性 `crm_ref`、台账、对账 |
| `server/types.mjs` | 层间契约（JSDoc）：Identity、Principal、Meta、Features、Shipment、Signal、Snapshot、DataService |
| `server/data/schema.mjs` | 规范化表定义与逐行校验 |
| `server/data/shipments.mjs` | 由出库月汇总推导订单额、同比、新客、基期 |
| `server/data/viewmodel.mjs` | 规范化数据 → 浏览器 view-model；字段白名单；策略开关 |
| `server/data/presence.mjs`、`src/presence.js` | 数据集实际有哪些可选来源（`meta.has`，只有布尔值）；前端据此不显示没有来源的页面、菜单、面板和卡片 |
| `server/data/scope.mjs` | 身份 → 岗位主体；按岗位裁剪；矩阵与客户鉴权 |
| `server/data/signals.mjs` | 确定性信号规则（见 [signals.md](docs/signals.md)） |
| `server/data/orderbook.mjs`、`src/views/orderbook.js` | 由出库月汇总推导每个客户的出库簿（最近一次、节奏、近 6 个月按产品、停购、常月），作为客户详情的默认主体 |
| `server/data/service.mjs` | 数据层门面：加载、缓存、过期宽限、失效 |
| `server/data/sources/` | 数据源：`bitable`（生产）、`fixture`、`synthetic`（演练） |
| `config/*.example.json` | 多维表格映射与流程注册表的占位示例 |
| `scripts/` | `build.mjs` 构建、`quiet-reporter.mjs` 精简测试输出、`test-changed.mjs` 按改动选测试、`serve.mjs` 静态预览、`generate-dataset.mjs` 模拟数据、`bench.mjs` 基准、`signal-replay.mjs` 信号规则的试点规模回放、`bitable-check.mjs` 映射离线核对、`e2e.mjs` 浏览器端到端、`site-sync.mjs` 原站同步。可直接运行的脚本用 `is-main.mjs` 的 `isMain(import.meta.url)` 判断自己是否是入口，不要比较路径字符串，也不要用 `import.meta.main`（需要 Node 24.2） |
| `tests/` | `node:test` 测试；`golden.json` 是界面基线；`signal-scenarios.*` 是信号场景集（预期判断 + 已知缺口清单） |
| `evals/` | 编码代理的评测题，见 [说明](evals/README.md)。`npm test` 不运行，也不进构建和镜像 |
| `docs/` | 见 [README 文档索引](README.md#文档索引) |
| `Dockerfile`、`.env.example` | 员工服务镜像与环境变量示例 |

## 不可破坏的约束

违反任何一条都是缺陷，评审应直接拒绝。

1. **浏览器从不写数据。** 前端只有 GET 读取和 `POST /crm/logout`。新增、变更、寄样、报价都跳转到飞书表单或审批。打开表单不算完成。
2. **员工模式绝不回退到演示数据。** 数据源失败时，在宽限期内返回上次成功的数据并标 `stale`，超过后 503。`fixture`/`synthetic` 必须显式设置 `CRM_ALLOW_FIXTURE=1` 才能启动。
3. **范围和策略开关在服务端执行。** 岗位范围只来自登录身份（`scope.mjs`）。浏览器传来的任何参数都不能扩大范围。被关闭的策略开关对应的字段在服务端删除，不靠前端隐藏。
4. **字段白名单。** 只有 `viewmodel.mjs` 的 `SHAPES` 列出的字段才会离开服务端。新增上游列不会自动下发。
5. **不下发成本、利润、毛利。** `viewmodel.mjs` 在加载时审计字段名，命中 `cost|profit|margin|成本|利润|毛利` 直接抛错。不要绕过。
6. **`src/` 不写虚构事实。** 人员、客户、产品、目标、阈值都来自快照的 `meta` 和数据行。演示数字只放在 `demo/`。
7. **信号只来自系统记录。** 规则只读金蝶出库汇总和飞书审批/样品记录的日期。不读业务员自报的库存、动销、用量，不读预计算指标，不调用任何模型。
8. **缺数据就显示缺。** 没有上年基期显示「无基期」，源表没有的字段显示「暂无」或不显示。不用估算补齐。整个来源都没有时（`meta.has` 为 false），对应的页面、菜单、面板和卡片不显示，不显示一排零或「暂无」。
9. **不为补数据给业务员派任务。** 见[产品原则](docs/product-principles.md)。
10. **不记录敏感明文。** 日志只含请求编号、路由、状态、员工编码、客户编号和错误类别。飞书令牌和响应正文不进日志和错误信息。

## 0.3 接入边界

员工服务的金蝶读取见 docs/kingdee.md。公开演示的两空间查询表和员工试验分开，详见 docs/site.md。src/intelligence.js 的独立建议不改变 signals.mjs 的系统信号，不增加隐性写入。guide.js 与 guide.css 提供角色教学。新增测试数据必须通过同一 schema 和字段裁剪。

## 运行与测试

```sh
npm test            # 全部测试（node --test tests/*.test.mjs）
npm run test:quiet  # 同一套测试，只输出失败详情；编码代理用这个
npm run dev         # 静态演示 http://127.0.0.1:4173/crm/
npm run build       # 只构建 dist/crm/
npm run test:changed  # 开发中用：只跑受改动影响的测试，通过时只输出摘要；可加 -- <文件>，--list 只列出不运行
npm run serve:staff # 员工服务，环境变量见 docs/deploy.md
node scripts/generate-dataset.mjs            # 打印模拟数据行数与哈希
node scripts/bench.mjs --iterations 1        # 性能预算检查，超预算退出码 1
npm run e2e         # 真实浏览器端到端（假飞书 + 员工服务 + 模拟数据）；未全局安装 Playwright 时跳过；缺浏览器时设 BROWSER_PATH 指向本机 Chrome
npm run connect                 # 连真实飞书和金蝶（只读），核对字段并生成映射；报告不含数据内容
npm run bitable-check -- --mapping <映射> --dump <导出目录>   # 映射离线核对，只打印计数
```

员工服务演练的最小命令见 [README](README.md#2-员工服务演练虚构数据)。提交前至少跑 `npm test` 和 `npm run build`。CI（`.github/workflows/ci.yml`）跑同样两步。

## golden 界面基线

`tests/golden.test.mjs` 在 `node:vm` 中用假 DOM 运行构建后的前端，遍历四个岗位的所有可达页面、筛选和前 40 个客户详情，把每屏 HTML 的哈希与 `tests/golden.json` 比较。它也断言任何一屏不含 `undefined` 或 `NaN`。

- 失败表示某些演示界面的输出变了。先确认是否是有意的改动。
- **可以重新生成的情况**：有意修改了界面文案、布局、演示数据（`demo/`）或推导规则，并且人工核对过受影响的屏幕。
- **不可以重新生成的情况**：做重构、性能优化、搬移代码时基线失败。这说明行为变了，要修代码，不是改基线。
- 重新生成：`UPDATE_GOLDEN=1 node --test tests/golden.test.mjs`，然后在 PR 中说明哪些屏幕变了、为什么。

## 常见改动怎么做

### 新增一个 view-model 字段

1. `server/data/schema.mjs`：在对应表的 `fields` 中声明类型、是否必填。可选数字用 `maybe(...)`，缺失即「源系统无此数据」。
2. `config/bitable-mapping.example.json`：给出列名示例。真实映射在部署方的配置文件里改，不改代码。
3. `server/data/viewmodel.mjs`：在 `buildViewModel` 中组装，并把字段名加入对应 `shape([...])`。不加入白名单就不会下发。
4. 如果是业务员不愿披露的信息，加入策略开关（下一节）。
5. `server/data/sources/fixture.mjs` 和 `synthetic.mjs` 提供虚构值，保证演练能覆盖。
6. 前端渲染时处理字段缺失。补测试，更新 [数据契约](docs/data-contract.md)。

### 新增一个策略开关

1. `server/data/schema.mjs` 的 `FEATURES` 加名字；`server/types.mjs` 的 `Features` 加说明。
2. `server/data/viewmodel.mjs` 的 `GATED` 列出它删除的 `[shape, 字段]`。
3. 映射示例 `settings.features` 加列；`demo/masterdata.json` 的 `features` 加 `true`（演示全开）。
4. 员工模式下主数据缺这个开关即视为关闭。前端必须在字段不存在时正常渲染。
5. 在 [产品原则](docs/product-principles.md) 的开关表中写明它隐藏什么、开启前需要什么政策。

### 新增一条信号规则

按 [signals.md「如何新增一条规则」](docs/signals.md#如何新增一条规则) 操作。要点：规则是 `signals.mjs` 中的纯函数，加入 `KIND_ORDER` 和 `computeSignals()` 的合并列表；阈值加到 `DEFAULT_SIGNAL_POLICY` 和 `schema.mjs` 的 `SIGNAL_POLICY`；`types.mjs` 的 `Signal.kind` 加取值；只读系统记录；`reason` 写清触发数字，`source` 写清来源和截至日期；在 `tests/server-signals.test.mjs` 加正反例。改动任何信号规则或阈值，都要在场景集（`tests/signal-scenarios.*`）和回放（`node scripts/signal-replay.mjs`）上量出前后：每人每天卡片数、健康客户占比、真停单报出数；场景集里仍判错的窗口留在 `KNOWN_GAPS`，不删除。

### 新增一个流程或表单

1. 在飞书建好表单（或审批），表单里留一个存放 `crm_ref` 的字段。
2. 流程注册表 JSON（参考 `config/flows.example.json`，由 `CRM_FLOWS_CONFIG` 指向）加一项：`kind`、`urlTemplate`、`prefill`（只能用 `PREFILL_SOURCES` 中的来源）、`watch`（表单必填：落表的 `appToken`、`tableId`、`refField`）。
3. 网址域名须在 `CRM_FLOW_HOSTS` 内。
4. 注册表是流程的唯一来源：员工服务把已登记流程的名称和类型作为 `meta.flows` 下发，无需再在主数据 `flows` 表登记（该表只用于静态演示，员工服务不读它来决定入口）。前端用 `openFlow(名称, {customer, task})` 生成链接；只在流程已登记时才出现的入口用 `flowLinks([...], {customer})`。网址或预填用到客户信息（`customerCode`、`customerName`、`channel`）的流程必须带客户打开；其余流程（如新客户登记）可以不带。不带客户时只有持有客户的岗位（一线业务、大区经理、项目负责人）能打开，研发得到 404。
5. 补 `tests/server-flow.test.mjs` 用例。名称就是界面显示和 `openFlow()` 调用的名称（可以是中文），按原样精确匹配，不做大小写或 Unicode 归一化。
6. 多个表单可以落同一张表、同一个 `refField`：`crm_ref` 决定记录属于哪个流程。

### 新增一个数据源

1. 在 `server/data/sources/` 写一个工厂，返回 `{ name, load() }`。`load()` 返回 `{ tables, tenantKeys?, flowHosts?, errors?, excluded?, pending? }`（`pending` 是数据源单独搁置、不算坏数据的行数，如未开户的新客），`tables` 的表名与字段符合 `schema.mjs`。由事件触发的重读会传入 `load({ changes })`，数据源可以忽略；若据此沿用了上次完整读取的部分数据，须返回 `reused: true`，服务才会按最旧部分计算有效期。
2. 在 `server/data/service.mjs` 的 `createDataService` 和 `server/config.mjs` 的 `CRM_DATA_SOURCE` 允许列表中注册。
3. 映射或配置错误要抛带 `config: true` 的错误（启动即失败）；网络错误正常抛出（服务继续运行，请求得到 503）。
4. 非生产数据源必须要求 `CRM_ALLOW_FIXTURE=1`。
5. 用 `assemble()`（`service.mjs` 导出）写离线测试，参考 `tests/server-data-bitable.test.mjs`。

### 修正示例配置

- **示例配置会被照抄上线**：各环境的映射和流程配置都抄自 `config/*.example.json`，改示例不会改变已上线的环境。修正示例里的错误时，代码也要能正确处理旧写法：只忽略那一项，其余数据照常加载，并为旧配置补一条测试。

## 命名约定

- 文件：服务端 `.mjs`（ESM），前端 `.js`（拼接为经典脚本，见[架构说明](docs/architecture.md#前端构建)）。
- 标识符用英文 camelCase；面向用户的文案、错误信息、文档用中文。
- 规范化表用稳定编码作键（金蝶客户编码、员工工号等）。浏览器只见到稠密序号（`r.p`、`r.area`、`r.product`），序号按编码排序生成。
- 金额单位：订单与出库为千元，年度额用 `…Wan`（万元）后缀。日期为 `YYYY-MM-DD`，月份为 `YYYY-MM`。
- 流程名称须匹配 `^[\p{L}\p{N}][\p{L}\p{N}_-]{0,31}$`（文字或数字开头，可含 `-`、`_`，最长 32 个字符，无空白和斜杠）。
- 提交信息用 `feat:`/`fix:`/`docs:` 前缀，见[贡献指南](CONTRIBUTING.md)。

## 飞书平台上未经实测的事实

以下行为来自文档推断，代码按保守方式处理，上线前须在租户内实测。完整清单见 [飞书上线手册](docs/feishu.md#九需在租户内实测)。

- 多维表格表单的预填参数名（如 `prefill_字段名`）和隐藏参数，在 iOS、Android、PC 三端是否生效。参数名完全由流程注册表配置，代码不写死。
- 用户令牌端点 `accounts.feishu.cn/oauth/v3/token` 在本租户的可用性和返回字段。
- 记录变更事件和审批事件的订阅前置步骤（按文件订阅、按审批定义订阅），以及长连接模式能否收到这些事件。
- 应用身份读取多维表格时是否能看到整表（代码假设能，所以行级过滤全部在服务端完成）。
- 空单元格、未勾选复选框是否从返回中省略；日期字段的时区。

## 已知限制与待办

- **审批不由服务端发起**：`flows.mjs` 只监听 `approval_instance` 事件，按 `uuid = crm_ref` 记录结果。代码里没有创建审批实例的调用，`approval` 类流程目前只能打开链接。
- **单实例**：会话、登录事务、事件去重、流程台账都在进程内存。重启后全员重新登录，未确认的 `crm_ref` 丢失。多实例部署前须换成共享存储（接口已收窄，见 `sessions.mjs`、`createLedger`）。
- **记录变更事件依赖订阅**：未订阅时只能靠每 `CRM_FLOW_RECONCILE_MINUTES` 分钟的对账发现提交。
- **金蝶同步任务不在本仓库**：生产数据经同步任务写入多维表格，规模扩大后应改为中间库。
- **试点暂缺来源的字段**：见 [数据契约「试点数据源暂时无法提供的字段」](docs/data-contract.md#试点数据源暂时无法提供的字段)。
- **同比折算口径只在说明中标注**：出库推导路径下 `meta.dataQuality.baseline = "prorated"`，报表页「指标口径」会写明上年同月按已过天数折算；各卡片和表格中的同比数字本身不另加标记。
- **信号盲区**：见 [signals.md「已知盲区」](docs/signals.md#已知盲区)。
