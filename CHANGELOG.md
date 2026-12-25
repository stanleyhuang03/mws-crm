# 版本记录

## 未发布

- 本月落点：经销与终端分开，各在「按补货节奏」和「照搬上月」里用过去记录更准的一种，界面写明用的是哪种和两种的偏差；月底前该来的单按已过惯常日、金额排序，带把握；历史不足或记录不好时显示「暂不推算」。一线业务只看到自己月底前该来的单。算法、回测、把握的校准和局限见 `docs/forecast.md`。

## v0.3.0 · 2026-12-20

- 四岗位界面简化、使用指引、手机布局及数据空间切换。
- 公开模拟查询缓存与员工授权测试空间。金蝶只读适配默认关闭。
- 经销商导入与交叉销售的证据规则、节点模板、最少输入与联调手册。

## v0.2.0 · 2026-12-19

### Added

- 员工服务 `server/`，零第三方依赖：飞书 OAuth 登录（state + PKCE S256，不申请数据权限）、服务端会话、HTTP 路由、事件回调（加密、验签、去重）、`/healthz`。
- 数据层 `server/data/`：规范化表与逐行校验、出库月汇总推导、带字段白名单的 view-model、岗位裁剪、五个策略开关、四条确定性信号规则（`cliff`、`replenish`、`sampleStall`、`rdReply`）。
- 三种数据源：`bitable`（按 `config/bitable-mapping.example.json` 映射读取多维表格）、`fixture`、`synthetic`（三年模拟数据）。后两者须 `CRM_ALLOW_FIXTURE=1`。
- 多维表格映射只靠配置接入试点底座：人员列、关联列、选项映射与跳过、金额单位换算、禁读列守卫；没有出库汇总表时，金蝶「订单 + 订单明细」按客户×产品×月汇总为出库月汇总。
- `scripts/bitable-check.mjs`（`npm run bitable-check`）：用导出的接口响应离线跑完整管线，只打印计数。
- `scripts/e2e.mjs`（`npm run e2e`）：假飞书 + 员工服务 + 模拟数据的真实浏览器检查，未安装 Playwright 时跳过。
- 同比按折算口径：本期为月初/季初至今，上年同月按已过天数比例折算（`meta.dataQuality.baseline = "prorated"`），报表「指标口径」中注明。
- 表单回传：`GET /crm/flow` 签发一次性 `crm_ref` 并跳转预填表单，按记录变更与审批事件更新台账，定时对账；流程注册表示例 `config/flows.example.json`。流程名称可用中文（与界面调用的名称一致，精确匹配）；多个表单可共用一张落表。
- 层间契约 `server/types.mjs`。
- 界面基线测试 `tests/golden.test.mjs`；模拟数据生成 `scripts/generate-dataset.mjs`；性能基准 `scripts/bench.mjs`。
- `Dockerfile`、`.env.example`（列出全部环境变量的占位值）。
- 文档：`AGENTS.md`、`docs/deploy.md`、`docs/product-principles.md`、`docs/data-contract.md`、`docs/signals.md`、`docs/performance.md`、`demo/DERIVED.md`。

### Changed

- 主数据（岗位、人员、区域、产品、渠道、周期、目标、策略开关）移出前端，改由快照的 `meta` 下发；演示主数据在 `demo/masterdata.json`。原站 `/crm/example` 须返回 `meta`，见 [站点交接](docs/site.md)。
- 演示的模拟事实移入 `demo/derive.mjs`，演示信号改由真实规则计算。
- 没有上年基期时显示「无基期」；数据源不可用时提示所显示数据的时间。
- 重写 README、架构说明和飞书上线手册，与代码一致。

### Security

- 员工模式绝不回退演示数据：刷新失败只在宽限期内返回标记为过期的旧数据，之后 503。
- 字段白名单投影；成本、利润、毛利字段名在加载时审计并拒绝；关闭的策略开关在服务端删除字段。
- 会话 Cookie 签名、`HttpOnly`、`SameSite=Lax`，HTTPS 下 `Secure` 与 `__Host-` 前缀；会话每 5 分钟按当前员工目录复核，员工删除事件立即撤销会话。
- CSP、`frame-ancestors 'none'`、`no-store`、同源与 JSON 检查、令牌桶限流、审计日志不含令牌与单元格值。

## v0.1.1 · 2026-12-19

- 应用矩阵根据挂载节点判断运行模式，补充原站动态接口、取消请求、重试和空结果回归测试。
- 站点同步保留原样式文件分层。

## v0.1.0 · 2026-12-19

- 独立前端基线。来源为个人站点 CRM 已发布资源，参考原站提交 21bcebf。未导入个人站点历史、私有服务端或机密配置。
- 拆分渠道计划、产品组合、待办、经营分析、数据传输与渲染。重建模拟矩阵适配器。
- 精简解说与重复标记，保留必要口径和只读提示。修复手机待办正文错列。
- 增加本地演示、自动检查、贡献指南、权限、飞书试点与回滚手册。
- 尚未接通员工身份服务、真实客户、表单、审批或目录解析。
