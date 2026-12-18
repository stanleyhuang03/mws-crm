# 数据契约（服务端数据层）

服务端只读源系统，不建主表、不写主数据。金蝶是客户、物料、订单、出库的记录系统；飞书是审批、任务、表单、拜访记录（多维表格）的记录系统。第一阶段由同步任务把金蝶数据写入多维表格，服务端只读多维表格（`server/data/sources/bitable.mjs`）。直连金蝶的适配器不在本期范围，接缝是数据源接口 `{name, load()}`：返回与本文相同的规范化表，即可替换。

代码位置：`server/data/schema.mjs`（模型与校验）、`viewmodel.mjs`（规范化 → 前端视图模型）、`scope.mjs`（身份与岗位范围）、`service.mjs`（缓存与接口）。列映射示例见 `config/bitable-mapping.example.json`，运行时路径由 `CRM_BITABLE_MAPPING` 指定。

## 规范化表

来源列：金蝶 = 经同步任务写入多维表格的金蝶数据；多维表格 = 业务在飞书多维表格维护；审批 / 任务 = 飞书审批、飞书任务；计算 = 同步任务或服务端计算；模拟 = 演示规则，生产尚无来源（见末节）。

| 表 | 稳定键 | 字段 → 来源 | 刷新 | 可见岗位 | 视图模型 |
| --- | --- | --- | --- | --- | --- |
| settings（一行） | — | asOf 数据日期：计算（同步完成日）；keyAccountWan 年度计划门槛：多维表格 | 每次同步 | 全部 | meta.asOf、meta.periods（由 asOf 计算）、meta.policy |
| regions | 区域编码 | name：多维表格 | 变更时 | 全部 | meta.regions，r.area 为序号 |
| staff | 员工工号 | name、role、regionCode、active、engineer：多维表格（人事维护）；openId：飞书人员列；monthlyTarget（千元/月）：多维表格 | 变更时 | 名单全部可见；月度目标仅本人/本区/项目负责人 | meta.staff（role=0 且非工程师）、meta.engineers、meta.monthlyTargets；r.p 为序号 |
| products | 产品族编码 | name、need（应用方向）、reported（是否纳入经营分析）：多维表格，按金蝶物料组归并，不是 SKU | 变更时 | 全部 | meta.products（reported）、矩阵 solutions（全部）；r.product 为序号 |
| flows | 流程名 | url、kind（表单/审批/任务）：多维表格 | 变更时 | 全部 | meta.flows；域名须在 flowHosts（映射文件）内且为 https |
| customers | 金蝶客户编码 | name、channel、ownerCode、regionCode：金蝶；productCode 主销产品族、priorYearNetWan 上年净采购额（万元）、isNew：计算 | 每日 | 0 本人 / 1 本区 / 2 全部 / 3 无 | sales.id、client、ch、p、area、product、isNew、priorYearWan；portfolio.baseId |
| customerMetrics（每客户一行，缺失则客户排除） | 金蝶客户编码 | monthNow/quarterNow、monthPrior/quarterPrior（千元，本期与上年同期出库）、ageDays、intervalDays、lateDays：计算（金蝶出库）；guidePrice：金蝶价目表；price 成交均价：计算 | 每日 | 同 customers | now、old、age、interval、late、guide、price |
| customerTasks（每客户至多一行） | 金蝶客户编码 | reason、next、due、done、assignee（工号或「区域经理」「项目负责人」）：任务；priority、exec、impact：模拟 | 事件驱动 | 同 customers | reason、next、due、done、owner、priority、exec、impact。无行表示无待办：done=true、due=asOf |
| engagements | 跟进编号 | type（经销商存量/经销商开发/终端存量/终端项目）、stage、due、done、assignee、app、prospectName：多维表格 + 任务；cause：拜访记录；其余见末节 | 事件驱动 | 同 customers（按关联客户） | portfolio 全部字段，按 type 输出不同字段集 |
| samples | 试样编号 | customerCode、engineerCode、productCode、date、group、won、due、done、reason、next：飞书寄样审批与任务；days、hours：计算（任务工时）；impact：模拟 | 事件驱动 | 2、3 | samples 全部字段，rd 恒为 true |
| catalogLinks | 关联编号 | subject 下游主体、finishedProduct 成品、productCode、status、basis、question、next、source、branch：多维表格（拜访/技术记录） | 事件驱动 | 能看到该客户的岗位 | 矩阵 rows[].links[]；同一客户同一「主体+成品」合并为一行，行的 source 取编号最小的关联 |

校验规则：每个错误报告 `{table, key, field, reason}`，原因不含单元格内容。字段类型或必填不符、编码重复（全部排除）、引用不存在或已被排除的记录（客户负责人须为在册一线业务；经营类行只能引用 reported 产品）都会排除该行并计数，不做猜测或回填。同一 open_id 对应多人时停用这些人的登录但保留记录。settings 无效则整次加载失败；客户、指标、跟进、试样任一表排除率超过 `CRM_DATA_MAX_REJECT_RATIO`（默认 0.2）也视为加载失败，继续使用上一版数据。

