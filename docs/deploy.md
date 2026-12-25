# 部署手册（试点首次部署）

本文写给运维和接手开发者。按顺序执行。飞书后台配置见[飞书上线手册](feishu.md)，架构见[架构说明](architecture.md)。

原则：先用虚构数据演练，再接真实表格。接真实表格和表单只改两个配置文件和环境变量，不改代码。

## 1. 准备

| 项目 | 要求 |
| --- | --- |
| 运行环境 | Node.js 24，或 Docker（镜像基于 `node:24-alpine`） |
| 网络 | 出站可达 `open.feishu.cn`、`accounts.feishu.cn`；入站只经反向代理 |
| 域名 | 一个 HTTPS 源地址，例如 `https://crm.example.com`，桌面和手机网络都可达 |
| 飞书 | 已创建企业自建应用，见[飞书上线手册第二节](feishu.md#二创建应用) |
| 密钥管理 | 部署平台的密钥服务，存 App Secret、会话密钥、事件密钥 |
| 实例数 | **只能单实例**。会话、事件去重和流程台账都在进程内存 |

## 2. 环境变量

由 `server/config.mjs`、`server/data/service.mjs` 和 `server/data/sources/*.mjs` 读取。配置错误时启动失败，并一次列出全部问题。`.env.example` 列出了全部变量的占位值；含义和默认值以本表为准。

### 必填

| 变量 | 说明 |
| --- | --- |
| `CRM_BASE_URL` | 源地址（协议+域名+端口，不带路径）。必须 https，只有 `localhost`/`127.0.0.1`/`[::1]` 允许 http。回调地址由它拼出：`<CRM_BASE_URL>/crm/auth/callback` |
| `FEISHU_APP_ID` | 应用 App ID |
| `FEISHU_APP_SECRET` | 应用 App Secret（密钥） |
| `FEISHU_TENANT_KEYS` | 允许登录的 `tenant_key`，逗号分隔 |
| `SESSION_SECRET` | Cookie 签名密钥，至少 32 字节。生成：`openssl rand -base64 48` |
| `CRM_BITABLE_MAPPING` | 多维表格映射文件路径。数据源为 `bitable`（默认）时必填 |

### 可选

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址。容器内为 `0.0.0.0`（Dockerfile 已设） |
| `PORT` | `8787` | 监听端口 |
| `SESSION_TTL_MINUTES` | `480` | 会话绝对有效期，5–10080 |
| `FEISHU_EVENT_VERIFICATION_TOKEN` | 空 | 事件 Token。与下一项必须同时配置；都空则关闭事件回调 |
| `FEISHU_EVENT_ENCRYPT_KEY` | 空 | 事件 Encrypt Key（密钥） |
| `FEISHU_API_BASE` | `https://open.feishu.cn` | 一般不改 |
| `FEISHU_ACCOUNTS_BASE` | `https://accounts.feishu.cn` | 一般不改 |
| `CRM_TRUST_PROXY` | `0` | 设为 `1` 时按 `X-Forwarded-For` 最后一跳识别客户端 IP（限流用）。只在可信反向代理后开启 |
| `CRM_DATA_SOURCE` | `bitable` | `bitable`、`fixture`、`synthetic` |
| `CRM_FULL_SCOPE_STAFF_CODES` | 空 | 允许以项目负责人（全公司范围）登录的工号，逗号分隔。数据源为多维表格时必填，否则项目负责人一律被拒绝；未经批准的人不要加入 |
| `CRM_ALLOW_FIXTURE` | `0` | `fixture`/`synthetic` 必须设为 `1`。**生产禁止** |
| `CRM_AS_OF` | 空 | 仅 `bitable`：固定数据日期 `YYYY-MM-DD`，用于复现。空则取设置表、映射 `settings.asOf` 或当天 |
| `CRM_DATA_TTL_SECONDS` | `300` | 数据缓存有效期 |
| `CRM_DATA_GRACE_SECONDS` | `900` | 刷新失败后，TTL 之外继续返回旧数据（标 stale）的时长 |
| `CRM_DATA_RETRY_SECONDS` | `15` | 刷新失败后多久再试 |
| `CRM_DATA_DEBOUNCE_SECONDS` | `5` | 事件触发重读的去抖间隔 |
| `CRM_DATA_MAX_REJECT_RATIO` | `0.2` | 核心表（客户、期间指标）中被校验排除的行占比超过此值即视为刷新失败。商机、试样、拜访表的坏行只丢该行，不触发 |
| `CRM_DATA_MAX_PENDING_RATIO` | `0.5` | 客户表中待处理的行（负责人缺失按未分配保留的客户、尚无金蝶客户编码的新客）占比超过此值即视为刷新失败。人员离职请在销售人员表标「离职」并改派客户，不要直接删除员工行 |
| `CRM_FLOWS_CONFIG` | 空 | 流程注册表路径。空则所有流程显示「流程尚未接入」 |
| `CRM_FLOW_HOSTS` | `feishu.cn` | 流程网址允许的域名（含子域），逗号分隔 |
| `CRM_FLOW_RECONCILE_MINUTES` | `15` | 对账间隔，0 关闭，最大 1440 |
| `CRM_STAFF_DIRECTORY` | `demo/staff-directory.json` | 仅 `fixture`：员工目录文件。真实账号的目录放仓库外 |
| `CRM_FULL_SCOPE_STAFF_CODES` | 空 | 仅正式数据源：允许以项目负责人（全局销售视角）登录的工号，逗号分隔。不在名单内的项目负责人不能登录，见[权限说明](access.md) |
| `CRM_TEST_STAFF_CODES` | 空 | 可进入员工测试空间的员工编码，逗号分隔，不允许通配符。空则全员关闭，见[站点交接](site.md) |
| `CRM_KINGDEE_MAPPING`、`KINGDEE_*` | 空 | 金蝶只读映射文件路径和连接参数，仅配合 `bitable`。空则不连金蝶，见[金蝶接入](kingdee.md) |
| `CRM_SYNTHETIC_SEED`、`_CUSTOMERS`、`_MONTHS`、`_AS_OF`、`_SCALE` | 7、1400、36、2026-12-15、1 | 仅 `synthetic`：模拟数据参数，见[性能基准](performance.md) |

## 3. 先用虚构数据演练

在目标机器上确认服务能启动、健康检查和登录跳转正常。

```sh
CRM_BASE_URL=http://localhost:8787 \
FEISHU_APP_ID=cli_demo FEISHU_APP_SECRET=demo \
FEISHU_TENANT_KEYS=synthetic-tenant \
SESSION_SECRET=0123456789abcdef0123456789abcdef \
CRM_DATA_SOURCE=synthetic CRM_ALLOW_FIXTURE=1 \
npm run serve:staff
```

另开终端：

```sh
curl -s http://127.0.0.1:8787/healthz
# {"ok":true,"source":"synthetic","asOf":"2026-12-15","loadedAt":"…"}
curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" http://127.0.0.1:8787/crm/auth/login
# 302 https://accounts.feishu.cn/open-apis/authen/v1/authorize?client_id=cli_demo&…&code_challenge_method=S256
```

要在演练中真正登录：换成试点应用的真实凭据和租户，`CRM_BASE_URL` 换成已登记回调的地址，`CRM_DATA_SOURCE=fixture`，并用 `CRM_STAFF_DIRECTORY` 指向仓库外的目录文件，把测试账号的 open_id 写进去（格式同 `demo/staff-directory.json`，`tenantKey` 与 `FEISHU_TENANT_KEYS` 一致）。

## 4. 接入真实多维表格和表单（不改代码）

### 登录被拒时查什么

被拒的人会在页面上看到原因；访问日志的 `note` 记录原因代码。

| 日志 `note` | 含义 | 处理 |
| --- | --- | --- |
| `principal:not_listed` | 员工表没有这个飞书账号，或该行被校验排除 | 在员工表的人员列登记本人；一线业务和大区经理须在销售人员表填所属区域 |
| `principal:no_role` | 职务没有映射到岗位 | 在映射 `staff.fields.role.map` 中加入该职务，或修正员工表的职务 |
| `principal:inactive` | 销售人员表没有此人，或状态不是在职 | 销售人员表每个要登录的人都要有一行并标为在职，**包括项目负责人和研发总监**（没有记录即视为不在职） |
| `principal:full_scope` | 岗位是项目负责人，但工号不在白名单 | 经批准后把工号加入 `CRM_FULL_SCOPE_STAFF_CODES` 并重启 |

### 4.1 多维表格映射

1. 复制 `config/bitable-mapping.example.json` 到仓库外的受控目录。
2. 填 `appToken`（多维表格 URL 中 `/base/` 后的部分）、每张表的 `tableId`（可选 `viewId`）、模型字段到列名的映射。字段含义见[数据契约](data-contract.md)。人员列写 `{"column": "列名", "from": "person"}`，关联列写 `"from": "link"`。
3. `flowHosts` 列出主数据 `flows` 表（可选，仅演示使用）中链接允许的域名；`timezone` 默认 `Asia/Shanghai`。
4. 在飞书中把应用添加为这些多维表格的协作者（可阅读）。
5. 离线校验映射文件，一次列出所有问题：

```sh
node -e "import('./server/data/sources/bitable.mjs').then(m=>m.readMapping(process.argv[1])).then(()=>console.log('映射有效'),e=>{console.error(e.message);process.exit(1)})" /安全目录/bitable-mapping.json
```

   出库由金蝶提供时（[金蝶接入](kingdee.md)，`CRM_KINGDEE_MAPPING` 中 `shipments.enabled` 为 true），映射里不需要订单表，服务也不读它们。此时上面的命令把 `m.readMapping(process.argv[1])` 改成 `m.readMapping(process.argv[1],{externalShipments:true})`，并跳过第 6 步，改用 `npm run kingdee-check -- --live` 核对：离线脚本没有金蝶的出库，无法算出客户的期间数字。

6. 用真实接口响应离线跑一遍完整管线（读取 → 校验 → 订单汇总为出库 → view-model → 信号 → 各岗位快照），只打印计数，不打印单元格值、人名或客户名；映射无效、必需表无有效行或被排除行超过 `CRM_DATA_MAX_REJECT_RATIO` 时退出码 1。导出格式见[数据契约「多维表格映射」](data-contract.md#多维表格映射试点底座)：

```sh
npm run bitable-check -- --mapping /安全目录/bitable-mapping.json --dump /安全目录/dump [--as-of YYYY-MM-DD]
```

7. 设置表（`settings`）中的策略开关默认全部关闭。管理层书面确认后才能逐项打开，见[产品原则](product-principles.md#策略开关)。

### 4.2 流程注册表

1. 复制 `config/flows.example.json` 到受控目录，填表单分享链接、`prefill`、`watch`（落表的 `appToken`、`tableId`、存放 `crm_ref` 的列名）。
2. 校验：

```sh
CRM_FLOW_HOSTS=feishu.cn node -e "import('./server/flows.mjs').then(m=>m.loadFlowRegistry(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')),{hosts:(process.env.CRM_FLOW_HOSTS||'feishu.cn').split(',')})).then(r=>console.log('流程有效：'+[...r.keys()].join(', ')),e=>{console.error(e.message);process.exit(1)})" /安全目录/flows.json
```

3. 设置 `CRM_FLOWS_CONFIG=/安全目录/flows.json`。
4. 注册表的键就是前端调用的流程名称（如 `拜访记录`、`初次拜访登记`），可以是中文：文字或数字开头，可含 `-`、`_`，最长 32 个字符，按原样精确匹配。在注册表登记后前端入口随之出现，不需要另建主数据 `flows` 表。多个表单可以落同一张表、同一个 `refField`。

## 5. Docker 部署

> 本节命令未在仓库的 CI 环境中运行过（无 Docker 守护进程）。首次部署时在目标机器上逐条验证。

```sh
docker build -t mws-crm:0.3.0 .
docker run -d --name mws-crm --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  --env-file /安全目录/crm.env \
  -v /安全目录/crm-config:/app/secrets:ro \
  mws-crm:0.3.0
```

- `crm.env` 中写 `CRM_BITABLE_MAPPING=/app/secrets/bitable-mapping.json`、`CRM_FLOWS_CONFIG=/app/secrets/flows.json`。密钥优先由部署平台注入，不写入镜像。
- 镜像以 `node` 用户运行，只有 `/app/dist` 可写（启动时构建前端）。
- 镜像自带 `HEALTHCHECK`，每 30 秒请求 `/healthz`。
- 只发布到 `127.0.0.1`，由反向代理对外。

## 6. 反向代理与 TLS

- 由代理终止 TLS，转发到 `127.0.0.1:8787`。`CRM_BASE_URL` 写对外的 https 地址。
- 设置 `CRM_TRUST_PROXY=1`。服务取 `X-Forwarded-For` 的**最后一跳**，即直接相连的代理写入的地址。只适用于一层代理；多层代理时，最外层之外的跳数会被当作客户端，需先调整代理配置。
- 不要在代理层缓存任何 `/crm/` 响应。服务已返回 `Cache-Control: no-store`。
- 代理超时不小于 30 秒（服务端请求超时 30 秒）。请求体：事件回调最大 1 MB。
- `/crm/feishu/events` 必须可从公网访问（飞书推送）。`/healthz` 可只对内网开放。

## 7. 健康检查

`GET /healthz` 不需要登录、不限流。

| 返回 | 含义 |
| --- | --- |
| 200 `{"ok":true,"source":…,"asOf":…,"loadedAt":…}` | 数据可用（可能是宽限期内的旧数据） |
| 200 且带 `"partial":true` | 数据可用，但商机或试样表有行因填写不完整被丢弃；条数见日志 `data.validation` |
| 503 `{"ok":false,"source":…}` | 数据源不可用且超过宽限期，或从未成功加载 |

日志为每行一个 JSON，写到标准输出。关注 `level:"error"` 和下列 `msg`：

| `msg` | 级别 | 含义 |
| --- | --- | --- |
| `data.refresh_failed` | error | 读取数据源失败。`reason` 和 `code` 写明原因，例如飞书错误码 1254045 是列名不存在。非本服务产生的错误只记类别，不记正文 |
| `data.signals_failed` | error | 提醒规则异常，本次没有提醒，工作台照常 |
| `data.validation` | warn | 有行未通过校验或待处理。`excluded` 是各表被排除的行数，`pending` 是待处理的行数（未分配负责人、尚未开户） |
| `data.invalidated` | info | 收到事件，稍后重读 |
| `flow.*` | info / warn / error | 表单提交、审批结果与对账 |

### 无人使用时少读

完整读取一次要几十次飞书调用，而探针昼夜不停。连续 15 分钟没有已登录人员使用后，探针每小时才触发一次完整读取，失败后每个 TTL（默认 5 分钟）再试一次。有人使用时与以前相同。取舍：

- 夜间故障最迟约 75 分钟后变为 503（一小时加宽限期）。日志中的 `data.refresh_failed` 在首次失败时就会出现，最迟一小时。以前约 20 分钟。
- 夜间的 `loadedAt` 可以早于一小时。不要用它的新旧判断故障，看状态码。
- 早上第一位使用者不会看到旧数据，也不会因为缓存过旧得到 503，但要等一次完整读取（几秒，随数据量增加）。之后恢复正常。
- 启动后的 15 分钟按有人使用处理，便于部署时检查。

## 8. 冒烟测试

- [ ] `/healthz` 返回 200，`source` 为 `bitable`，`asOf` 是最新数据日期。
- [ ] 未登录访问 `/crm/` 跳转到飞书授权页；`/crm/state` 返回 401。
- [ ] 试点账号登录后看到本人客户；非试点账号看到「尚未开通」。
- [ ] 两个不同区域的账号互相看不到对方客户；手工改 `customer` 参数得到 404。
- [ ] `/crm/state` 响应中没有被关闭的策略开关字段，没有成本、利润字段。
- [ ] 打开一个流程链接，飞书表单的预填值正确；提交后 `GET /crm/flows` 中状态变为 `submitted`。
- [ ] 飞书后台保存事件请求地址时校验通过；修改一条多维表格记录后，去抖间隔（默认 5 秒）之后的请求读到新数据。
- [ ] 断开数据源（如临时移除协作者）：宽限期内页面提示旧数据时间，之后 503，不出现演示数据。
- [ ] `POST /crm/logout` 后再访问 `/crm/state` 返回 401。

## 9. 回滚

1. 保留上一个已验收镜像标签和配套的 `crm.env`、两个配置文件。
2. 回滚：停止当前容器，用上一个镜像和配套配置重新 `docker run`。会话在内存中，回滚后全员重新登录，这是预期行为。
3. 只回滚配置（映射或流程注册表）时，替换文件后重启容器。
4. 越权或数据误公开：先停服务或在代理层阻断 `/crm/`，再按[安全手册](../SECURITY.md)处置。不要把公开演示站当替代入口。
5. 飞书侧（权限、主页、事件）单独回滚，见[飞书上线手册第十节](feishu.md#十发布记录和回滚)。版本登记见[仓库管理](releases.md)。
