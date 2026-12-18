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
 * @property {Record<string,{url:string, kind:"form"|"approval"|"task"}>} flows
 * @property {string[]} flowHosts  hostnames allowed in flow URLs
 * @property {object} [demo]  simulation-only parameters; absent in staff mode unless needed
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
 * @property {(event: {type:string, [k:string]:unknown}) => void} invalidate  called by the Feishu event webhook
 * @property {() => Promise<{ok:boolean, source:string, asOf?:string, loadedAt?:string}>} health
 */

/**
 * Feishu OpenAPI client provided by the auth layer (server/feishu/client.mjs)
 * and injected into data sources that read Feishu.
 * @typedef {object} FeishuClient
 * @property {() => Promise<string>} tenantToken  cached tenant_access_token
 * @property {(appToken:string, tableId:string, opts?:{fieldNames?:string[], filter?:object, viewId?:string}) => AsyncIterable<{record_id:string, fields:Record<string,unknown>}>} bitableRecords
 *   iterates every page of POST bitable/v1/apps/:app/tables/:table/records/search
 * @property {(path:string, init?:{method?:string, query?:Record<string,string>, body?:unknown, userToken?:string}) => Promise<any>} request
 *   generic call; throws Error with .status/.code on non-zero Feishu code
 */
export {};
