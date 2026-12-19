import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {servePublic} from '../server/public-worker.mjs';
test('演示站独立查询两组数据库快照，首页不额外请求数据，错误不串到员工态',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close())
 const bundle={revision:'0123456789abcdef',spaces:{demo:{'role-0':'{"name":"</script>"}'},test:{'role-0':'{"name":"test"}'}}}
 const assets={'index.html':'<body></body>','app.js':'void 0'}
 const req=(p,opts)=>servePublic(new Request('https://site.example/crm/'+p,opts),db,assets,bundle)
 const html=await (await req('')).text()
 assert.ok(html.includes('crm-initial')&&!html.includes('"</script>'))
 assert.equal((await (await req('test')).json()).name,'test')
 assert.equal((await req('staff-test')).status,401)
 assert.equal((await req('state')).status,401)
 assert.equal((await req('test?role=4')).status,400)
 assert.equal((await req('test',{method:'POST'})).status,405)
 const res=await req('app.js?v='+bundle.revision)
 assert.match(res.headers.get('cache-control'),/immutable/)
 assert.equal((await req('app.js',{headers:{'if-none-match':res.headers.get('etag')}})).status,304)
 assert.equal(db.prepare('select count(*) n from crm_public_v3').get().n,2)
})
