# 数据契约（服务端数据层）

服务端只读源系统，不建主表、不写主数据。金蝶是客户、物料、订单、出库的记录系统；飞书是审批、任务、表单、拜访记录（多维表格）的记录系统。试点阶段由同步任务把金蝶数据写入多维表格，服务端只读多维表格（`server/data/sources/bitable.mjs`）。直连金蝶不在本期范围，接缝是数据源接口 `{name, load()}`：返回本文的规范化表即可替换。

| 文件 | 职责 |
| --- | --- |
| `server/data/schema.mjs` | 规范化表定义与校验（纯函数） |
| `server/data/shipments.mjs` | 由出库汇总推导订单数字（纯函数） |
| `server/data/viewmodel.mjs` | 规范化 → 前端视图模型；逐层允许列表与策略开关 |
| `server/data/scope.mjs` | 身份、岗位范围、客户/任务再鉴权 |
| `server/data/service.mjs` | 缓存、刷新、提示信号挂接、对外接口 |
| `config/bitable-mapping.example.json` | 列映射示例（`CRM_BITABLE_MAPPING` 指向实际文件） |

字段含义、单位与界面用途见 `demo/DERIVED.md`；本文只写来源、键、范围和映射。

## 处理流程

```
数据源 load() → validateDataset（逐行校验，坏行排除并计数）
  → deriveFromShipments（仅当提供 shipments 表）
  → buildViewModel（稠密序号 + 允许列表 + 策略开关）
  → computeSignals（server/data/signals.mjs，存在时）
  → 按请求：scopeSnapshot（岗位范围）
```

## 规范化表

来源：金蝶 = 同步任务写入多维表格的金蝶数据；多维表格 = 业务在飞书多维表格维护；任务 / 审批 = 飞书任务、飞书审批；计算 = 同步任务或服务端计算。可见岗位：0 一线业务（本人客户）、1 大区经理（本区客户）、2 项目负责人（全部）、3 研发总监（仅试样）。子表继承所属客户或跟进的可见性。

### 主数据与设置

| 表 | 稳定键 | 字段 → 来源 | 视图模型 |
| --- | --- | --- | --- |
| settings（一行） | — | asOf：计算（同步完成日）；keyAccountWan、features（五个策略开关）、signals（提示阈值）、priorYear：多维表格（管理层维护） | meta.asOf / periods / policy / features / dataQuality |
| regions | 区域编码 | name：多维表格 | meta.regions；r.area |
| staff | 员工工号 | name、role、regionCode、active、engineer、monthlyTarget：多维表格（人事）；openId：飞书人员列 | meta.staff（role=0 且非工程师）、engineers、monthlyTargets；r.p |
| products | 产品编码 | name、need、reported：多维表格，按金蝶物料组归并，不是 SKU | meta.products（reported）、矩阵 solutions（全部）；r.product |
| families | 产品族编码 | name：多维表格 | 采购矩阵列序 j（按编码排序，须与界面产品族顺序一致） |
| flows | 流程名 | url、kind：多维表格；url 域名须在映射文件 flowHosts 内 | meta.flows 只给 `{kind, via:"server"}`，网址留在服务端 |

### 客户

| 表 | 稳定键 | 字段 → 来源 | 视图模型 |
| --- | --- | --- | --- |
| customers | 金蝶客户编码 | name、channel、ownerCode、regionCode：金蝶；productCode、priorYearNetWan、isNew：计算；engineerCode、sponsor、mainFamilyCode、month/quarter/annualTarget：多维表格 | sales.id/client/ch/p/area/product/priorYearWan/isNew/engineer/sponsor/targets/annualTarget/mainFamily；portfolio.baseId |
| customerMetrics（每客户一行，缺失则客户排除） | 金蝶客户编码 | monthNow/quarterNow/monthPrior/quarterPrior（千元）、ageDays、intervalDays、lateDays：计算（金蝶出库）；guidePrice：金蝶价目表；price：计算 | now、old、age、interval、late、guide、price |
| customerFamilies（客户×产品族，须齐全） | 客户编码+产品族编码 | isNewFamily：多维表格；firstPurchase：计算；referringTeam：拜访记录；月/季 now、prior：金蝶出库；m*/q* 状态、类型、依据、行动、应用、对接人：拜访记录 + 任务 | newFamily[j]、firstPurchase[j]、referringTeam[j]、familyPeriods[q] |
| customerTasks（每客户至多一行） | 金蝶客户编码 | reason、next、due、done、assignee：任务；priority、exec、impact：规则 | 同名字段；无行 = 无待办（done=true，due=asOf） |
| shipments（可选） | 客户编码+产品编码+月份 | amount（千元，净额不含税）、orders、lastOrderDate：金蝶出库，按客户×产品×月汇总 | 见下节 |

### 经销商与终端计划

