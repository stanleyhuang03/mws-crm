# CRM demo fields

`derive(data, meta)` copies the fixtures and adds the fields below before role
filtering. Production snapshots can supply them directly. The browser receives
no simulation parameters. Missing fields mean unavailable data. An empty task
list means the source reported no tasks.

Rows retain their original `id`. A portfolio row links to a sales row through
`baseId`. Nested records inherit their parent's visibility. In the tables,
`q` indexes `meta.periods` (month, quarter) and `j` indexes the product families
in the purchase matrix. View names correspond to files under `src/views/`.
Amounts in 千元 use the same scale as `sales.now` and `sales.old`.

## Orders, growth and trends

| Row type | Field | Meaning | Unit | Production source | Views |
| --- | --- | --- | --- | --- | --- |
| sales | `engineer`, `sponsor` | Assigned application engineer and management sponsor | name or null | 人工维护主数据 | dealers, terminals, growth |
| sales | `targets[q]`, `annualTarget` | Customer target for the period and full year | 千元 | 人工维护主数据 | dealers, terminals, growth, accounts |
| sales | `mainFamily` | Primary product family | family index | 人工维护主数据 | analytics |
| sales | `newFamily[j]` | Family classified as new for growth reporting | boolean | 人工维护主数据 | growth |
| sales | `firstPurchase[j]` | First purchase of this family by an existing customer | boolean | 计算（金蝶订单/出库历史） | analytics, growth |
| sales | `referringTeam[j]` | Team credited with the referral, null for no referral | name or null | 拜访记录多维表格 | growth |
| sales | `familyPeriods[q]` | Customer's family breakdown for the selected period | record | 计算 | analytics, growth |
| familyPeriods[q] | `now[j]`, `old[j]` | Orders by family this period and last year's comparable period | 千元 | 金蝶订单/出库 | analytics, growth |
| familyPeriods[q] | `opportunities[j]` | Assessment for one family and period | record | 拜访记录多维表格、金蝶订单/出库 | analytics, growth |
| opportunities[j] | `state`, `kind`, `app` | Purchase or verification status, growth type and application | text | 拜访记录多维表格、金蝶订单/出库 | analytics, growth |
| opportunities[j] | `evidence`, `action`, `owner` | Supporting observation, next step and contact | text | 拜访记录多维表格、飞书任务 | analytics, growth |
| snapshot | `trends[]` | One series per selectable set of sales rows | collection | 计算（金蝶订单/出库） | reports |
| trends[] | `salesIds[]` | Complete set of sales IDs covered by the series | sales IDs | 计算 | reports |
| trends[] | `periods[q][]` | Ordered daily or quarterly interval points | collection | 计算 | reports |
| periods[q][] | `offset` | Interval end day counted from the period start, starting at 1 | days | 计算 | reports |
| periods[q][] | `now`, `old` | Interval orders for current and prior-year periods, before accumulation | 千元 | 金蝶订单/出库 | reports |

The demo distributes the selected rows' actual fixture totals across intervals.
It rounds each scope separately to preserve the original chart values. A snapshot
includes a series only when all its sales IDs are visible. The UI matches the
exact set of IDs and adds the points for the cumulative chart.

## Dealer plans

