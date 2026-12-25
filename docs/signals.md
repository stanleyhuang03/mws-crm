# 系统信号规则（signals）

代码：`server/data/signals.mjs`　测试：`tests/server-signals.test.mjs`　类型：`Signal`（`server/types.mjs`）

## 原则

- 信号是“系统先给”：告诉业务员**今天联系谁、为什么**，附带数字和来源，业务员不用录入任何东西。
- **只用系统记录**：金蝶出库（`dataset.shipments`，客户 × 产品 × 月）和飞书审批 / 样品记录上的案例日期。
- **从不读取**：业务员自报的库存、动销、用量（`engagements.stock/sold/usage/norm/transit…`）、
  预计算指标（`customerMetrics.*`、`sales.late/interval/age`），也不调用任何模型。测试用 NaN/垃圾值
  污染这些字段，断言输出不变。
- 历史不够就**不出信号**，绝不猜。
- 纯函数、确定性：同一输入输出完全相同；`id = kind + ":" + caseId ?? salesId`；排序为
  严重度降序 → salesId 升序 → 规则类型 → caseId。

## 入口与输入

`computeSignals({ dataset, viewmodel, asOf, policy })` → `Signal[]`

| 参数 | 用到的字段 | 来源 |
| --- | --- | --- |
| `dataset.shipments[]` | `customerCode, productCode, month(YYYY-MM), amount(千元), orders, lastOrderDate` | 金蝶出库（T−1 同步） |
| `dataset.customers[]` | `code, name, channel`（1 经销商 / 2 工业终端 / 3 餐饮终端） | 主数据 |
| `dataset.staff[]` | `code, engineer` | 主数据 |
| `dataset.engagements[]` | `code, type, customerCode, stage, assignee, done` + 日期字段（见规则 3、4） | 飞书审批 |
| `dataset.samples[]` | `code, customerCode, done, won` + 日期字段 | 样品记录 |
| `viewmodel.sales / portfolio / samples` | `id`（有 `code` 时按 code 对应，否则按 code 排序位置对应并核对客户名） | `buildViewModel()` |
| `policy` | 主数据 `policy`：`keyAccountWan` 与 `signals.*` | `demo/masterdata.json` |

对不上视图模型的客户或案例一律不出信号；`asOf` 之后的出库行、无效月份/日期的行被忽略。

## 阈值（主数据 `policy.signals`，缺省值见代码 `DEFAULT_SIGNAL_POLICY`）

| 键 | 缺省 | 含义 |
| --- | --- | --- |
| `keyAccountWan`（在 `policy` 顶层） | 100 | 上一自然年出库 ≥ 此值（万元）为重点客户 |
| `minOrdersForInterval` | 3 | 估算补货节奏所需的最少出库单数 |
| `lateRatio` | 1.5 | 到期线：未出库天数 > 节奏 × 此值才算到期（断崖 (a)、补货提醒起报、各页面的“到期/超期”同一口径） |
| `severeRatio` | 2 | 补货提醒超过节奏 × 此值为严重度 3“已严重超期” |
| `stockUpMinRatio` | 1.5 | 上一出库月的进货达到常规一单的此倍数才算备货；低于它按正常波动处理 |
| `stockUpCap` | 3 | 备货系数上限：到期线最多按此倍数放宽（1 = 关闭备货放宽） |
| `declinePct` | 20 | 月出库环比下降超过此百分比算一次下降 |
| `declineWindows` | 2 | 连续下降的月数 |
| `monthToDateFromDay` | 11 | 每月此日之前环比只比完整月；从此日起才把当月按天数折算后计入 |
| `sampleStallDays` | 14 | 案例在同一阶段停留天数上限 |
| `rdReplyDays` | 7 | 等待研发答复天数上限 |
| `dealerMinAnnualWan` | 5 | 经销商近 12 个月出库低于此值（万元）不发补货卡 |

代码常量：前 80% 营收覆盖率 `TOP_REVENUE_SHARE`，节奏估算用最近 13 个有出库月份 `CADENCE_MONTHS`。

## 公共计算

- **索引**：出库行只遍历一次，按客户 → 月份聚合（金额、单数、最后出库日、品种集合）。总复杂度 O(出库行数)；
  15 万行 × 1,400 客户约 90 ms，测试上限 1,500 ms。
- **补货节奏（中位间隔）**：取最近 13 个有出库的月份；相邻两月最后出库日之差，按后一个月的单数 n
  均分成 n 个间隔，对全部间隔取加权中位数，下限 3 天（`MIN_INTERVAL_DAYS`）。总单数 < `minOrdersForInterval`
  或不足两个出库月 → 无节奏。
- **月单数 = 该月各产品行 `orders` 的最大值**（不是求和）：一次送货通常含多个产品，会在多行重复计单。
  这是月度聚合的局限：取最大值是“不同送货次数”的下限，月内同时有多次分品种送货时会低估。
- **未出库天数** = asOf − 最近一次出库日（UTC 日历日，含闰年、跨年）。
- **本月折算（月度）**：当月金额 × 当月天数 ÷ asOf 日（如 12 月 15 日：× 31/15），原因里注明“本月按 15/31 天折算”。
- **滚动季度窗口**：截至 asOf 的 3 个月 = M[t] + M[t−1] + M[t−2] + (1 − d/当月天数)·M[t−3]（月内按均匀分布）；
  更早的窗口整体前移 3 个月，并只取结束月的 d/当月天数。不放大当月，月初也不抖。

## 规则 1 `cliff` 重点客户断崖雷达（严重度 2–3，流程“拜访记录”）

