import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { parseBook,digest,loadBook,chooseBook } from '../src/lifetime-store.ts'
import { renderBook,serveBook } from '../src/lifetime-web.ts'
import { lifeStats,recallLife,findLife } from '../src/lifetime.ts'

function line(memory_id:string,extra={}){
  return JSON.stringify({memory_id,memory_type:'REAL_EVENT',title:'郊游记',participants:['鸭仔','师傅猫'],
    event:'鸭仔去了植物园。',location:'郊外',source:'合成测试',source_evidence:'示例',eligible_for_import:true,
    confirmed:true,visibility:'private',keywords:['郊游'],recall_triggers:['植物园'],...extra})
}
const lines=[
  line('E1',{incident_id:'Z',related_memory_ids:['E2','NO1','R','U'],supersedes:['NO1']}),
  line('E2',{memory_type:'CANON_STORY',event:'鸭仔跟着蝴蝶学跳舞。',incident_id:'Z',keywords:['蝴蝶']}),
  line('NO1',{event:'过期版本',memory_type:'REJECTED',confirmed:false}),
  line('R',{visibility:'group',event:'未授权'}),
  line('U',{confirmed:false}),line('A',{eligible_for_import:false}),line('P',{memory_type:'PLAN'}),
  line('F',{memory_type:'INFERENCE'}),line('D',{memory_type:'DRAFT'}),
  line('M',{eligible_for_import:undefined}),line('N',{visibility:undefined})]