| 表 | 稳定键 | 字段 → 来源 | 视图模型 |
| --- | --- | --- | --- |
| downstream（仅经销商） | 编号 | factory、app、product、usage、status、action：拜访记录 | sales.downstream[] |
| dealerPlans（仅经销商） | 客户编码 | area、market、focus、policy、reviewPartner、各目标：多维表格；priorQuarterTotal、quarterlyOrders、activeItems、restoredItems：金蝶出库；网点与首购/复购：拜访记录 + 计算；promotionBudget/Spend：审批；visit*/coverageDue/reviewDue：任务 | sales.dealerPlan |
| dealerGrowth | 编号 | source、planned：多维表格；credited：计算；action、due：任务 | dealerPlan.growth[] |
| terminalPlans（仅终端） | 客户编码 | direction、focus、proposal、hypothesis、risk、categoryPurchasesWan：拜访记录 | sales.terminalPlan |
| terminalContacts / terminalMilestones | 编号 | 联系人：拜访记录；里程碑：任务 | terminalPlan.contacts[] / milestones[] |

### 跟进、任务、试样、矩阵、趋势

| 表 | 稳定键 | 字段 → 来源 | 视图模型 |
| --- | --- | --- | --- |
| engagements | 跟进编号 | type、stage、due、done、assignee、app、cause、shortName、coverageArea、growth/source/proposer/proactive/adopted/failure、followUpFlow：拜访记录 + 任务；库存类与估算类见末节 | portfolio，按 type 输出不同字段集 |
| dealerBets（仅经销商存量跟进） | 跟进编号 | name、proof、gain、days：拜访记录；next、due：任务 | portfolio.dealerBet；无行 = null |
| caseTasks | 任务编号 | primary、due、bucket、title、assignee、flow、next：任务 / 审批 | portfolio.tasks[]；主任务 id 为跟进 id，其余为任务编号 |
| samples | 试样编号 | 客户、工程师、产品、date、group、won、due、done、reason、next、sampleNumber、focusCategory：寄样审批与任务；days、hours：计算；first/repeatOrderDate、first/repeatShipment：金蝶出库 | samples，rd 恒为 true |
| catalogLinks | 关联编号 | subject、finishedProduct、productCode、status、basis、question、next、source、branch：拜访 / 技术记录 | 矩阵 rows[].links[]；同一「主体+成品」合并为一行 |
| trendSeries / trendPoints | 序列编号；序列+期间+天 | customerCodes；每期间的 offset、now、old：计算（金蝶出库） | snapshot.trends；只返回成员全部可见的序列 |

校验：每个错误报告 `{table, key, field, reason}`，原因不含单元格内容。类型或必填不符、编码重复（全部排除）、引用不存在或已排除的记录、渠道不符（经销商表挂到终端）、产品族不齐全、同一跟进多个主任务，都会排除该行并计数，不猜测、不回填。settings 无效则整次加载失败；客户、指标、跟进、试样任一表排除率超过 `CRM_DATA_MAX_REJECT_RATIO`（默认 0.2）也视为失败，继续用上一版数据。

稠密序号按稳定编码排序生成。id 区间：sales 从 0，samples 从 max(100, 客户数)，portfolio 从 max(500, samples 起点+试样数)。序号只在一次快照内有效，每次请求按工号重新计算岗位和序号。

## 出库推导（shipments）

提供 shipments 表时，下列数字一律由出库推导，不信任同步写入的值：

| 视图字段 | 规则 |
| --- | --- |
| sales.now[0] / now[1] | asOf 所在月 / 所在季度至今的出库 |
| sales.old[0] / old[1] | 上年同月整月 / 上年同季度截至同月的整月合计（月度汇总无法切到日） |
| priorYearWan | 上一自然年净出库 ÷ 10（万元） |
| isNew | 本自然年之前没有任何出库 |
| meta.dataQuality.priorYear | 存在不晚于「asOf 前 12 个月」的出库才为 true；否则 old 置 [0,0]，界面显示「无基期」 |

未纳入经营分析（reported=false）的产品仍计入客户金额。约 1,400 客户×36 月×数个产品族 ≈ 15 万行，按客户一次分桶，线性时间。多维表格中的 shipments 必须是同步任务生成的汇总表，不能指向出库单明细。未提供该表时 priorYear 取 settings（默认 false）。

## 策略开关（服务端删除字段）

开关来自 settings.features，员工模式缺省一律关闭。关闭时字段在构建视图模型时就被删除，快照和矩阵接口都不会出现。

| 开关 | 删除的字段 |
| --- | --- |
| downstreamNames | sales.downstream[].factory、dealerPlan.visitFactory、矩阵行 subject（行 id 改为序号） |
| keyContacts | terminalPlan.contacts |
| walletShare | terminalPlan.categoryPurchasesWan |
| customerStrategy | terminalPlan.direction / focus / proposal / milestones / hypothesis / risk |
| betRanking | dealerBet.gain / days、portfolio.incrementWan / supportDays |

