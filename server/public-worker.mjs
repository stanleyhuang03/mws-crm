// Public demo only. This module has no access to staff APIs or ERP secrets.
import {loadPublic,matchPage} from './public-demo.mjs'
const policy={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, noarchive','Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}
function response(data,status=200,mime='application/json',more={}){
 return new Response(typeof data==='string'||data===null?data:JSON.stringify(data),{status,headers:{...policy,'Content-Type':mime+'; charset=utf-8',...more}})
}
const codeFiles=new Set(['app.js','styles.css','matches.js','matches.css','intelligence.js'])
export async function servePublic(request,db,assets,bundle){
 const url=new URL(request.url),path=url.pathname.replace(/^\/crm\/?/,'').replace(/\/$/,'')
 const rev=bundle.revision
 try{
  if(request.method!=='GET')return response({error:'演示站仅供读取'},405,'application/json',{Allow:'GET'})
  if(codeFiles.has(path)){
    const h={'Cache-Control':url.searchParams.get('v')===rev?'public,max-age=31536000,immutable':'public,max-age=0,must-revalidate',ETag:'"'+rev+'-'+path+'"'}
    const css=path.endsWith('.css')
    const same=request.headers.get('if-none-match')===h.ETag
    return response(same?null:assets[path],same?304:200,css?'text/css':'text/javascript',h)
  }
  if(path==='health')return response({version:'0.3.0',revision:rev,database:!!db,feishu:false})
  if(path==='state'||path.startsWith('state/')||path.startsWith('staff')||path.startsWith('auth/')||path==='login'||path==='callback')return response({error:'请通过企业入口访问'},401)
  const html=!path
  if(!html&&!/^(example|test)(\/matches)?$/.test(path))return response({error:'未找到'},404)
  const space=path.startsWith('test')?'test':'demo'
  const q=url.searchParams
  if(path.endsWith('/matches')){
    const id=q.get('customer')
    if(!/^(0|[1-9]\d{0,8})$/.test(id||''))return response({error:'无效客户'},400)
    const record=JSON.parse(await loadPublic(db,bundle,space,'account-'+id))
    return response({...matchPage(record,q),space,demo:true})
  }
  const role=html?'0':q.get('role')??'0'
  if(!/^[0-3]$/.test(role)||(!html&&q.getAll('role').length>1))return response({error:'无效岗位'},400)
  const payload=await loadPublic(db,bundle,space,'role-'+role)
  if(!html)return response(payload)
  const initial='<script id="crm-initial" type="application/json">'+payload.replaceAll('<','\\u003c')+'</script>'
  return response(assets['index.html'].replace('</body>',()=>initial+'</body>'),200,'text/html')
 }catch(error){
  const status=[400,404].includes(error?.status)?error.status:503
  return response({error:status===503?'演示数据库暂不可用':'请求无效或记录不存在'},status)
 }
}