const book=parseBook(lines.join('\n'))
test('v4 import requires both opt-ins and private scope, suppresses audit targets and untrusted links',()=>{
  assert.deepEqual(book.rows.map(r=>r.id),['E1','E2'])
  assert.deepEqual(book.rows[0].links,['E2'])
  assert.deepEqual(lifeStats(book.rows),{total:2,scenes:1,real:1,canon:1})
  assert.deepEqual(findLife(book.rows,'未授权',true),[])
  assert.throws(()=>parseBook(lines.concat(line('E1')).join('\n')))
  assert.throws(()=>parseBook(lines.concat('null').join('\n')))
  assert.throws(()=>parseBook(line('Y',{supersedes:['U']})))
  assert.throws(()=>parseBook(line('Y',{source_evidence:''})))
  assert.throws(()=>parseBook(line('Y',{title:'</script>'})))
  assert.throws(()=>parseBook([line('Y'),line('F',{supersedes:'Y'})].join('\n')))
})
test('v4 first person is grounded, story follow-up stays in its incident and tool requests stay separate',()=>{
  const a=recallLife(book.rows,'还记得植物园吗？')!
  assert.match(a.text,/我去了植物园/)
  const b=recallLife(book.rows,'那后来呢？',a.id)!
  assert.equal(b.text,'我跟着蝴蝶学跳舞。')
  assert.doesNotMatch(recallLife(book.rows,'然后呢？',b.id)!.text,/植物园/)
  assert.equal(recallLife(book.rows,'搜索植物园的新闻'),undefined)
  assert.equal(recallLife(book.rows,'还记得月球上的事吗？'),undefined)
  assert.match(recallLife(book.rows,'我又看到了植物园')!.text,/植物园/)
})
test('v4 standalone portable book roundtrips filtered records and checks duplicate downloads without executing HTML',t=>{
  const dir=mkdtempSync(join(tmpdir(),'y4-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const html=renderBook(book.rows,[]),file=join(dir,'Yazi-4.0.html')
  assert.doesNotMatch(html,/过期版本|未授权/)
  assert.ok(html.includes("connect-src 'none'"))
  writeFileSync(file,html)
  assert.equal(digest(loadBook(file)),digest(book))
  const copy=join(dir,'Yazi-4.0 (1).html')
  writeFileSync(copy,html)
  assert.equal(digest(chooseBook(undefined,dir)),digest(book))
  writeFileSync(copy,html.replaceAll('植物园','空白页'))
  assert.throws(()=>loadBook(copy))
  writeFileSync(copy,renderBook(parseBook(line('E0')).rows,[]))
  assert.throws(()=>chooseBook(undefined,dir),/life-conflict/)
})
test('v4 browser requires same origin, loopback host and session, rechecks owner even after a slow model',async t=>{
  let key='version1',calls=0
  const app=await serveBook({rows:book.rows,key},()=>key,[],async ({question})=>{
    calls++;if(question==='解绑')key='changed'
    return '本地回应'
  })
  t.after(()=>app.server.close())
  const headers={origin:app.origin,'x-yazi-session':app.url.split('#')[1]}
  const post=(path:string,data={},h:Record<string,string>=headers)=>fetch(app.origin+path,{method:'POST',headers:h,body:JSON.stringify(data)})
  assert.doesNotMatch(await (await fetch(app.origin)).text(),/植物园/)
  assert.equal((await post('/book',{},{})).status,403)
  assert.equal((await post('/book',{},{...headers,origin:'https://invalid.example'})).status,403)
  assert.equal((await post('/book',{},{...headers,'x-yazi-session':'x'})).status,403)
  const page=await post('/book')
  assert.match(await page.text(),/植物园/)
  assert.equal(page.headers.get('cache-control'),'no-store')
  assert.equal((await post('/chat',{question:'z'.repeat(501),history:[]})).status,400)
  assert.equal((await post('/chat',{question:'hey',history:[]})).status,200)
  assert.equal((await post('/chat',{question:'解绑',history:[]})).status,403)
  assert.equal((await post('/book')).status,403)
  assert.equal(calls,2)
})

test('v4 optional personal phrasing stays distinct from evidence and can never stand in for a quote',()=>{
  const b=parseBook(line('A1',{event:'鸭仔在郊外散步。',spoken:'我去郊外散步啦。',cues:['小树林']}))
  const reply=recallLife(b.rows,'你还记得小树林吗？')
  assert.equal(reply?.text,'我去郊外散步啦。')
  assert.equal(b.rows[0].evidence,'示例')
  assert.equal(b.rows[0].event,'鸭仔在郊外散步。')
  assert.doesNotMatch(recallLife(b.rows,'她当时怎么说的？',reply!.id)!.text,/散步啦/)
  assert.throws(()=>parseBook(line('A1',{spoken:'<script>'})))
})

test('shared moments come from linked visible scenes, speak to the listener and never quote evidence',()=>{
  const b=parseBook([
    line('V1',{event:'鸭仔和师傅猫一起挂灯。',spoken:'故事里，我和师傅猫把小灯挂起来了。',related_memory_ids:['V2']}),
    line('V2',{event:'蛤蟆子到家了。',spoken:'你就到家啦。',related_memory_ids:['V1','V3']}),
    line('V3',{event:'鸭仔、蛤蟆子、师傅猫一起赏月。',memory_type:'CANON_STORY',participants:['鸭仔','蛤蟆子','师傅猫'],
      keywords:['中秋节'],spoken:'这个故事里，我们仨一起赏月。',related_memory_ids:['V2']}),
    line('V4',{location:'别处',event:'鸭仔去了别处。'})
  ].join('\n'))
  const q='你记得我们中秋节做什么了吗？'
  const hit=recallLife(b.rows,q,'','蛤蟆子')!
  assert.equal(hit.text,'记得呀！我和师傅猫把小灯挂起来了。你就到家啦。我们仨一起赏月。')
  assert.equal(recallLife(b.rows,'当时还有谁？',hit.id,'蛤蟆子')!.text,'你、我，还有师傅猫。咱们仨呀！')
  assert.doesNotMatch(recallLife(b.rows,'那后来呢？',hit.id)!.text,/别处/)
  assert.equal(recallLife([b.rows[2]],q)!.text,'我们仨一起赏月。')
  assert.match(recallLife(b.rows,'你有记忆了吗？')!.text,/有呀.*赏月/)
  assert.equal(recallLife(b.rows,'用手机怎么查内存？'),undefined)
  assert.equal(b.rows[2].type,'CANON_STORY')
  assert.equal(b.rows[2].evidence,'示例')
})
