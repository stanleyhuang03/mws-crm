// Shared contracts between the HTTP/auth layer (server/*.mjs, server/feishu/)
// and the data layer (server/data/). JSDoc only; nothing is exported at runtime.
// Both layers are wired together in server/main.mjs.

/**
 * Verified Feishu identity, produced by the auth layer after the OAuth code
 * exchange. Never taken from the browser.
 * @typedef {object} Identity
 * @property {string} openId     open_id of the user for THIS app
 * @property {string} [unionId]
 * @property {string} [userId]   tenant user_id when the scope allows it
 * @property {string} tenantKey
 * @property {string} [name]
 */

/**
 * Who the identity is inside the CRM, resolved by the data layer from the
 * staff directory (master data). `null` means "not a CRM user": deny.
 * @typedef {object} Principal
 * @property {string} staffCode  stable staff code from master data
 * @property {0|1|2|3} role      0 一线业务, 1 大区经理, 2 项目负责人, 3 研发总监
 * @property {number} person     dense index into meta.staff (role 0), else 0
 * @property {number} region     dense index into meta.regions
 * @property {string} name
 */

/**
 * Master data delivered to the browser inside every snapshot as `meta`.
 * See demo/masterdata.json for the demo instance. Arrays are dense: view-model
 * rows reference them by index (r.p -> staff, r.product -> products,
 * r.area -> regions, r.ch -> channels). The server maps stable codes to these
 * indexes; the browser never sees source-system codes it does not need.
 * @typedef {object} Meta
 * @property {string} asOf  data date, YYYY-MM-DD
 * @property {string[]} roles
 * @property {string[]} staff
 * @property {string[]} regions
 * @property {string[]} products
 * @property {string[]} channels
 * @property {string[]} engineers
 * @property {number[]} monthlyTargets  千元/月, indexed like staff
 * @property {{label:string, elapsed:number, days:number}[]} periods  [month, quarter]
 * @property {string[]} families  product family names, in the order of every per-family array (by family code)
 * @property {{keyAccountWan:number, signals:Record<string,number>}} policy  signals: resolved thresholds
 *   (docs/signals.md); pages read signals.lateRatio for the one due line (src/caseRules.js overdueDays)
 * @property {Record<string,{kind:"form"|"approval"|"task", url?:string, via?:"server"}>} flows
 *   via:"server" (staff): the browser links to GET /crm/flow?name=…&customer=…; the server authorises,
 *   issues a one-time crm_ref and redirects to the prefilled Feishu form. url (static): direct link.
 * @property {"orders"|"net-shipments"} [amountBasis]  what the amounts are: sales orders by order date, or Kingdee outbound net of returns. Absent: undeclared (demo, aggregate table). Labels and signal wording follow it.
 * @property {string[]} flowHosts  hostnames allowed in direct flow URLs
 * @property {Features} features  policy gates; a gated field is REMOVED server-side when its gate is off
 * @property {{priorYear:boolean, priorYearQuarter?:boolean, priorCalendarYear?:boolean, historyFrom?:string, baseline?:"prorated", unassigned?:number, dropped?:Record<string,number>, partial?:true}} dataQuality
 *   priorYear=false: history does not reach the same month last year, show 无基期 instead of a month year-over-year figure.
 *   priorYearQuarter=false: history does not cover the whole same quarter last year (无基期 for quarter comparisons).
 *   priorCalendarYear=false: history does not cover the whole prior calendar year (上年净额, 大客户, 本年新增 are unknown).
 *   The last two exist only on the shipment-derived path; when absent they follow priorYear. historyFrom: earliest shipment month "YYYY-MM".
 *   unassigned: customers kept without an owner among those the principal can see (roles 1 and 2); dropped: excluded rows per unguarded table (role 2 only);
 *   partial: some opportunity or sample rows this role's lists draw on were dropped (every role, no count).
 *   baseline="prorated" (set when figures are derived from shipments, server/data/shipments.mjs): month/quarter are
 *   to-date, and the prior-year month matching the current partial month counts by days elapsed / days in that month
 * @property {Record<string,boolean>} [has]  staff only: which optional sources the dataset really contains
 *   (server/data/presence.mjs). false: the page, menu, panel or tile fed by that source renders nothing.
 *   Absent (the demo): everything is present
 * @property {string} [loadedAt]  staff only: when the server last read the sources
 * @property {boolean} [stale]    staff only: sources unreachable, serving the last good read
 */

/**
 * Policy gates. Each one hides data that sales reps only disclose in exchange
 * for a written company policy (see docs/product-principles.md). Demo: all on.
 * Staff default: all off until management turns one on in master data.
 * @typedef {object} Features
 * @property {boolean} downstreamNames   dealer's end-customer names (sales.downstream[].factory, matrix subject)
 * @property {boolean} keyContacts       terminalPlan.contacts
 * @property {boolean} walletShare       terminalPlan.categoryPurchasesWan and derived share
 * @property {boolean} customerStrategy  terminalPlan.direction/focus/proposal/milestones
 * @property {boolean} betRanking        estimated increment ÷ person-days ranking (dealerBet.gain/days, incrementWan, supportDays)
 */

