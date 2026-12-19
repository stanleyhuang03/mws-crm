// Build the public demo only. Never consume employee config or runtime data.
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {resolve,join} from 'node:path'
import {createRequire} from 'node:module'
import {execFileSync} from 'node:child_process'
import {build} from './build.mjs'
const site=resolve(process.argv[2]||'.')
const git=(...args)=>execFileSync('git',['-C',site,...args],{encoding:'utf8'}).trim()
if(!git('branch','--show-current').startsWith('sync/crm-'))throw Error('需要站点 sync/crm- 分支')
if(git('status','--porcelain','--','src/crm','src/pages/crm'))throw Error('请先处理站点未提交的 CRM 修改')
const {transform}=createRequire(join(site,'package.json'))('esbuild')
const files=await build()
const spaces={demo:{},test:{}}
for(const [name,raw] of files){
 const m=/^(demo|test-data)\/(role-\d+|account-\d+)\.json$/.exec(name)
 if(!m)continue
 const space=m[1]==='demo'?'demo':'test'
 const record=JSON.parse(raw)
 if(m[2].startsWith('role-')&&record.preview!==true)throw Error('仅能发布模拟数据')
 spaces[space][m[2]]=JSON.stringify({...record,space})
}
const dir=join(site,'src/crm/public')
await mkdir(dir,{recursive:true})
const modules=['public-worker.mjs','public-demo.mjs']
const sources=await Promise.all(modules.map(name=>readFile(new URL('../server/'+name,import.meta.url),'utf8')))
const revision=createHash('sha256').update(JSON.stringify([...files,...sources])).digest('hex').slice(0,16)
const assets={}
for(const [name,raw] of files){
 if(name.includes('/'))continue
 let s=raw.replaceAll('data-view="static"','data-view="example"').replace(/(\/crm\/(?:app\.js|styles\.css|matches\.js|matches\.css)|\.\/intelligence\.js)(?=["'])/g,'$1?v='+revision)
 if(!name.endsWith('html'))s=(await transform(s,{loader:name.endsWith('.css')?'css':'js',charset:'utf8',target:'es2022',minify:true,legalComments:'none'})).code
 assets[name]=s
}
const route=`import {servePublic} from '../../crm/public/public-worker.mjs';
import assets from '../../crm/public/assets.json';
import bundle from '../../crm/public/bundle.json';
export const prerender=false;
export const ALL=ctx=>servePublic(ctx.request,ctx.locals.runtime?.env?.MWS_CRM_TEST,assets,bundle);
`
await Promise.all([...modules.map((name,i)=>writeFile(join(dir,name),sources[i])),writeFile(join(dir,'assets.json'),JSON.stringify(assets)),writeFile(join(dir,'bundle.json'),JSON.stringify({revision,spaces})),writeFile(join(site,'src/pages/crm/[...path].js'),route)])
console.log('Public demo',revision,Object.keys(spaces.demo).length,Object.keys(spaces.test).length)