| Row type | Field | Meaning | Unit | Production source | Views |
| --- | --- | --- | --- | --- | --- |
| sales | `downstream[]` | Dealer's end users and applications | collection | 拜访记录多维表格 | dealers |
| downstream[] | `factory`, `app`, `product` | End user, application and supplied product | text | 拜访记录多维表格 | dealers |
| downstream[] | `usage` | Reported monthly use or verification status | 千克/月 or text | 拜访记录多维表格 | dealers |
| downstream[] | `status`, `action` | Verification stage and follow-up | text | 拜访记录多维表格、飞书任务 | dealers |
| sales | `dealerPlan` | Channel plan for this dealer | record | 人工维护主数据 | accounts, dealers, analytics |
| dealerPlan | `area`, `market`, `focus` | Coverage area, market segment and expansion location | text | 人工维护主数据、拜访记录多维表格 | dealers, analytics |
| dealerPlan | `policy`, `reviewPartner` | Support policy and review counterpart | text | 人工维护主数据 | dealers |
| dealerPlan | `priorQuarterTotal`, `quarterlyOrders[]` | Last year's full comparable quarter and current-year quarterly orders | 千元 | 金蝶订单/出库 | dealers |
| dealerPlan | `activeOutlets`, `launchOutlets` | Active outlets and outlets stocked with the launch product | outlets | 拜访记录多维表格 | dealers |
| dealerPlan | `shopGoal`, `launchGoal` | Targets for active and newly stocked outlets | outlets | 人工维护主数据 | dealers |
| dealerPlan | `activeItems`, `restoredItems` | Items on sale and items with resumed purchases | SKUs | 金蝶订单/出库 | dealers |
| dealerPlan | `itemGoal`, `restoreGoal` | Active and restored item targets | SKUs | 人工维护主数据 | dealers |
| dealerPlan | `launchProduct` | Product being introduced | name | 人工维护主数据 | dealers |
| dealerPlan | `firstBuyers`, `repeatBuyers`, `thirdBuyers` | Outlets with at least one, two or three paid orders | outlets | 计算（金蝶订单/出库、拜访记录多维表格） | dealers |
| dealerPlan | `promotionBudget`, `promotionSpend` | Approved budget and spending | 千元 | 飞书审批 | dealers |
| dealerPlan | `visitFactory`, `visitAction` | Joint visit destination and objective | text | 飞书任务 | dealers |
| dealerPlan | `visitDue`, `coverageDue`, `reviewDue` | Deadlines for visit, coverage check and quarterly review | MM/DD | 飞书任务 | dealers |
| dealerPlan | `growth[]` | Growth breakdown by source | collection | 计算 | dealers |
| growth[] | `source`, `planned` | Growth source and planned increase | text, 千元 | 人工维护主数据 | dealers |
| growth[] | `credited` | Year-over-year change attributed to this source | 千元 | 计算（金蝶订单/出库） | dealers |
| growth[] | `action`, `due` | Next step and deadline | text, MM/DD | 飞书任务 | dealers |

## Terminal plans

| Row type | Field | Meaning | Unit | Production source | Views |
| --- | --- | --- | --- | --- | --- |
| sales | `terminalPlan` | End customer account plan | record | 人工维护主数据 | accounts, terminals |
| terminalPlan | `direction`, `focus` | Customer strategy and quarterly priority | text | 拜访记录多维表格 | terminals |
| terminalPlan | `categoryPurchasesWan` | Customer's comparable category purchases across suppliers | 万元 or null | 拜访记录多维表格 | terminals |
| terminalPlan | `hypothesis`, `risk`, `proposal` | Possible application, risk question and proposed joint project | text | 拜访记录多维表格 | terminals |
| terminalPlan | `contacts[]` | Customer relationship map | collection | 拜访记录多维表格 | terminals |
| contacts[] | `role`, `topic`, `liaison`, `status` | Customer role, concern, internal contact and engagement status | text | 拜访记录多维表格 | terminals |
| terminalPlan | `milestones[]` | Annual action plan | collection | 飞书任务 | terminals |
| milestones[] | `action`, `owner`, `status`, `due` | Task, assignee, progress and deadline | text, MM-DD | 飞书任务 | terminals |

## Portfolio, tasks and samples

