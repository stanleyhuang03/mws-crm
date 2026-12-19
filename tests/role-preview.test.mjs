import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {preview} from '../scripts/role-preview.mjs';
import catalog from '../demo/roles/catalog.json' with {type:'json'};
test('岗位视图标识唯一，展示、决策、交接和范围完整',()=>{
 assert.equal(new Set(catalog.map(r=>r.id)).size,catalog.length);
 for(const r of catalog){
  assert.match(r.id,/^[a-z]+$/);
  assert.ok(['1','2','3'].includes(r.wave));
  for(const field of 'name group cadence scope question chart issue evidence action owner due sources access rule flow'.split(' '))assert.ok(r[field]?.trim());
  assert.equal(r.metrics.length,3);
  assert.ok(r.bars.length && r.bars.every(([k,v])=>k && Number.isFinite(v)));
 }
});
test('岗位原型离线运行，不引入员工接口或外部资源',async()=>{
 const html=await preview();
 assert.doesNotMatch(html,/fetch\(|https?:\/\/|\/crm\/|XMLHttpRequest|\/\*catalog\*\//);
 new Script(html.split('<script>')[1].split('</script>')[0]);
});