稠密序号按稳定编码排序生成，同一份源数据得到同一套序号。id 区间互不重叠：sales 从 0，samples 从 max(100, 客户数)，portfolio 从 max(500, samples 起点+试样数)。序号只在一次快照内有效，服务端每次请求按工号重新计算岗位与序号。

## 岗位范围（服务端强制）

| 岗位 | sales / portfolio | samples | 矩阵 | 月度目标 |
| --- | --- | --- | --- | --- |
| 0 一线业务 | r.p = 本人 | 无 | 本人客户 | 仅本人 |
| 1 大区经理 | r.area = 本人区域（比演示严格，区域取自员工目录，不接受浏览器参数） | 无 | 本区客户 | 本区人员 |
| 2 项目负责人 | 全部 | 全部 | 全部客户 | 全部 |
| 3 研发总监 | 无 | 全部 | 无 | 无 |

身份按当前应用 open_id 匹配，租户须在 `FEISHU_TENANT_KEYS` 内；未登记、停用、无岗位（如工程师）一律拒绝。矩阵超出范围或编号不存在均返回 404。preview 恒为 false。销售响应只输出允许列表内的字段（`viewmodel.mjs` 的 *_FIELDS），成本、利润等列即使出现在源表也会被丢弃。

## 与演示数据的差异

| 项目 | 演示 | 服务端 |
| --- | --- | --- |
| meta.demo | 有 | 无（模拟参数不进入员工版） |
| meta.loadedAt、meta.stale | 无 | 有：数据加载时间；源系统故障且在宽限期内时 stale=true |
| meta.monthlyTargets | 全部 | 范围外为 null |
| 大区经理 | 可切换区域，看到全部行 | 只看本区 |
| portfolio.production 空字符串 | `""` | 空单元格，字段省略 |
| 矩阵响应 | 含 demo: true | 不含 |

## 写回路径

浏览器从不写数据。新增、变更、寄样、报价等操作打开 meta.flows 中已有的飞书表单或审批 → 源系统落库（飞书）或同步任务写入（金蝶 → 多维表格）→ 飞书事件回调调用 `invalidate(event)`，缓存在去抖窗口（默认 5 秒）后失效 → 下一次读取反映源系统状态。打开表单本身不改变任何状态。

缓存：TTL 默认 300 秒（`CRM_DATA_TTL_SECONDS`），并发刷新合并为一次；刷新失败后 `CRM_DATA_RETRY_SECONDS`（默认 15）内不重试；失败时在 TTL + 宽限期（`CRM_DATA_GRACE_SECONDS`，默认 900）内返回旧数据并标 stale，超过后返回 503，绝不回退到演示数据。`health()` 只报告来源、asOf、加载时间、行数和各表排除数。

## 已知缺口：仅有模拟规则的字段

以下字段界面会读取，但目前没有源系统能提供真实值。接入时只能由业务确认口径后建表，或在界面中隐藏；不得用演示规则生成后冒充真实数据。

| 位置 | 字段 | 说明 |
| --- | --- | --- |
| sales | impact、priority、exec | 预计影响与优先级是演示评分规则 |
| sales | reason、next 的自动文案 | 生产应为任务原文；自动生成的「补货晚于惯例」等属于规则 |
| portfolio 经销商存量 | norm、sold、stock、transit、gap、elapsed | 经销商库存与动销需经销商填报表单，金蝶只有我方出库 |
| portfolio 通用 | base、usage、launch、stores、cause、impact | 终端用量、门店数、上市天数无系统来源 |
| portfolio 终端项目 | incrementWan、supportDays、amount、days | 预计增量与支持天数是估算 |
| samples | hours、impact、won 的判定 | 工时需任务记录工时，转化需与金蝶首单关联 |
| 矩阵 | basis、question、next 文案，branch 与采购路径情景 | 演示由 demo/catalog.mjs 合成；生产必须来自拜访或技术记录 |
| 界面常量（meta.demo 与 src 内常量） | cities、trades、dates、totals、prior、shares、flow，按 shares 拆分的客户目标，analytics 中的下游工厂名 | 纯演示参数，员工版需移除或改由数据服务提供 |

## 飞书事实核对

已按 open.feishu.cn「查询记录」与「多维表格记录数据结构」核对：分页上限 500、`has_more`/`page_token`；`user_id_type` 默认 open_id；文本返回 `[{type,text}]`，数字为 number，单选为字符串，多选为字符串数组，日期为毫秒时间戳，复选框为布尔，人员为 `[{id,name,…}]`，超链接为 `{link,text}`，单向/双向关联为 `{link_record_ids}`，公式与查找引用为 `{type,value:[…]}`，自动编号为字符串；字段名错误码 1254045、table_id 不存在 1254041 等。

未核实（按保守方式处理）：空单元格与未勾选复选框是否从 fields 中省略（按省略处理，已映射的复选框缺失视为未勾选）；日期字段按租户时区零点存储（映射文件 `timezone`，默认 Asia/Shanghai）；旧版关联字段返回 `[{record_ids}]`（两种形态均接受）。