/**
 * One normalized shipment aggregate: customer × product × calendar month,
 * net of returns, tax excluded. Source of record: 金蝶出库. This is the ONLY
 * input for order amounts, year-over-year, customer grading and cliff signals.
 * @typedef {object} Shipment
 * @property {string} customerCode
 * @property {string} productCode
 * @property {string} month          "YYYY-MM"
 * @property {number} amount         千元
 * @property {number} orders         number of shipment documents in the month
 * @property {string} lastOrderDate  "YYYY-MM-DD", latest shipment date within the month
 */

/**
 * A system-generated prompt for the rep, computed by deterministic rules from
 * source-system data only (never from rep self-reporting, never by a model).
 * @typedef {object} Signal
 * @property {string} id         stable: kind + ":" + subject id
 * @property {"cliff"|"replenish"|"sampleStall"|"rdReply"} kind
 * @property {number} salesId    the sales row (customer) it concerns
 * @property {number} [caseId]   the portfolio/sample row, when it concerns one
 * @property {1|2|3} severity    3 = act today
 * @property {string} reason     one sentence, with the numbers that triggered it
 * @property {string} source     e.g. "金蝶出库 · 数据截至 2026-12-14" (the date the data runs to, not today)
 * @property {string} action     the suggested next step (pages may replace it for a replenish card when the
 *                               dealer's own stock case reports an overhang: src/caseRules.js signalAction)
 * @property {string} [flow]     flow name to open (key of meta.flows)
 */

/**
 * The response of GET /crm/state (same shape as the demo role-N.json files).
 * @typedef {object} Snapshot
 * @property {0|1|2|3} role
 * @property {number} person
 * @property {number} region
 * @property {boolean} preview   always false for staff
 * @property {object[]} sales     customer × period rows (see docs/data-contract.md)
 * @property {object[]} portfolio engagement rows
 * @property {object[]} samples   sample/trial rows
 * @property {object[]} [trends]  order trend series (see demo/DERIVED.md)
 * @property {Signal[]} [signals] rule-based prompts for the principal's scope
 * @property {Meta} meta
 */

/**
 * Data layer facade used by the HTTP layer. Errors carry `.status`
 * (403 forbidden, 404 not found, 503 source unavailable) and a safe `.message`.
 * @typedef {object} DataService
 * @property {(identity: Identity) => Promise<Principal|null>} principal
 * @property {(principal: Principal) => Promise<Snapshot>} snapshot
 * @property {(principal: Principal, query: {customer:string, status:string, product:string, page:number}) => Promise<object>} matches
 *   same shape as src/catalog/matches.js filterDemo(): {customer, channel, solutions, rows, total, offset}; 5 rows per page; re-authorises the customer id on every call
 * @property {(principal: Principal, id: string) => Promise<{code:string, name:string, channel:number}|null>} customer
 *   re-authorises like matches(); code is the stable source-system customer code (金蝶客户编码)
 * @property {(principal: Principal, taskId: string) => Promise<{id:string, caseId:number, customer:string, salesId:number}|null>} task
 * @property {(event: {type:string, [k:string]:unknown}) => void} invalidate  called by the Feishu event webhook
 * @property {() => Promise<{ok:boolean, source:string, asOf?:string, loadedAt?:string}>} health
 */

/**
 * Feishu OpenAPI client provided by the auth layer (server/feishu/client.mjs)
 * and injected into data sources that read Feishu.
 * @typedef {object} FeishuClient
 * @property {() => Promise<string>} tenantToken  cached tenant_access_token
 * @property {(appToken:string, tableId:string, opts?:{fieldNames?:string[], filter?:object, viewId?:string, automaticFields?:boolean}) => AsyncIterable<BitableRecord>} bitableRecords
 *   iterates every page of POST bitable/v1/apps/:app/tables/:table/records/search; automaticFields adds created_by/created_time
 * @property {(appToken:string, tableId:string, recordIds:string[]) => Promise<BitableRecord[]>} batchGetRecords
 *   POST records/batch_get, at most 100 ids (invalid ids dropped), always with created_by (open_id)/created_time
 * @property {(path:string, init?:{method?:string, query?:Record<string,string>, body?:unknown, userToken?:string}) => Promise<any>} request
 *   generic call; throws Error with .status/.code on non-zero Feishu code
 */

/**
 * One Bitable record as returned by FeishuClient.
 * @typedef {object} BitableRecord
 * @property {string} record_id
 * @property {Record<string,unknown>} fields
 * @property {{id:string}} [created_by]  open_id, only with automatic fields
 * @property {number} [created_time]     epoch ms, only with automatic fields
 */
export {};
