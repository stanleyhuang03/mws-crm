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
 * @property {{keyAccountWan:number}} policy
 * @property {Record<string,{kind:"form"|"approval"|"task", url?:string, via?:"server"}>} flows
 *   via:"server" (staff): the browser links to GET /crm/flow?name=…&customer=…; the server authorises,
 *   issues a one-time crm_ref and redirects to the prefilled Feishu form. url (static): direct link.
 * @property {string[]} flowHosts  hostnames allowed in direct flow URLs
 * @property {Features} features  policy gates; a gated field is REMOVED server-side when its gate is off
 * @property {{priorYear:boolean, baseline?:"prorated"}} dataQuality  priorYear=false: no prior-year baseline exists, show 无基期 instead of a year-over-year figure.
 *   baseline="prorated" (set when figures are derived from shipments, server/data/shipments.mjs): month/quarter are
 *   to-date, and the prior-year month matching the current partial month counts by days elapsed / days in that month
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
 * @property {string} source     e.g. "金蝶出库 · 截至 2026-12-15"
 * @property {string} action     the suggested next step
 * @property {string} [flow]     flow name to open (key of meta.flows)
 */

/**
 * 本月落点 for the principal's scope (server/data/forecast.mjs, docs/forecast.md).
 * Computed from shipments only; amounts in 千元. A front-line rep receives only
 * month, monthEnd, asOf and orders[{salesId, due, late, every, size}].
 * @typedef {object} Landing
 * @property {string} month       "YYYY-MM"
 * @property {string} monthEnd    last day of the month
 * @property {string} asOf        data date the forecast was made on
 * @property {"ready"|"short"|"sparse"|"festival"} state  anything but "ready": no landing number is shown
 * @property {string|null} festival  the festival that cannot be judged, when state is "festival"
 * @property {number} months      complete months of shipment history
 * @property {number} needed      complete months needed before a number is shown
 * @property {number} maxErrorPct track record worse than this hides the number for a scope
 * @property {number} minTrack    judged months a scope needs for a number, and for the rhythm method to replace "copy last month"
 * @property {number[]} seasonPct festival adjustment of the rest of the month per channel (1, 2, 3), in %
 * @property {string[]} replays   past months replayed for the track record
 * @property {boolean[]} judged   false: that replayed month could not have been shown and is not counted
 * @property {{salesId:number, due:string, late:number, every:number, size:number, chance?:number, amount?:number, expected?:number}[]} orders
 *   only orders whose usual date is inside the month; due = usual next order date; late = asOf − due in days; every = usual interval; size = usual order;
 *   chance, amount, expected (= chance × amount) only in state "ready"
 * @property {{area:number, p:number, ch:number, forecast:number[], actual:number[], last:number[], prev:number, short:number, shortRecent:number, expected:number, early:number}[]} cells
 *   per region × owner × channel: replayed months (month-start forecast by reorder rhythm, actual, month before),
 *   last month's actual, customers left out for lack of history and their recent monthly average,
 *   expected for this month by reorder rhythm, and the part of it from customers whose usual date is next month.
 *   The browser picks per channel group between the rhythm figure and "copy last month" by these records.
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
 * @property {Landing} [landing]  本月落点 for the principal's scope; absent for R&D and without shipments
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
