// Check wiring without disclosing credentials, names, endpoint or bill rows.
import { readKingdeeMapping, withKingdee } from '../server/kingdee/source.mjs';
import { createFeishuClient } from '../server/feishu/client.mjs';
import { createBitableSource, readMapping } from '../server/data/sources/bitable.mjs';
import { assemble } from '../server/data/service.mjs';
const env=process.env;
try{
  if(!env.CRM_KINGDEE_MAPPING)throw Error('missing_mapping')
  const map=await readKingdeeMapping(env.CRM_KINGDEE_MAPPING)
  const enabled=['customers','products','shipments'].filter(k=>map[k]?.enabled)
  console.log(JSON.stringify({stage:'mapping',enabled}))
  if(process.argv.includes('--live')){
    const keys=['FEISHU_APP_ID','FEISHU_APP_SECRET','CRM_BITABLE_MAPPING','KINGDEE_BASE_URL','KINGDEE_ACCT_ID','KINGDEE_USERNAME','KINGDEE_PASSWORD']
    const missing=keys.filter(k=>!env[k])
    if(missing.length){console.error(JSON.stringify({missing}));throw Error('missing_credentials')}
    const feishu=createFeishuClient({appId:env.FEISHU_APP_ID,appSecret:env.FEISHU_APP_SECRET,apiBase:'https://open.feishu.cn',accountsBase:'https://accounts.feishu.cn'})
    const base=createBitableSource({feishu,mapping:await readMapping(env.CRM_BITABLE_MAPPING,{externalShipments:map.shipments?.enabled===true}),asOf:env.CRM_AS_OF||undefined})
    const raw=await (await withKingdee(base,env)).load()
    const {report}=assemble(raw)
    console.log(JSON.stringify({stage:'reconciliation',kingdee:raw.stats.kingdee,excluded:Object.fromEntries(Object.entries(report.counts).map(([k,v])=>[k,v.excluded])),fatal:report.fatal,errors:report.errors.length}))
    if(report.fatal||report.errors.length)process.exitCode=1
  }
}catch(error){
  const reason=['missing_mapping','missing_credentials'].includes(error.message)?error.message:error.name==='KingdeeError'?error.code:'source_error'
  console.error(JSON.stringify({ok:false,reason}));process.exitCode=1
}
