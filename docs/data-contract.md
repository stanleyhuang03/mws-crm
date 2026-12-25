# 数据契约（服务端数据层）

服务端只读源系统，不建主表、不写主数据。金蝶是客户、物料、订单、出库的记录系统；飞书是审批、任务、表单、拜访记录（多维表格）的记录系统。默认采用飞书映射，按需启用[金蝶只读适配器](kingdee.md)。启用净出库源后不再叠加飞书订单明细，金额口径由 meta.amountBasis 标识。

各文件的职责见[架构说明](architecture.md)和 [AGENTS.md 仓库地图](../AGENTS.md#仓库地图)。

字段含义、单位与界面用途见 `demo/DERIVED.md`；本文只写来源、键、范围和映射。

## 处理流程

```
数据源 load()（多维表格：映射 → 人员/关联解析 → 订单汇总为 shipments）
  → validateDataset（逐行校验，坏行排除并计数）
  → deriveFromShipments（仅当提供 shipments，含 orders + orderLines 汇总而来）
  → buildViewModel（稠密序号 + 允许列表 + 策略开关）
  → computeSignals（server/data/signals.mjs）
  → 按请求：scopeSnapshot（岗位范围）
```

## 规范化表

来源：金蝶 = 同步任务写入多维表格的金蝶数据；多维表格 = 业务在飞书多维表格维护；任务 / 审批 = 飞书任务、飞书审批；计算 = 同步任务或服务端计算。可见岗位：0 一线业务（本人客户）、1 大区经理（本区客户）、2 项目负责人（全部）、3 研发总监（仅试样）。子表继承所属客户或跟进的可见性。

### 主数据与设置

| 表 | 稳定键 | 字段 → 来源 | 视图模型 |
| --- | --- | --- | --- |
| settings（一行） | — | asOf：计算（同步完成日）；dataThrough（可选）：出库数据截至日，由同步任务上报，未上报时信号规则取本次加载中最晚的出库日；keyAccountWan、features（五个策略开关）、signals（提示阈值）、priorYear：多维表格（管理层维护） | meta.asOf / periods / policy / features / dataQuality |
| regions | 区域编码 | name：多维表格 | meta.regions；r.area |
| staff | 员工工号 | name、role、regionCode、active、engineer、monthlyTarget：多维表格（人事）；openId：飞书人员列 | meta.staff（role=0 且非工程师，加上名下有客户的其他人员）、engineers、monthlyTargets；r.p |
| products | 产品编码 | name、need、reported：多维表格，按金蝶物料组归并，不是 SKU | meta.products（reported）、矩阵 solutions（全部）；r.product |
| families | 产品族编码 | name：多维表格 | meta.families（名称，按编码排序）；采购矩阵列序 j 与之一致，界面列名一律取自这里 |
| flows | 流程名 | 可选，仅静态演示使用。员工服务的 meta.flows 来自流程注册表（`CRM_FLOWS_CONFIG`），不需要这张表 | meta.flows 只给 `{kind, via:"server"}`，网址留在服务端 |

### 客户

| 表 | 稳定键 | 字段 → 来源 | 视图模型 |
| --- | --- | --- | --- |
| customers | 金蝶客户编码 | name、channel、ownerCode：金蝶；regionCode：金蝶，缺省取负责人区域；productCode：缺省取近 12 个月出库最多的产品；priorYearNetWan、isNew：计算；engineerCode、sponsor、mainFamilyCode、month/quarter/annualTarget：多维表格 | sales.id/client/ch/p/area/product/priorYearWan/isNew/engineer/sponsor/targets/annualTarget/mainFamily；portfolio.baseId |
| customerMetrics（无 shipments 时每客户一行，缺失则客户排除；有 shipments 时由出库生成） | 金蝶客户编码 | monthNow/quarterNow/monthPrior/quarterPrior（千元）、ageDays、intervalDays、lateDays：计算（金蝶出库）；guidePrice：金蝶价目表；price：计算 | now、old、age、interval、late、guide、price |
| customerFamilies（客户×产品族，须齐全） | 客户编码+产品族编码 | isNewFamily：多维表格；firstPurchase：计算；referringTeam：拜访记录；月/季 now、prior：金蝶出库，prior 须与客户合计同口径（见「出库推导」的折算口径）；m*/q* 状态、类型、依据、行动、应用、对接人：拜访记录 + 任务 | newFamily[j]、firstPurchase[j]、referringTeam[j]、familyPeriods[q] |
| customerTasks（每客户至多一行） | 金蝶客户编码 | reason、next、due、done、assignee：任务；priority、exec、impact：规则 | 同名字段；无行 = 无待办（done=true，due=asOf）。未完成且有 next、due 的一行进入负责业务员的「今天要办」和待办事项；该客户已有项目待办（caseTasks）时以项目待办为准，不重复 |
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
| visits（可选） | 记录编号 | customerCode、date：拜访记录表单落表的行（多维表格映射时 `code` 用 `{"recordId": true}`） | 不下发。只供信号规则在登记拜访后静默该客户的卡片（见 [signals.md](signals.md)）；未映射则卡片不会因拜访关闭 |
| trendSeries / trendPoints | 序列编号；序列+期间+天 | customerCodes；每期间的 offset、now、old：计算（金蝶出库） | snapshot.trends；只返回成员全部可见的序列 |

校验：每个错误报告 `{table, key, field, reason}`，原因不含单元格内容。类型或必填不符、编码重复（全部排除）、引用不存在或已排除的记录、渠道不符（经销商表挂到终端）、产品族不齐全、同一跟进多个主任务，都会排除该行并计数，不猜测、不回填。两种情况不算坏数据，单独计为「待处理」（`/healthz` 的 `validation.pending`）：客户的负责人为空或不在员工表中（例如离职人员的员工行被删除），客户连同订单、跟进、试样保留，负责人显示「未分配」，业务员都看不到；客户表没有区域时区域也显示「未分配」，只有全范围岗位可见，客户行自带区域时仍计入该区域，该区域经理也可见（这一点待业务负责人确认）。项目负责人看到未分配客户总数，大区经理只看到自己能看到的那几个的数量，其他岗位不下发；多维表格客户表中没有金蝶客户编码的行视为尚未开户的新客，连同挂在它上面的记录按跳过处理，不进入客户列表。跟进和拜访记录上的人员不在员工表时，改由客户负责人跟进。settings 无效则整次加载失败；待处理的客户超过 `CRM_DATA_MAX_PENDING_RATIO`（默认 0.5）视为失败；客户、期间指标两张核心表任一排除率超过 `CRM_DATA_MAX_REJECT_RATIO`（默认 0.2）也视为失败，继续用上一版数据。跟进（商机）、试样、拜访等手工维护的表不在护栏内：坏行只丢该行，条数记入日志（`data.validation`）。商机或试样有行被丢弃时，`/healthz` 多一个 `partial: true`（不含条数），项目负责人看到各表丢弃条数，其余用到该表的岗位（商机：业务员和大区经理；试样：研发）看到一句不带数字的提示「部分数据未能读取」，避免把空列表当成没有待办。

稠密序号按稳定编码排序生成。id 区间：sales 从 0，samples 从 max(100, 客户数)，portfolio 从 max(500, samples 起点+试样数)。序号只在一次快照内有效，每次请求按工号重新计算岗位和序号。

## 出库推导（shipments）

提供 shipments 表时，下列数字一律由出库推导，不信任同步写入的值：

| 视图字段 | 规则 |
| --- | --- |
| sales.now[0] / now[1] | asOf 所在月 / 所在季度至今的出库 |
| sales.old[0] / old[1] | 折算口径：上年同月 × 已过天数占比 / 上年同季度中已完整过去的月份 + 上年同月 × 已过天数占比 |
| sales.age | 距最近一次订单（lastOrderDate）的天数；无日期则缺失 |
| sales.product | 未提供时取近 12 个月出库额最多的已纳入经营分析的产品 |
| priorYearWan | 上一自然年净出库 ÷ 10（万元）。出库历史未覆盖上一完整自然年时不下发，界面显示「无基期」，大客户户数显示「暂无」 |
| isNew | 第一笔出库落在本自然年。从未出库的客户不是新客；出库历史未覆盖上一完整自然年时一律为 false，界面不显示「本年新增」 |
| meta.dataQuality.priorYear | 月度基期：最早出库月份不晚于上年同月才为 true；否则 old[0] 置 0，月度同比显示「无基期」 |
| meta.dataQuality.priorYearQuarter | 季度基期：最早出库月份不晚于上年同季度首月才为 true；否则 old[1] 置 0，季度同比显示「无基期」 |
| meta.dataQuality.priorCalendarYear | 最早出库月份不晚于上一自然年 1 月才为 true；否则不计算上年净额、大客户分级和新客 |
| meta.dataQuality.historyFrom | 最早出库月份（`YYYY-MM`），界面用它说明「出库历史自某年某月起」 |
| meta.dataQuality.baseline | 固定为 `"prorated"`（仅出库推导路径），表示上年基期按折算口径 |

**基期覆盖。** 基期只在出库历史覆盖整个对比期间时才成立，以全表最早的出库月份代表历史起点，三个标记逐级收紧（月 ⊇ 季 ⊇ 上一自然年）。例：asOf 为 2026-12-15，历史自 2025-11 起：月度同比可算；季度同比的基期缺 2025-10，显示「无基期」；上年净额只有两个月，不下发。历史起点所在月份视为完整月：从月中开始导入历史时，请把起点设在下一个完整月。

**客户出库簿（sales.orderBook）。** 提供 shipments 时，每个客户行另带 `orderBook`（`server/data/orderbook.mjs`），客户没有年度计划等更完整的资料时，它是客户详情的默认主体。只读 amount、orders、lastOrderDate，不读价格、数量和成本；随客户行按岗位范围裁剪。

| 字段 | 规则 |
| --- | --- |
| months | 截至 asOf 所在月的最近 6 个自然月；数据集最早有记录的月份之前不列（未知，不是零） |
| rows[].name / amounts | 窗口内有发生额的产品，按窗口合计从大到小取前 6 个；amounts 与 months 对齐，千元 |
| rest.count / amounts | 其余产品的个数与逐月合计 |
| totals | 全部产品逐月合计 |
| lastDate | 不晚于 asOf 的最近一次订单日期，与 sales.age 同源 |
| rhythmDays / rhythmOrders | 惯常间隔天数及所依据的笔数，直接调用提示规则的 `cadence()`，与「惯常 N 天」一致；月汇总无法还原逐笔日期，界面标「推算」 |
| usual.amount / months | 常月：近 12 个完整月（不含当月，不早于数据起点和该客户首次出库月）的月合计中位数；不足 3 个完整月不给 |
| stopped[] | 买过后停购：此前至少 2 个月买过、最近 3 个月没有再买的产品（最多回看 12 个月，至多 5 个）；整户近 3 个月都没有出库时不逐个产品列出 |

没有 shipments 的数据集（演示）没有这个字段，客户详情保持原样。界面上的来源写法随 `meta.amountBasis`：订单汇总写「金蝶销售订单」，净出库写「金蝶出库」。

**折算口径。** 本期数字是月初/季初至 asOf 的累计，而月度汇总无法切到日，所以上年基期按相同的已过比例折算：已过天数占比 = asOf 日 ÷ 上年同月天数（上限 1）；asOf 是月末最后一天时占比为 1（如 2 月 29 日对上年 2 月 28 日按整月）。例：asOf 为 12 月 15 日，上年 12 月 62 千元计 62 × 15/31 = 30；上年 10、11 月整月计入季度。折算假设上年同月内出库均匀分布，大单集中的月份会有偏差；需要精确同日对比时须提供日度汇总。演示数据（fixture）不走此路径，不带 baseline 标记。

**产品族基期须同口径。** customerFamilies 的 monthPrior / quarterPrior 由同步任务预先计算，必须和客户合计一样按折算口径（上年同月 × 已过天数占比）。服务端无法逐行核对，只做整体校验：产品族基期合计明显高于客户基期合计（超过 5%）时，置 `meta.dataQuality.familyPrior = false`，界面的产品族同比和同期金额显示「暂无」，不显示与合计矛盾的数字。

未纳入经营分析（reported=false）的产品仍计入客户金额。约 1,400 客户×36 月×数个产品族 ≈ 15 万行，按客户一次分桶，线性时间。未提供 shipments 时 priorYear 取 settings（默认 false）。

### 订单 + 明细 → shipments

试点底座没有出库汇总表，而有 金蝶同步的「销售订单1」和「订单明细表1」。映射同时给出 `orders` 与 `orderLines`（不再映射 `shipments`）时，数据源按下列规则汇总（`buildShipments`，纯函数，对每个输入单次遍历，数万行明细分页读取后线性处理）：

- 明细按 订单内码 关联订单；按 金蝶客户编码 × 产品编码 × 订单日期所在月份 分组。
- amount = Σ 销售金额，按映射中 `amount.unit`（元/千元/万元，必填）换算为千元；orders = 不同订单数；lastOrderDate = 组内最大订单日期。
- `excludeStatuses`（默认 已取消、待审核）中的订单及其明细不计入，计为「按状态跳过」，不是错误。
- 订单日期为文本时严格解析：`2026-12-03`、`2026/12/3`，可带 ` 14:30[:00]`；其他写法（`2026.12.03`、`12/03/2026`、不存在的日期）使该订单排除并计数，其明细随之排除。
- 订单内码重复的订单全部排除；找不到订单的明细排除并计数。
- 以订单日期作为出库月份是近似：金蝶订单不等于出库，后续接入出库单时直接映射 `shipments` 即可，推导规则不变。

## 多维表格映射（试点底座）

映射文件让试点底座只靠配置接入，代码中不写死表名、列名和选项。示例见 `config/bitable-mapping.example.json`；以 `_` 开头的键是注释。

**最小必需集：** staff、customers、products，以及 orders + orderLines（或 shipments）。settings 与 regions 可以不映射：settings 用映射顶层的 `settings` 常量（asOf = 服务时区的今天，`CRM_AS_OF` 可固定），regions 由人员和客户的区域选项文字生成（编码 = 名称）。其余表（engagements、samples、customerTasks、downstream、dealerPlans、terminalPlans、catalogLinks、customerFamilies、trendSeries…）缺省即对应部分为空，服务照常启动。

| 模型表 | 试点底座表 | 须填的列 |
| --- | --- | --- |
| staff | 员工管理 | code=编码，name=员工名称，openId=人员（person），role/engineer=人员.职务（map） |
| staff.join | 销售人员管理（按 人员 2 匹配 openId） | regionCode=所属区域，active=在职状态（map），monthlyTarget=Q1目标…Q4目标（quarterColumns + unit） |
| customers | 客户基础资料表 | code=金蝶客户编码，name=客户名称，channel=客户类别（map + skip），ownerCode=业务员姓名（person） |
| products | 产品管理 | code=产品编码，name=产品名称 |
| orders | 销售订单1 | id=订单内码，date=订单日期，customerCode=金蝶客户编码，status=订单状态 |
| orderLines | 订单明细表1 | orderId=订单内码，productCode=产品编码，amount=销售金额（unit） |
| engagements（可选） | 商机记录 | code=记录 ID，customerCode=关联客户（link），stage=阶段（map + skip），stageSince=阶段变更日期，due=下一步日期，assignee=销售负责人（person）。未映射 type 时：终端 → 终端项目；经销商从未有过订单 → 经销商开发，已有订单 → 项目 |
| samples（可选） | 样品管理 | code=样品编号，customerCode=关联客户（link），productCode=关联产品（link），date=申请日期，won=是否转化为订单，done=样品状态（map），reason=客户反馈（map） |
| customerTasks（可选） | 拜访跟进记录（latestBy 提交时间） | customerCode=关联客户名称*（link），next=下一步动作，due=下次跟进日期，assignee=拜访人（person）。最新一条的下一步会回到该客户业务员的待办；登记新的拜访记录后由新记录替换，新记录不填下一步即视为没有待办 |

**试样实际承接人可缺省。** 旧配置如将 `samples.fields.engineerCode` 指向「申请人」，服务自动忽略此字段，其他样品数据继续读取。请移除该项。实际承接字段尚未核实，默认保留样品及其状态，承接人留空。请用申请人与承接人不同的原单核对后，再按真实列名配置，例如 `"engineerCode": {"column": "实际承接人", "from": "person"}`。示例列名仅作说明。该列为空时不得推定承接人，不得据申请人派单、授权或归责。多人协作需先确定本节点唯一主办人。人员身份、项目授权与研发开始等待时间分别核验。

字段映射写法：

| 写法 | 含义 |
| --- | --- |
| `"列名"` | 按模型类型读取该列 |
| `{"column", "from": "person"}` | 人员列，经员工 open_id 解析为员工编码；不在员工表 → 该行排除 |
| `{"column", "from": "link"}` | 关联列，经被关联表的主键列解析；指向被 skip 的行 → 该行一并跳过 |
| `{"column", "map": {选项: 值}, "skip": [选项], "else": 值}` | 选项映射。skip 中的选项按约定跳过（计数，不算错误）；其他未列出的选项取 else，没有 else 则该行排除并计「选项未映射」 |
| `{"column", "unit": "元"}` | 数字换算为千元 |
| `{"quarterColumns": [Q1…Q4], "unit": "元", "year": 2026}` | asOf 所在季度的目标 ÷ 3，作为月目标（千元）。Q1…Q4 列不带年份，必须用 `year`（整张表同一年）或 `yearColumn`（每行一列年度）说明这些列是哪一年的目标；未说明或不是 asOf 所在年度时，目标不下发，界面的目标和达成率显示「暂无」，不沿用上一年的数字。每年 1 月填好新目标后把 `year` 改为新年度 |
| `{"const": 值}` / `{"recordId": true}` | 常量 / 记录 ID（表中没有编码列时作主键） |

表级选项：`join`（按 openId 或 code 合并另一张表的字段，同一人多条记录则忽略并报错）、`latestBy`（同一主键只保留该列最新的一条）、`excludeStatuses`（仅 orders）。

已按约定处理的设计差异：

- **岗位**：职务不在 `role.map` 中的人 role 为空，不能登录，但仍能被记录上的人员列识别。一线业务和大区经理须在销售人员管理中有所属区域，否则该员工排除。
- **渠道**：客户类别经 `channel.map` 映射为 1 经销商 / 2 工业终端 / 3 餐饮终端；skip 中的类别（如 电商客户、公司直营、其他）不进入 CRM。
- **客户区域**：底座没有客户区域，取负责人区域。负责人可以是大区经理等非一线人员（不能是应用工程师）。
- **跟进类型**：商机记录没有类型列，由客户渠道推导：经销商 → 1 经销商开发，终端 → 3 终端项目。age 由 阶段变更日期 推算；没有负责人时取客户负责人。商机停滞、失单不记录所处阶段，按 skip 不进入跟进列表。
- **寄样分组**：样品的 group 由申请日期推导为近 5 个月的月份序号；更早的样品按「早于寄样分析窗口」跳过（不计入排除比例）。
- **产品**：产品管理是 SKU 级，不是产品族；meta.products 即 SKU 名称。

**禁读守卫。** 映射加载时，任何列名（字段、记录子列、join、latestBy、季度列）命中 `成本|毛利|利润|红线|cost|profit|margin`（不分大小写）即启动失败。每次 records/search 都显式传 `field_names`，只请求映射中的列，所以 成本价、红线价、毛利、成本合计、样品成本、报价单成本引用列永远不会被读取。

**离线核对。** 上线前用 `node scripts/bitable-check.mjs --mapping <映射> --dump <目录> [--as-of YYYY-MM-DD]` 核对：目录中每个 tableId 一个 JSON 文件，内容是 records/search 的原始响应页。脚本走与生产相同的管线，只打印计数：各表读取/有效/排除行数、按映射跳过的原因、按 表·字段·原因 汇总的错误数、导出中从未出现的列名、各岗位人数、各渠道客户数、出库月汇总行数与覆盖月份、各类信号数、最大一线业务快照大小。映射无效、表读取失败、必需表没有有效行、或核心表（客户、期间指标）排除比例超过 `CRM_DATA_MAX_REJECT_RATIO`（服务会拒绝加载）时退出码为 1；其他表排除比例偏高只给提示。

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
| snapshot(principal) | 岗位快照，含 trends 和 signals；meta 另带 loadedAt、stale |
| matches(principal, query) | 矩阵分页，形状同 filterDemo 去掉 demo |
| customer(principal, id) | 浏览器 id → `{code, name, channel}`（code 为金蝶客户编码），越权或不存在为 null。用于流程预填 |
| task(principal, taskId) | 任务 id → `{id, caseId, customer（客户编码）, salesId}`，按所属跟进鉴权，否则 null |
| invalidate(event) / health() | 事件失效 / 健康状态（只含计数） |

## 写回路径

浏览器从不写数据。操作经 GET /crm/flow 由服务端鉴权并跳转到飞书表单或审批 → 源系统落库（飞书）或同步任务写入（金蝶 → 多维表格）→ 飞书事件调用 `invalidate(event)`，去抖（默认 5 秒）后失效 → 下一次读取反映源系统状态。打开表单不改变任何状态。

缓存：TTL 默认 300 秒（`CRM_DATA_TTL_SECONDS`），并发刷新合并；到期前约 30 秒加一次读取时长内（不超过 TTL 的四分之一）如有已登录员工的请求，后台提前刷新，请求本身不等待，返回的数据仍不超过 TTL（健康检查不触发；提前刷新失败只暂停下一次提前刷新，不推迟到期后的读取）；失败后 `CRM_DATA_RETRY_SECONDS`（默认 15）内不重试；在 TTL + 宽限期（`CRM_DATA_GRACE_SECONDS`，默认 900）内返回旧数据并标 stale，超过后 503，绝不回退到演示数据。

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
| sales.guide、price、interval、late | 试点底座没有价目表；补货间隔与逾期需要出库单日期序列，订单月汇总只给出最近订单日期（age） |
| sales.engineer、sponsor、targets、mainFamily | 客户基础资料表没有对应列 |
| portfolio prospectName、product、days | 商机记录没有潜在客户名称和关联产品列 |
| 样品 rdReply 信号 | 样品管理没有「等待研发」的起始日期列 |
| samples.engineerCode | 实际承接人员列待确认，示例省略映射 |
| samples.hours | 需要任务登记工时 |
| 矩阵 basis/question/next、branch | 演示由 demo/catalog.mjs 合成，生产须来自拜访或技术记录 |

## 来源是否存在（meta.has）

试点底座只提供模型的一部分。某个来源整个不存在时，靠它计算的页面、菜单、面板和卡片不显示，不显示零、空白或点不进去的菜单。是否存在由服务端按整个数据集判定（`server/data/presence.mjs`），随 `meta.has` 下发；只有固定名称的布尔值，不含计数、编码和单元格内容。前端只读这个判定（`src/presence.js`），不从空数组推断：「我名下今天没有」照常显示，「来源不存在」才不显示。演示快照不带 `meta.has`，等同于全部存在。

| 名称 | 为 true 的条件 | 为 false 时不显示 |
| --- | --- | --- |
| shipments | 有出库（或订单汇总）月汇总行 | — |
| caseTasks | 有跟进任务 | 待办事项菜单、首页「今天要办」 |
| customerTasks | 有客户级下一步 | —（待办页能列出客户级下一步时，可作为待办来源） |
| catalog | 有成品关联 | 「成品 × 我方产品」入口 |
| families、customerTargets | 有产品族明细；客户有月、季目标 | 经营分析的交叉销售；两者都有才显示增长分析 |
| dealerPlans、terminalUsage | 有经销商经营计划；终端存量跟进带用量 | 经营分析的覆盖区域／应用场景；终端看板的用量卡片和面板、首页「存量异常」 |
| dealerStock | 经销商存量跟进带库存或动销 | 经销商看板的库存卡片和面板、首页「存量异常」和「应补未补」 |
| price | 客户指标同时有指导价和成交价 | 价格实现率、价格执行清单、详情中的三行价格 |
| interval | 客户指标有补货间隔和晚于惯例天数 | 「补货偏晚客户」卡片 |
| trends | 有逐日趋势点 | 趋势面板 |
| dealerDev、projects | 有经销商开发、终端项目 | 新商开发、商机漏斗菜单及对应的转化卡片 |
| stageDays、production | 跟进带阶段停留天数、首次量产日期 | 业务员「本月新增」卡片 |
| samples、sampleHours、sampleOrders | 有试样；试样带工时；试样带首单与复购出库 | 工时卡片、工时面板和工时行；新品商业化菜单 |

本机制只决定显示与否，不生成任何「请补充」类待办（约束 9）。范围和策略开关不变：`meta.has` 对四个岗位相同，它描述数据集，不描述某个人的客户。

## 飞书事实核对

已按 open.feishu.cn「查询记录」与「多维表格记录数据结构」核对：分页上限 500、`has_more`/`page_token`；`user_id_type` 默认 open_id；文本为 `[{type,text}]`，数字为 number，单选为字符串，多选为字符串数组，日期为毫秒时间戳，复选框为布尔，人员为 `[{id,name,…}]`，超链接为 `{link,text}`，关联为 `{link_record_ids}`，公式与查找引用为 `{type,value:[…]}`；字段名错误码 1254045、table_id 不存在 1254041 等。

未核实（按保守方式处理）：空单元格与未勾选复选框是否从 fields 中省略（按省略处理，已映射的复选框缺失视为未勾选）；日期字段按租户时区零点存储（映射文件 `timezone`，默认 Asia/Shanghai）；旧版关联字段返回 `[{record_ids}]`（两种形态都接受）。列表字段可用多选或逗号分隔文本；单行设置中的 features、signals 子字段映射到同一行的各列。
