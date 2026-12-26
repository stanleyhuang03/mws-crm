# 销售工作台

`mws-crm` 是一线业务、大区经理、项目负责人和研发总监共用的客户经营工作台。它只读：浏览器从不写数据，所有新增和变更走飞书表单或审批。

当前版本 **v0.3.0**。仓库包含两部分：

- **前端**（`src/`）：一个单页应用，静态演示和员工服务共用同一份代码。
- **员工服务**（`server/`）：零第三方依赖的 Node.js 服务。负责飞书登录、读取数据源、按岗位裁剪数据、接收飞书事件。

仓库是公开的。所有数据都是虚构的。不要提交真实客户、人员、订单或凭据。

## 使用和接入

- [四岗位上手](docs/onboarding.md) · [看板与最少输入](docs/minimum-input.md)
- [演示与测试空间](docs/site.md) · [金蝶联调](docs/kingdee.md) · [飞书员工应用](docs/feishu.md)
- [辅助判断节点](docs/ai-nodes.md) · [可复制模板](contracts/ai-node.example.mjs)

## 三种运行方式

需要 Node.js 24（`package.json` 的 `engines`）。没有第三方依赖，不需要 `npm install`。

### 1. 静态演示（界面评审）

```sh
npm test
npm run dev
```

打开 <http://127.0.0.1:4173/crm/>。端口冲突时用 `PORT=4180 npm run dev`。左上角可切换演示岗位。数据来自 `demo/`，每次启动都会重新构建 `dist/crm/`。改代码后停止并重新运行。

`npm run build` 只生成 `dist/crm/`。静态站点须以 `dist/` 为根目录。不要用文件协议直接打开。

### 2. 员工服务演练（虚构数据）

用演示样本（fixture）或三年模拟数据（synthetic）走一遍与生产相同的服务端流程：校验 → 推导 → 裁剪 → 接口。以下是能启动的最小环境变量：

```sh
CRM_BASE_URL=http://localhost:8787 \
FEISHU_APP_ID=cli_demo FEISHU_APP_SECRET=demo \
FEISHU_TENANT_KEYS=demo-tenant \
SESSION_SECRET=0123456789abcdef0123456789abcdef \
CRM_DATA_SOURCE=fixture CRM_ALLOW_FIXTURE=1 \
npm run serve:staff
```

- 检查：`curl http://127.0.0.1:8787/healthz` 返回 `{"ok":true,"source":"fixture",...}`。
- 换成模拟数据：`CRM_DATA_SOURCE=synthetic`（默认 1,400 个虚构客户、36 个月出库，启动约需数秒）。
- 打开 `/crm/` 会跳转到飞书授权页。占位应用凭证无法真正登录。要在演练中登录，需填入试点应用的真实 `FEISHU_APP_ID`/`FEISHU_APP_SECRET`/`FEISHU_TENANT_KEYS`，并用 `CRM_STAFF_DIRECTORY` 指向仓库外的员工目录文件（格式见 `demo/staff-directory.json`）。
- `CRM_ALLOW_FIXTURE=1` 只能在演练中使用。生产环境禁止设置。

### 3. 员工服务接入多维表格（试点与生产）

```sh
cp config/bitable-mapping.example.json /安全目录/bitable-mapping.json   # 按实际表填写
CRM_BASE_URL=https://crm.example.com \
FEISHU_APP_ID=… FEISHU_APP_SECRET=… FEISHU_TENANT_KEYS=… SESSION_SECRET=… \
CRM_BITABLE_MAPPING=/安全目录/bitable-mapping.json \
npm run serve:staff
```

首次接真实底座用 `npm run connect`：按提示填一次配置，它会核对飞书表和金蝶的字段，生成映射，并写出不含数据内容的字段体检报告；加 `-- --serve` 在本机启动，加 `-- --public` 再开一个临时外网地址。配置都存在仓库外的 `~/mws-crm-config`。

`CRM_DATA_SOURCE` 默认就是 `bitable`。接入前先用导出的接口响应离线核对映射：`npm run bitable-check -- --mapping /安全目录/bitable-mapping.json --dump /安全目录/dump`（只打印计数）。浏览器端到端检查用 `npm run e2e`（需全局安装 Playwright，否则跳过）。完整步骤、全部环境变量、Docker、反向代理和回滚见[部署手册](docs/deploy.md)。

## 架构一览

```text
金蝶（经同步任务）+ 飞书多维表格 ──┐
                                   ▼  server/data/sources/{bitable,fixture,synthetic}.mjs
                         规范化表 → 校验（schema.mjs）→ 出库推导（shipments.mjs）
                                   ▼
                 view-model + 字段白名单 + 策略开关（viewmodel.mjs）+ 系统信号（signals.mjs）
                                   ▼  按登录身份裁剪（scope.mjs）
     飞书 OAuth 登录（auth.mjs）→ GET /crm/state → 浏览器（src/，只读渲染）
     写入：GET /crm/flow → 飞书表单/审批 → 飞书事件（feishu/events.mjs）→ 台账（flows.mjs）→ 缓存失效
```

详见[架构说明](docs/architecture.md)。

## 文档索引

| 读者与目的 | 文档 |
| --- | --- |
| 接手的编码代理和开发者（先读） | [AGENTS.md](AGENTS.md) |
| 模块、数据流、安全模型、失败行为 | [架构说明](docs/architecture.md) |
| 首次部署、环境变量、接入真实表格 | [部署手册](docs/deploy.md) |
| 飞书应用配置、权限、事件、验收 | [飞书上线手册](docs/feishu.md) |
| 规范化表、字段、出库推导、策略开关 | [数据契约](docs/data-contract.md) |
| 系统信号规则 | [信号规则](docs/signals.md) |
| 模拟数据与性能预算 | [性能基准](docs/performance.md) |
| 演示数据的推导字段 | [演示推导说明](demo/DERIVED.md) |
| 产品原则与待管理层决定的政策 | [产品原则](docs/product-principles.md) |
| 提交改动、评审 | [贡献指南](CONTRIBUTING.md) |
| 分支保护、版本、回滚 | [仓库管理](docs/releases.md) |
| 同步到原站点 | [站点交接](docs/site.md) |
| 安全问题 | [安全手册](SECURITY.md) |
| 改动记录 | [版本记录](CHANGELOG.md) |

## 发布边界

本仓库交付工作台前端、员工服务和虚构数据。不包含：金蝶到多维表格的同步任务、真实映射文件、密钥、部署平台配置。原个人站点的路由和身份服务不在本仓库。合并代码不等于上线：员工服务部署和飞书应用发布分别审批、验收、登记。

[员工版权限和上线验收](docs/access.md)

[岗位视图规划与离线原型](docs/role-views.md)
