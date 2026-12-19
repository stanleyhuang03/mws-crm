import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {readFile} from 'node:fs/promises'
import {assemble,snapshot,demoData} from '../scripts/build.mjs'
import {testFixtures} from '../demo/testspace.mjs'
const raw=JSON.parse(await readFile(new URL('../demo/fixtures.json',import.meta.url)))
const [app,a,b]=await Promise.all([assemble(),demoData(raw),demoData(testFixtures(raw))])
test('切换清空客户上下文，旧响应不能覆盖新数据，失败保留当前空间',async()=>{
 const pending=[]
 const root={dataset:{view:'static'},addEventListener(){},querySelector(){return null},getBoundingClientRect(){return {top:0}}}
 const ctx={URL,AbortController,document:{getElementById:()=>root},location:{hash:'',origin:'https://site.example'},fetch:(url,opts)=>new Promise(r=>pending.push({url,opts,r}))}
 runInNewContext(app.replace('boot().catch','globalThis.ui={switchContext,openPage,S};globalThis.ready=boot().catch'),ctx)
 const reply=(i,data)=>pending[i].r({ok:!!data,json:async()=>data})
 reply(0,snapshot(a,0));await ctx.ready
 ctx.ui.openPage('plans',1,0)
 const first=ctx.ui.switchContext('test',0)
 const second=ctx.ui.switchContext('demo',0)
 assert.ok(pending[1].opts.signal.aborted)
 reply(2,snapshot(a,0));await second;reply(1,snapshot(b,0));await first
 assert.equal(root.dataset.space,'demo')
 const next=ctx.ui.switchContext('test',0)
 assert.match(pending[3].url,/test-data/)
 reply(3,snapshot(b,0));await next
 assert.equal(root.dataset.space,'test')
 assert.equal(ctx.ui.S.page,'home')
 assert.equal(ctx.ui.S.plan,null)
 ctx.ui.openPage('plans',1,0)
 assert.ok(root.innerHTML.includes(b.sales[0].client)&&!root.innerHTML.includes(a.sales[0].client))
 const failed=ctx.ui.switchContext('demo',0)
 reply(4,null);await failed
 assert.equal(root.dataset.space,'test')
 assert.match(root.innerHTML,/切换失败/)
})