| Row type | Field | Meaning | Unit | Production source | Views |
| --- | --- | --- | --- | --- | --- |
| portfolio | `shortName` | Client monogram | text | 计算（人工维护主数据） | inbox |
| portfolio, new dealer | `coverageArea` | Proposed territory | text | 拜访记录多维表格 | reports |
| portfolio, existing dealer | `dealerBet` | Verified growth opportunity linked to the inventory case | record or null | 拜访记录多维表格 | accounts, dealers, today, reports |
| dealerBet | `name`, `proof` | Opportunity and validation evidence | text | 拜访记录多维表格 | accounts, dealers, today, reports |
| dealerBet | `gain`, `days` | Estimated annual increase and support effort | 万元, person-days | 拜访记录多维表格 | accounts, today, reports |
| dealerBet | `next`, `due` | Follow-up and deadline | text, MM/DD | 飞书任务 | accounts, dealers, today, reports |
| portfolio, terminal project | `growth`, `source`, `proposer` | Growth type, origin and initiator | text | 拜访记录多维表格 | terminals |
| portfolio, terminal project | `proactive`, `adopted` | Internal proposal and customer acceptance flags | boolean | 拜访记录多维表格 | terminals |
| portfolio, terminal project | `failure` | Previous rejection reason, empty string if none recorded | text | 拜访记录多维表格 | terminals |
| portfolio, terminal project | `amount` | Estimated annual purchases, preserved where already supplied | 万元 | 拜访记录多维表格 | terminals |
| portfolio, terminal project | `followUpFlow` | Workflow for the next step | name | 飞书任务、飞书审批 | terminals |
| portfolio | `tasks[]` | Inbox items attached to this case | collection | 飞书任务、飞书审批 | inbox, today, reports |
| tasks[] | `id` | Stable task ID, same as the case ID for its primary task | ID | 飞书任务、飞书审批 | inbox, today, reports |
| tasks[] | `bucket` | 0 awaiting me, 1 waiting for others, 2 attention needed | enum | 飞书任务、飞书审批 | inbox, today, reports |
| tasks[] | `title`, `assignee`, `flow`, `next` | Current step, responsible party, workflow and action | text | 飞书任务、飞书审批 | inbox, today, reports |
| tasks[] | `due` | Due or expected response date | YYYY-MM-DD | 飞书任务、飞书审批 | inbox, today |
| samples | `sampleNumber` | Sample reference | ID | 拜访记录多维表格 | reports |
| samples | `focusCategory` | R&D follow-up category | text | 飞书任务 | reports |
| samples | `firstOrderDate`, `repeatOrderDate` | First order and first repeat through the reporting date | YYYY-MM-DD or null | 金蝶订单/出库 | commercial |
| samples | `firstShipment`, `repeatShipment` | Shipment value for first and repeat orders | 千元 | 金蝶订单/出库 | commercial |

## Signals and missing inventory

The demo build calls `computeSignals` once on the derived data with master
data when `server/data/signals.mjs` is available. Otherwise it emits an empty
`signals` array. Sales views match `signals[].salesId` to the visible sales
rows. R&D receives only `rdReply` prompts and can match `caseId` to a sample.
The rep view orders prompts by descending severity, then by the earliest
available deadline (signal, case, customer).

Missing stock, transit or shipments leave coverage unavailable. They do not
generate an inventory task. A reported zero is distinct from a missing value.

## Demo shipments

`demo/shipments.mjs` `demoShipments(data, meta)` writes 36 months of fictional
金蝶出库 rows (`Shipment`, one product per customer = the row's `product`). The
build (`scripts/build.mjs` `demoSignals`) validates the fixture tables, builds
the view-model and passes these rows to `computeSignals` only, with
`asOf = meta.asOf` and `policy = meta.policy`. They do not go through
`deriveFromShipments`, so `now`, `old` and `priorYearWan` on screen stay the
fixture values.

`computeLanding` (`server/data/forecast.mjs`) reads the same rows after
`withOrdersTaken()`, so the demo's 本月落点, its order list and its track record
come from the production engine. The demo screens count orders taken this month
(`now[0]`) while these rows are shipments, and most of this month's orders have
not shipped; an engine that only sees shipments would wait for orders the page
already counts and add them twice. `withOrdersTaken()` therefore gives every
customer with orders this month and no shipment this month that order as this
month's row (amount `now[0]`, dated on the customer's usual day when it has
passed, otherwise within the last few days). The prompts keep reading
`demoShipments()` unchanged. Known leftover: `now[0]` and `age` in the fixtures
were written independently (79 of 80 customers have orders this month, 72 of
them without a shipment this month), so after this step few
orders remain to come and the demo landing sits well below target.

Shapes, per sales row: a shipment every `interval` days, the last one `age`
days before `asOf`. Before the current quarter the orders follow `PUNCTUALITY`
(invented): 58 % on the day, 20 % late by 10–40 % of an interval, 10 % late by
50–100 %, 8 % missed, 4 % early; a month left without a shipment is made up by
the next order. The pattern is fixed per customer and order, and chosen so that
the demo prompts are exactly what they were with a perfectly regular history.
Without late and missed orders 本月落点 reads an order one day overdue as lost;
with late orders that always arrive it reads every overdue order as certain.
The current quarter stays regular;
last calendar year sums to `priorYearWan`; the current
quarter sums to `now[1]` and the current month holds `now[0]` only if a
shipment falls in it. Dealers with `age` in (1, 1.5] × `interval` get a
`replenish` prompt (the fixture rows whose reason is 补货晚于惯例). Rows listed in
`DECLINING` ship less in the quarter's second month than its first, which the
cliff radar reads as two falling months. Change scenarios there, never the rule
thresholds in `masterdata.json`.