- 目的：公司最大的风险是大客户/大经销商突然流失，要在第一张单没来时就发现。
- 监控范围：上一自然年出库 ≥ `keyAccountWan` 万元，**或** 近 12 个月（含本月）出库额从高到低累计到总额 80% 的客户。
- 触发（任一）：
  - (a) 未出库天数 > `lateRatio` × 中位间隔（无节奏则不判断）；
  - (b) 最近 `declineWindows` 个月每月环比都下降超过 `declinePct`%（本月折算；前一月为 0 则不判断）；
  - (b2) 季度：最近两个滚动季度窗口都比再前一个窗口低 `declinePct`% 以上（台阶式下滑持续两个季度，或持续下滑）；
  - (c) 常购品种流失：某产品在前 3 个月（t−5..t−3）中至少 2 个月有出库、近 3 个月（t−2..t）完全没有，且品种数下降。
- 严重度 3：触发 ≥ 2 项，或重点客户触发 (a)；否则 2。
- 业务员看到：`重点客户（去年出库 120 万元）：惯常 21 天补货，已 38 天未出库；近 2 个月出库环比 −34%、−27%。`
  季度示例：`近两个季度出库 382.7、433.8 万元，较再前一季度 570.7 万元 −33%、−24%`
  行动：今天联系决策人，确认停单/减量原因并约定下一单。

## 规则 2 `replenish` 经销商补货提醒（严重度 2–3，流程“拜访记录”）

- 目的：经销商补货到期时提醒。到期线只有一个定义：未出库天数 > 中位间隔 × `lateRatio`，由
  `src/caseRules.js` 的 `overdueDays()` 实现，信号规则和所有页面（存量跟进、区域行动、应补未补、报表）都调用它。
  此前文档称信号与 caseRules“语义一致”并不属实：信号从 1.0 倍起报，页面用上游 `gap > 0` / `late > 0`。
- 范围：渠道 = 经销商，且近 12 个月出库 ≥ `dealerMinAnnualWan` 万元（长尾经销商不发拜访卡）。
- 触发：未出库天数 > 中位间隔 × `lateRatio`（到期线）为严重度 2；超过 `severeRatio` 倍为严重度 3，原因写“已严重超期”
  （不在断崖监控范围的中等经销商也不会漏掉）。到期线之前不出卡：健康经销商按定义有一半的周期会超过自己的中位间隔。
- 建议量 = 常规一单的金额（近 13 个有出库月份“月金额 ÷ 月单数”的加权中位数，万元），原因和行动中都标注“推算”。此前用的是月均额，把一个月的量当成了一单。只有金额，没有件数（出库行不含数量）。
- 同一客户若已有 `cliff`，不再出 `replenish`（一客一卡）。

## 规则 3 `sampleStall` 案例阶段停滞 → 负责业务（严重度 2；超过 2 倍阈值为 3）

- 范围：`engagements` 中 `type` 为 1（经销商开发）或 3（终端项目），未完成、`stage < 6`，负责人不是研发。
- 日期：依次取 `stageSince, stageEnteredAt, stageDate, updatedAt, lastUpdate` 中第一个有效日期
  （`STAGE_DATE_FIELDS`）。**都没有则不出信号**（不使用业务员维护的 `age`）。
- 触发：asOf − 阶段日期 > `sampleStallDays`。原因：`第 3 阶段已停留 15 天（阈值 14 天）。`

## 规则 4 `rdReply` 等待研发答复 → 研发（研发总监视角，严重度 2；超过 2 倍阈值为 3）

- 范围：未完成且未成交的 `samples` 行；以及负责人是研发（`staff.engineer`）的 `engagements` 行。
- 日期：`rdSince, rdRequestedAt, requestedAt`，再回退到规则 3 的字段（`RD_DATE_FIELDS`）。都没有 → 不出信号。
- 触发：asOf − 日期 > `rdReplyDays`。`Signal` 没有接收人字段，按 `kind` 分发：`rdReply` 给角色 3。

## 已知盲区

- **经销商采购 ≠ 终端销量**：出库只反映经销商进货；经销商自身库存高时，正常也会晚补货。
- **出库是 T−1**：当天的出库要第二天才看到；月初折算系数大，(b) 在月初更敏感。
- **月度聚合**：一个月多单时，月内间隔按均匀分布估算；真实间隔可能不均匀。
- **新客户没有历史**：不足 3 单不判断节奏，前一月为 0 不判断环比，因此新客户基本只会被 (c) 或不被覆盖。
- **退货冲减**：金额为净额，大额退货会表现为下降。
- **季节性**：环比未做季节调整；春节等月份可能误报，可调高 `declinePct` 或 `declineWindows`。
- **品种口径**：(c) 只看产品编码，不看金额占比；本月未结束时近 3 个月品种可能偏少。
- **合成数据基准**（`synthetic.mjs` seed 7，1,400 客户）：断崖 41 条（≈2.9%），补货 28 条；注入的停单大客户、
  严重超期经销商、两季度下滑客户均被捕获（见测试）。
- 案例规则依赖审批/样品记录写入阶段日期；没有该字段的数据源不会产生 `sampleStall` / `rdReply`。

## 如何新增一条规则

1. 在 `Signal.kind`（`server/types.mjs`）加新类型；在 `signals.mjs` 写 `export function 新规则(ctx, measures)`，
   只读取上文“输入”表中的系统记录字段，返回用 `signal({...})` 构造的数组；`reason` 必须带触发数字，`source` 写明系统和截至日期。
2. 加入 `RULES`、`KIND_ORDER` 和 `computeSignals()` 的合并列表；需要逐客户的量放进 `measure()`，保持 O(出库行数)。
3. 阈值放进主数据 `policy.signals` 并在 `DEFAULT_SIGNAL_POLICY` 写缺省值，更新本文件阈值表。
4. 测试：边界值触发/不触发、历史不足不触发、污染自报字段输出不变、性能测试仍通过。
