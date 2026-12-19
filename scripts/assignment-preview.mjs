import {readFile,writeFile} from 'node:fs/promises';
import {scopeAssignments} from '../server/data/assignment-scope.mjs';
const identity={tenantKey:'mock',staffCode:'A',active:true};
const common={tenantKey:'mock',kind:'sample',status:'客户复测前',version:'第二版',due:'周三',milestone:'样品已交应用组',promisedDate:'周四答复',customerAction:'确认试用时间',applicationScenario:'复热后风味变淡',trialDate:'周三下午',acceptanceCriteria:'与客户确认的对照样盲评',sampleTask:'复核稳定性记录',testConditions:'按已确认的复热条件验证',assignees:{application:'A',rd:'A'}};
const items=[
 {...common,channel:3,id:'T-03',customerCode:'C3',projectCode:'P3',customerName:'青桥餐饮'},
 {...common,channel:2,id:'T-02',customerCode:'C2',projectCode:'P2',customerName:'海湾食品',status:'待确认条件',due:'周四',milestone:'待补工艺条件',promisedDate:'周五答复',customerAction:'确认客户产线条件',assignees:{}},
 {tenantKey:'mock',kind:'sale',id:'T-01',channel:1,customerCode:'C1',customerName:'远山商贸',due:'周五',status:'补货待核',customerAction:'约经销商核实库存'}
];
// All views are precomputed with synthetic grants. Never include this switcher in the employee app.
export function snapshots(){
 const base={...identity,from:1,until:10};
 const scopes=[1,2,3].map(channel=>({...base,channel,customerCode:'C'+channel,duty:'sales'}));
 for(const duty of ['application','rd']) scopes.push({...base,channel:3,projectCode:'P3',duty});
 return Array.from({length:32},(_,mask)=>scopeAssignments({identity,items,now:5,grants:scopes.filter((_,i)=>mask&(1<<i))}));
}
if(import.meta.main){
 const shell=await readFile(new URL('../demo/roles/assignment.html',import.meta.url),'utf8');
 await writeFile(process.argv[2]||'应用销售与打样协作.html',shell.replace('/*snapshots*/[]',()=>JSON.stringify(snapshots()).replaceAll('<','\\u003c')));
}
