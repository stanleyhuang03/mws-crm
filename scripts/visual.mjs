import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile,appendFile} from 'node:fs/promises';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const dir='test-results/visual', origin='http://127.0.0.1:4173';
await mkdir(dir,{recursive:true});
const server=spawn(process.execPath,['scripts/serve.mjs'],{env:{...process.env,PORT:'4173'},stdio:['ignore','pipe','inherit']});
let browser;
const errors=[],shots=[],events=[],warnings=new Set();
const sizes=[[320,568],[375,812],[390,844],[430,932],[768,1024],[1024,768],[1440,900]];
const error=(key,e)=>{const msg=key+' '+String(e).slice(0,230);errors.push(msg);console.error(msg)};
async function run(width,height){
 const phone=width<600;
 const p=await browser.newPage({viewport:{width,height},hasTouch:width<1024,isMobile:phone,locale:'zh-CN',reducedMotion:'reduce'});
 p.setDefaultTimeout(3000);
 let key=String(width);
 p.on('pageerror',e=>error(key,e));
 p.on('response',r=>{if(r.status()>=400)error(key,r.status()+' '+r.url())});
 await p.route('**/*',route=>{
   const req=route.request();
   if(req.method()==='GET'&&new URL(req.url()).origin===origin)return route.continue();
   error(key,'blocked request '+req.method());return route.abort();
 });
 const check=async(name,shot=true)=>{
   const id=key+'-'+name;
   const m=await p.evaluate(()=>{
    const small=[], clipped=[];
    for(const el of document.querySelectorAll('button,select,input,summary')){
     const r=el.getBoundingClientRect();if(!r.width||!r.height)continue;
     const label=el.getAttribute('aria-label')||el.textContent.trim().slice(0,14)||el.className;
     if(Math.min(r.height,r.width)<32)small.push(label);
     if(el.scrollWidth>el.clientWidth+3&&getComputedStyle(el).overflowX==='hidden')clipped.push(label);
    }
    return {small,clipped,overflow:document.documentElement.scrollWidth-innerWidth,
     valid:!!document.querySelector('main')&&!/undefined|NaN|切换失败|未能加载工作台/.test(document.body.innerText)};
   });
   if(!m.valid||m.overflow>1)error(id,JSON.stringify({overflow:m.overflow,valid:m.valid}));
   for(const name of m.clipped)warnings.add(width+' 截断候选 '+name);
   if(phone)for(const name of m.small)warnings.add(width+' 小触控区 '+name);
   if(shot){
     await p.evaluate(()=>window.scrollTo(0,0));
     await p.screenshot({path:dir+'/'+id+'.png',animations:'disabled'});
     shots.push(id);
   }
 };
 const click=async l=>{
   const label=await l.evaluate(el=>el.getAttribute('aria-label')||el.textContent.trim().slice(0,36));
   if(phone)await l.tap();else await l.click();
   events.push([key,label]);
 };
 const set=async(sel,val)=>{
   await p.locator(sel).selectOption(String(val));
   await p.waitForSelector('#mws:not([aria-busy]) main');
   assert.equal(await p.locator(sel).inputValue(),String(val));
   events.push([key,sel,val]);
 };
 for(let role=0;role<4;role++){
  key=width+'-r'+role;
  try{
   await p.goto(origin+'/crm/');
   await p.waitForSelector('main');
   if(role)await set('[data-set=role]',role);
   await check('home');
   await click(p.locator('.guideLaunch'));
   await p.waitForSelector('dialog[open]');
   await check('guide',width===390||width===1440);
   const count=await p.locator('.crmGuide nav button').count();
   for(let i=0;i<count;i++){
    await click(p.locator('[data-guide="'+i+'"]'));
    assert.equal(await p.locator('[aria-current=step]').getAttribute('data-guide'),String(i));
   }
   await click(p.locator('[data-guide=exit]'));
   await click(p.locator('.guideLaunch'));
   await click(p.locator('[data-guide="0"]'));
   await click(p.locator('[data-guide=next]'));
   await click(p.locator('[data-guide=visit]'));
   assert.equal(await p.locator('.crmGuide').count(),0);
   for(const space of ['test','demo']){
    await set('[data-space=true]',space);
    assert.equal(await p.locator('#mws').getAttribute('data-space'),space);
    await check(space,false);
   }
   for(const sel of ['.inboxNav','.rulesToggle','.channelNav button','.pageMenu button']){
    const buttons=p.locator(sel);
    const count=await buttons.count();
    for(let i=0;i<count;i++){
     if(!await buttons.nth(i).isVisible())continue;
     await click(buttons.nth(i));
     await check(sel.slice(1).split(' ')[0]+i,[390,1440].includes(width));
     if(sel==='.rulesToggle')await click(buttons.nth(i));
    }
   }
   if(!role){
    await click(p.locator('.channelNav button').first());
    await click(p.locator('.pageMenu button').first());
    await click(p.locator('.clientJump').first());
    await click(p.getByText('返回工作重点',{exact:true}).first());
    assert.equal(await p.locator('main h1').first().innerText(),'工作重点');
   }
   // Traverse both field channels, including the channel-specific fourth tab.
   if(!role){
    for(const ch of [0,1]){
     await click(p.locator('.channelNav button').nth(ch));
     await click(p.locator('.pageMenu button').first());
     await click(p.locator('.contactCard summary').first());
     assert.ok(await p.locator('.contactCard details[open]').count());
     await click(p.locator('.findClient'));
     const input=p.locator('input[name=lookup]');
     const link=p.locator('main table tbody tr td:first-child button').first();
     const name=(await link.innerText()).trim();
     await input.fill('无结果999');
     assert.equal(await p.locator('main table tbody tr td:first-child button').count(),0);
     await input.fill(name);
     await click(link);
     await check('customer'+ch,width===390||width===1440);
     await click(p.locator('.matrixOpen').first());
     await p.waitForSelector('.match-scroll');
     await check('matrix'+ch,width===390||width===1440);
     await click(p.locator('[data-action^="cell:"]').first());
     await click(p.locator('[data-action=close]').first());
     await click(p.getByText('返回客户列表',{exact:true}).first());
     await click(p.locator('.pageMenu button').last());
     await check('channel-end'+ch,width===390||width===1440);
    }
   }
   if(role===1||role===2){
    await click(p.locator('.channelNav button').first());
    await set('[data-set=q]',1);
    await click(p.locator('.pageMenu button').first());
    assert.equal(await p.locator('[data-set=q]').inputValue(),'1');
   }
   if(role){
    await click(p.locator('.channelNav button').first());
    await click(p.locator(role===3?'main button.item':'main button.caseLine').first());
    await check('case',width===390||width===1440);
    await click(p.getByText('返回看板',{exact:true}).first());
   }
   // At the two review sizes, visit each visible main control on every
   // top-level page. Reset from the role selector before each action so
   // paging, sorting, dialogs and detail screens cannot shift later targets.
   if(width===390||width===1440){
    const routes=role?[[0],[1],[2],[0,0],...(role===2?[[0,1]]:[])]:
      [[0],[1],[0,1],[1,1],[0,2],[1,2],[0,3],[1,3],[0,-1]];
    const main='main button:visible:enabled,main summary:visible';
    for(const [channel,menu] of routes){
     const base=width+'-r'+role+'-c'+channel+'-p'+(menu??'home');
     const reset=async()=>{
      // Disclosure widgets deliberately survive redraws. Isolate each
      // action in a new document so expanded rows cannot shift the index.
      await p.goto(origin+'/crm/');
      await p.waitForSelector('main');
      if(role)await p.selectOption('[data-set=role]',String(role));
      await p.waitForSelector('#mws:not([aria-busy]) main');
      await p.locator('.channelNav button').nth(channel).click();
      if(menu===-1)await p.locator('.inboxNav').click();
      else if(menu!=null)await p.locator('.pageMenu button').nth(menu).click();
     };
     await reset();
     const labels=await p.locator(main).evaluateAll(els=>els.map(el=>el.textContent.trim()));
     for(let j=0;j<labels.length;j++){
      key=base+'-b'+j;
      try{
       if(j)await reset();
       const target=p.locator(main).nth(j);
       assert.equal((await target.textContent()).trim(),labels[j]);
       await target.evaluate(el=>el.scrollIntoView({block:'center',inline:'center'}));
       await click(target);
       await p.waitForSelector('#mws:not([aria-busy]) main');
       await check('click',false);
       if(await p.locator('#originFlow[open]').count())await click(p.locator('#originFlow button'));
      }catch(e){
       error(key+' '+labels[j].slice(0,30),e);
       await p.screenshot({path:dir+'/'+key+'-error.png'});
       if(errors.length>20)throw Error('too many failures');
      }
     }
    }
   }
  }catch(e){error(key,e);await p.screenshot({path:dir+'/'+key+'-error.png'}).catch(()=>{})}
 }
 await p.close();
}
try{
 await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('demo server failed')})]);
 browser=await chromium.launch({executablePath:process.env.BROWSER_PATH||undefined});
 await Promise.all([run(390,844),run(1440,900),(async()=>{for(const s of sizes)if(![390,1440].includes(s[0]))await run(...s)})()]);
}finally{
 await browser?.close();server.kill();
 const summary=['## CRM 视觉巡检',shots.length+' 张截图 · '+events.length+' 次操作 · '+errors.length+' 项失败 · '+warnings.size+' 条待复核提示',...errors.map(x=>'- '+x),'','下载 visual-review 并打开 index.html，按岗位和宽度检查导航、触控、信息层级与截断。'].join('\n');
 console.log(summary);
 if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,summary);
 await writeFile(dir+'/report.json',JSON.stringify({errors,events,shots,warnings:[...warnings]},null,2));
 await writeFile(dir+'/index.html','<!doctype html><meta charset="utf-8"><title>视觉巡检</title><style>body{background:#eef1ee;font:15px system-ui;color:#173e34;margin:32px}section{display:flex;flex-wrap:wrap;gap:24px}figure{margin:0;max-width:100%}img{width:auto;max-width:100%}figcaption{padding:8px}</style><h1>CRM 视觉巡检</h1><p>详细记录见 report.json</p><section>'+shots.sort((a,b)=>parseInt(a)-parseInt(b)||a.localeCompare(b)).map(s=>'<figure><figcaption>'+s+'</figcaption><a href="'+s+'.png"><img loading="lazy" src="'+s+'.png"></a></figure>').join('')+'</section>');
}
assert.equal(errors.length,0);