dealerPlan.visitFactory 也是下游客户名称，所以一并受 downstreamNames 控制。

## 岗位范围

| 岗位 | sales / portfolio / trends | samples | 矩阵、customer()、task() | 月度目标 | signals |
| --- | --- | --- | --- | --- | --- |
| 0 一线业务 | r.p = 本人 | 无 | 本人客户 | 仅本人 | 本人客户 |
| 1 大区经理 | r.area = 本人区域（区域取自员工目录） | 无 | 本区客户 | 本区人员 | 本区客户 |
| 2 项目负责人 | 全部 | 全部 | 全部 | 全部 | 全部 |
| 3 研发总监 | 无 | 全部 | 无 | 无 | 仅 rdReply |

身份按当前应用 open_id 匹配，租户须在 `FEISHU_TENANT_KEYS` 内；未登记、停用、无岗位一律拒绝。矩阵越权或编号不存在返回 404。preview 恒为 false。

## 对外接口（DataService）

| 方法 | 说明 |
| --- | --- |
| principal(identity) | 身份 → 岗位，或 null |
| snapshot(principal) | 岗位快照，含 trends；有 signals 模块时含 signals；meta 另带 loadedAt、stale |
| matches(principal, query) | 矩阵分页，形状同 filterDemo 去掉 demo |
| customer(principal, id) | 浏览器 id → `{code, name, channel}`（code 为金蝶客户编码），越权或不存在为 null。用于流程预填 |
| task(principal, taskId) | 任务 id → `{id, caseId, customer（客户编码）, salesId}`，按所属跟进鉴权，否则 null |
| invalidate(event) / health() | 事件失效 / 健康状态（只含计数） |

## 写回路径

浏览器从不写数据。操作经 GET /crm/flow 由服务端鉴权并跳转到飞书表单或审批 → 源系统落库（飞书）或同步任务写入（金蝶 → 多维表格）→ 飞书事件调用 `invalidate(event)`，去抖（默认 5 秒）后失效 → 下一次读取反映源系统状态。打开表单不改变任何状态。

缓存：TTL 默认 300 秒（`CRM_DATA_TTL_SECONDS`），并发刷新合并；失败后 `CRM_DATA_RETRY_SECONDS`（默认 15）内不重试；在 TTL + 宽限期（`CRM_DATA_GRACE_SECONDS`，默认 900）内返回旧数据并标 stale，超过后 503，绝不回退到演示数据。

## 试点数据源暂时无法提供的字段

这些字段的接口已就绪，但试点（多维表格 + 金蝶同步）还没有可靠来源。源表不填则字段缺失，界面显示「暂无」或不显示，不用估算补齐。

| 字段 | 原因 |
| --- | --- |
| sales.impact、priority、exec | 规则评分，生产应由 signals 替代 |
| portfolio 经销商存量 norm、sold、stock、transit、gap | 经销商库存与动销需经销商填报，金蝶只有我方出库 |
| portfolio base、usage、launch、stores | 终端用量、门店数、上市天数没有系统来源 |
| dealerBet.gain/days、incrementWan、supportDays、terminalPlan.categoryPurchasesWan | 业务员估算或客户披露，另受策略开关约束 |
| familyPeriods[q].opportunities | 需要按产品族结构化的拜访记录 |
| firstPurchase[j]、dealerPlan 首购/复购网点 | 可由出库计算，推导尚未实现 |
| trends 逐日点 | shipments 只有月度汇总，日度序列需同步任务另行计算 |
| samples.hours | 需要任务登记工时 |
| 矩阵 basis/question/next、branch | 演示由 demo/catalog.mjs 合成，生产须来自拜访或技术记录 |

## 飞书事实核对

已按 open.feishu.cn「查询记录」与「多维表格记录数据结构」核对：分页上限 500、`has_more`/`page_token`；`user_id_type` 默认 open_id；文本为 `[{type,text}]`，数字为 number，单选为字符串，多选为字符串数组，日期为毫秒时间戳，复选框为布尔，人员为 `[{id,name,…}]`，超链接为 `{link,text}`，关联为 `{link_record_ids}`，公式与查找引用为 `{type,value:[…]}`；字段名错误码 1254045、table_id 不存在 1254041 等。

未核实（按保守方式处理）：空单元格与未勾选复选框是否从 fields 中省略（按省略处理，已映射的复选框缺失视为未勾选）；日期字段按租户时区零点存储（映射文件 `timezone`，默认 Asia/Shanghai）；旧版关联字段返回 `[{record_ids}]`（两种形态都接受）。列表字段可用多选或逗号分隔文本；单行设置中的 features、signals 子字段映射到同一行的各列。
