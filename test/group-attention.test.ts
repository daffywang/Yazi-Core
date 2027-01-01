import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatchEvent } from '@tencent-connect/qqbot-nodejs/protocol'
import { combined } from '../src/qq-combined.ts'
import { Directory } from '../src/qq-access.ts'
import { addressedByName } from '../src/group-attention.ts'
import type { SearchRequest } from '../src/online-search.ts'

const photo=[{content_type:'image/png',url:'https://multimedia.nt.qq.com.cn/image.png'}]
function fixture(t:TestContext,options:{smart?:boolean,answer?:()=>Promise<string>}={}){
  let now=Date.now(),n=0,fail=false
  const dir=mkdtempSync(join(tmpdir(),'yazi-group-'))
  const path=join(dir,'access.sqlite')
  const admin=new Directory(path,'bot')
  const access=new Directory(path,'bot')
  admin.redeem('dm','owner',admin.issue('dm',now),now)
  admin.redeem('group','room',admin.issue('group',now),now)
  admin.enableGPT(1,20,now)
  admin.configure({mode:'auto',group:2,search:true,vision:true,unlimited:true},now)
  const smart=(enabled:boolean)=>admin.setGroupSmart(enabled,now)
  if(options.smart!==false) smart(true)
  const prompts:string[]=[],downloads:string[]=[],local:string[]=[],queries:SearchRequest[]=[]
  const sent:{msgId:string,targetId:string,text:string}[]=[]
  const hub=combined({app:'bot',access,clock:()=>now,path:':memory:',
    model:async input=>{local.push(input.question);return '本地回复'},
    gpt:async p=>{prompts.push(p);return options.answer?options.answer():'【GPT】云端回复'},
    lookup:async q=>{queries.push(q);return {text:'查到航班'}},
    fetchImage:async url=>{downloads.push(url);return {ext:'png',bytes:Buffer.of(1)}},
    send:async(to,text)=>{if(fail) throw Error('offline');sent.push({...to,text})}})
  t.after(()=>{hub.close();admin.close();access.close();rmSync(dir,{recursive:true,force:true})})
  function post(content:string,who='alice',extra:Record<string,unknown>={},type='GROUP_MESSAGE_CREATE'){
    const ev=dispatchEvent(type,{content,id:String(++n),timestamp:new Date(now).toISOString(),
      author:{member_openid:who},group_openid:'room',...extra},'bot',console)
    assert.equal(ev.action,'message')
    return hub.receive(ev.msg.rawEventType,ev.msg.raw)
  }
  return {stop:hub.close,admin,access,post,smart,prompts,downloads,queries,sent,local,now:()=>now,
    advance:(delta:number)=>{now+=delta},fail:(v:boolean)=>{fail=v}}
}

test('direct calls work at the start, middle, and end while third-person discussion stays quiet',()=>{
  for(const text of ['鸭仔','小鸭仔！','鸭仔现在几点','鸭仔帮我查票','嘿，鸭仔，你好','你怎么看，鸭仔？','你在吗鸭仔？',
    '这件事，鸭仔你怎么看','让鸭仔查一下机票','请问鸭仔，今天天气怎么样？','Yazi, how are you?'])
    assert.notEqual(addressedByName(text),undefined,text)
  for(const text of ['我刚买了只鸭仔','鸭仔的照片真好看','鸭仔说过这句话','鸭仔好可爱','我觉得鸭仔很聪明','鸭仔刚才说了什么？','yaziland'])
    assert.equal(addressedByName(text),undefined,text)
})

test('ordinary messages require explicit opt-in for the paired group, actual mentions still work',async t=>{
  const b=fixture(t,{smart:false})
  assert.equal(await b.post('鸭仔，讲个笑话'),'ignored')
  assert.equal(await b.post('你好','alice',{},'GROUP_AT_MESSAGE_CREATE'),'sent')
  assert.equal(await b.post('你好','bob',{mentions:[{is_you:true}]}),'sent')
  b.smart(true)
  assert.equal(b.access.groupRule(2)?.enabled,1)
  assert.equal(await b.post('鸭仔，你觉得呢？','alice',{group_openid:'other'}),'ignored')
  assert.equal(b.admin.groupRule(2)?.observed,null)
  assert.equal(await b.post('大家好'),'ignored')
  b.smart(true)
  assert.equal(b.admin.groupRule(2)?.observed,b.now())
  assert.equal(await b.post('鸭仔，你好','alice',{id:'hello'}),'sent')
  assert.equal(await b.post('鸭仔，你好','alice',{id:'hello'}),'duplicate')
  assert.equal(b.sent.length,3)
  assert.equal(b.sent[2].msgId,'hello')
  b.smart(false)
  assert.equal(await b.post('继续'),'ignored')
  assert.equal(await b.post('鸭仔，帮我分析产品'),'ignored')
  assert.equal(await b.post('<@!bot> 你好'),'sent')
  b.smart(true)
  assert.equal(await b.post('继续'),'ignored')
  b.admin.revoke(2)
  assert.equal(b.access.groupRule(2),undefined)
  assert.equal(await b.post('绑定 '+b.admin.issue('group',b.now())),'ignored')
  assert.equal(b.admin.lookup('group','room'),undefined)
})

test('same-member follow-ups use the right topic including a numbered question and respect expiry',async t=>{
  const b=fixture(t)
  assert.equal(await b.post('鸭仔，帮我分析一下 Cloudflare 的发展潜力'),'sent')
  assert.equal(await b.post('那它最大的竞争对手是谁？','bob'),'ignored')
  assert.equal(await b.post('4. 那它最大的竞争对手是谁？'),'sent')
  assert.match(b.prompts[1],/Cloudflare/)
  assert.doesNotMatch(b.sent[1].text,/【GPT】/)
  assert.equal(await b.post('帮我分析一下微软','bob',{},'GROUP_AT_MESSAGE_CREATE'),'sent')
  assert.equal(await b.post('继续','bob'),'sent')
  assert.match(b.prompts.at(-1)!,/微软/)
  assert.doesNotMatch(b.prompts.at(-1)!,/Cloudflare/)
  assert.equal(await b.post('可以再详细一点吗？'),'sent')
  assert.match(b.prompts.at(-1)!,/Cloudflare/)
  b.advance(120000)
  assert.equal(await b.post('继续'),'ignored')
  assert.equal(await b.post('那它呢？','bob'),'ignored')
  assert.equal(b.sent.length,5)
})

test('no forwarding of general chat, unrelated images, bot posts, other mentions or stale messages',async t=>{
  const b=fixture(t)
  for(const content of ['今天吃什么？','帮我查机票','记住群约定：杂项','鸭仔的照片','继续','那为什么？'])
    assert.equal(await b.post(content),'ignored',content)
  for(const data of [{author:{member_openid:'bob',bot:true}},{mentions:[{is_you:false}]},{author:{member_openid:'bot'}},
    {timestamp:new Date(b.now()-92000).toISOString()}])
    assert.equal(await b.post('鸭仔，帮我查天气','alice',data),'ignored')
  assert.equal(await b.post('看图','alice',{attachments:photo}),'ignored')
  assert.equal(b.admin.delivery(2),undefined)
  assert.equal(b.prompts.length+b.local.length+b.downloads.length+b.queries.length+b.sent.length,0)
  assert.equal(await b.post('鸭仔','alice',{attachments:photo}),'sent')
  assert.equal(await b.post('','alice',{attachments:photo}),'ignored')
  assert.equal(await b.post('这张图里有什么？'),'sent')
  assert.match(b.prompts.at(-1)!,/上一张图片/)
  assert.equal(b.downloads.length,1)
  assert.equal(await b.post('继续','alice',{message_reference:{message_id:'other'}}),'ignored')
  assert.equal(await b.post('那我们今晚吃什么？'),'ignored')
  assert.equal(await b.post('继续'),'ignored')
})

test('calling the name alone invites a question and a flight request can be completed without @',async t=>{
  const b=fixture(t)
  assert.equal(await b.post('鸭仔！'),'sent')
  assert.equal(b.sent[0].text,'Nie～我在呀！')
  assert.equal(await b.post('帮我查询 SFO 到 PVG 的机票'),'sent')
  assert.equal(await b.post('2027-01-15 单程 经济舱','bob'),'ignored')
  assert.equal(await b.post('2027-01-15 单程 经济舱'),'sent')
  assert.equal(b.queries[0]?.kind,'flight')
  assert.equal(b.queries.length,1)
  assert.equal(await b.post('鸭仔，清空上下文'),'sent')
  assert.equal(await b.post('继续'),'ignored')
})

test('no follow-up window before delivery, on send failure, or across a smart-mode change',async t=>{
  const answer=Promise.withResolvers<string>(),started=Promise.withResolvers<void>()
  const b=fixture(t,{answer:()=>{started.resolve();return answer.promise}})
  const job=b.post('鸭仔，帮我分析一下微软')
  await started.promise
  assert.equal(await b.post('继续'),'ignored')
  b.smart(false)
  b.smart(true)
  answer.resolve('消息已过期')
  assert.equal(await job,'unknown')
  assert.equal(b.sent.length,0)
  b.fail(true)
  assert.equal(await b.post('鸭仔，你好'),'unknown')
  b.fail(false)
  assert.equal(await b.post('继续'),'ignored')
})

test('turning off smart replies discards queued writes before they reach group memory',async t=>{
  const answer=Promise.withResolvers<string>(),started=Promise.withResolvers<void>()
  const b=fixture(t,{answer:()=>{started.resolve();return answer.promise}})
  const job=b.post('鸭仔，帮我分析一下云服务')
  await started.promise
  const write=b.post('鸭仔，记住群约定：周末聚会')
  b.smart(false)
  answer.resolve('取消')
  await Promise.all([job,write])
  assert.equal(b.sent.length,0)
  assert.equal(await b.post('群约定','alice',{},'GROUP_AT_MESSAGE_CREATE'),'sent')
  assert.equal(b.sent[0].text,'还没有群约定。')
})

test('member mode waits for a successful first send before routing one consecutive follow-up',async t=>{
  for(const mode of ['success','send failure','intervening message','changed policy','revoked']){
    const started=Promise.withResolvers<void>(),reply=Promise.withResolvers<string>()
    const b=fixture(t,{answer:async()=>{started.resolve();return reply.promise}})
    b.admin.setGroupSmart('social',b.now())
    const first=b.post('鸭仔，分析一下微软')
    await started.promise
    b.advance(1500)
    const follow=b.post('最大的竞争对手是谁？')
    assert.equal(b.prompts.length,1)
    if(mode==='send failure')b.fail(true)
    if(mode==='intervening message')await b.post('今天出门了','bob')
    if(mode==='changed policy')b.admin.configure({mode:'manual'},b.now())
    if(mode==='revoked')b.admin.revoke(2)
    b.advance(5000)
    reply.resolve('这里是一个分析')
    await first
    assert.equal(await follow,mode==='success'?'sent':'ignored',mode)
    assert.equal(b.prompts.length,mode==='success'?2:1)
    if(mode==='success'){
      assert.match(b.prompts[1],/微软/)
      assert.deepEqual(b.sent.map(m=>m.msgId),['1','2'])
    }
  }
})

test('a pending answer accepts consecutive questions beyond 15 seconds, even before any reply window opens',async t=>{
  for(const delay of [15000,15001,45000,121000]){
    const started=Promise.withResolvers<void>(),reply=Promise.withResolvers<string>()
    const b=fixture(t,{answer:async()=>{started.resolve();return reply.promise}})
    b.admin.setGroupSmart('social',b.now())
    const first=b.post('鸭仔，帮我分析 Cloudflare')
    await started.promise
    b.advance(delay)
    const second=b.post('最大的竞争对手是谁？')
    b.advance(1000)
    const third=b.post('为什么这么说？')
    assert.equal(b.prompts.length,1)
    reply.resolve('这里是分析')
    assert.deepEqual(await Promise.all([first,second,third]),['sent','sent','sent'],String(delay))
    assert.deepEqual(b.sent.map(m=>m.msgId),['1','2','3'])
    assert.match(b.prompts[1],/Cloudflare/)
    assert.match(b.prompts[2],/竞争对手/)
  }
})

test('a slow reply can take longer than 20 seconds without dropping the next two questions',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const started=Promise.withResolvers<void>(),reply=Promise.withResolvers<string>()
  const b=fixture(t,{answer:async()=>{started.resolve();return reply.promise}})
  b.admin.setGroupSmart('social',b.now())
  const first=b.post('鸭仔，帮我分析 Cloudflare')
  await started.promise
  const second=b.post('最大的竞争对手是谁？')
  const third=b.post('为什么这么说？')
  b.advance(47000)
  t.mock.timers.tick(47000)
  reply.resolve('第一条分析')
  assert.deepEqual(await Promise.all([first,second,third]),['sent','sent','sent'])
  assert.match(b.prompts[2],/竞争对手/)
})

test('each successful send frees a slot while a new question is still being answered',async t=>{
  const initial=Promise.withResolvers<string>(),middle=Promise.withResolvers<string>()
  const one=Promise.withResolvers<void>(),two=Promise.withResolvers<void>()
  let calls=0
  const b=fixture(t,{answer:async()=>{
    if(++calls===1){one.resolve();return initial.promise}
    if(calls===2){two.resolve();return middle.promise}
    return '后续回答'
  }})
  b.admin.setGroupSmart('social',b.now())
  const first=b.post('鸭仔，分析一下微软')
  await one.promise
  const second=b.post('最大的竞争对手是谁？')
  const third=b.post('为什么这么说？')
  assert.equal(b.admin.queueStatus(2,b.now())?.count,2)
  initial.resolve('第一次回答')
  await two.promise
  assert.equal(b.admin.queueStatus(2,b.now())?.count,1)
  assert.equal(await b.post('鸭仔，分析一下微软','alice',{id:'1'}),'duplicate')
  const fourth=b.post('能再解释一下吗？')
  assert.equal(b.prompts.length,2)
  middle.resolve('第二次回答')
  assert.deepEqual(await Promise.all([first,second,third,fourth]),['sent','sent','sent','sent'])
  assert.deepEqual(b.sent.map(s=>s.msgId),['1','2','3','5'])
  assert.match(b.prompts[3],/为什么这么说/)
})

test('numbered follow-ups keep the same topic before the first reply arrives',async t=>{
  const started=Promise.withResolvers<void>(),reply=Promise.withResolvers<string>()
  const b=fixture(t,{answer:async()=>{started.resolve();return reply.promise}})
  b.admin.setGroupSmart('social',b.now())
  const first=b.post('鸭仔，帮我分析 Cloudflare')
  await started.promise
  const next=b.post('4. 那它最大的竞争对手是谁？')
  reply.resolve('这里是分析')
  assert.deepEqual(await Promise.all([first,next]),['sent','sent'])
  assert.match(b.prompts[1],/Cloudflare/)
})

test('a queued follow-up expires at its own freshness deadline and cannot run later',async t=>{
  const started=Promise.withResolvers<void>(),reply=Promise.withResolvers<string>()
  const b=fixture(t,{answer:async()=>{started.resolve();return reply.promise}})
  b.admin.setGroupSmart('social',b.now())
  const first=b.post('鸭仔，帮我分析 Cloudflare')
  await started.promise
  b.advance(45000)
  t.mock.timers.enable({apis:['setTimeout']})
  const second=b.post('最大的竞争对手是谁？')
  b.advance(90000)
  t.mock.timers.tick(90000)
  assert.equal(await second,'ignored')
  assert.equal(b.admin.recentChecks(2,b.now())[0].reason,'waitExpired')
  reply.resolve('这里是分析')
  assert.equal(await first,'sent')
  assert.equal(b.prompts.length,1)
  assert.deepEqual(b.sent.map(m=>m.msgId),['1'])
})

test('three quick questions keep receipt order and topic, duplicate and overflow do not cancel them',async t=>{
  const started=Promise.withResolvers<void>(),reply=Promise.withResolvers<string>()
  const b=fixture(t,{answer:async()=>{started.resolve();return reply.promise}})
  b.admin.setGroupSmart('social',b.now())
  const first=b.post('鸭仔，帮我分析 Cloudflare')
  await started.promise
  b.advance(950)
  const second=b.post('最大的竞争对手是谁？')
  assert.equal(await b.post('最大的竞争对手是谁？','alice',{id:'2'}),'duplicate')
  b.advance(250)
  const third=b.post('为什么这么说？')
  assert.equal(await b.post('你能再讲详细点吗？'),'ignored')
  assert.equal(b.admin.recentChecks(2,b.now())[0].reason,'burstFull')
  assert.equal(b.prompts.length,1)
  reply.resolve('回答')
  assert.deepEqual(await Promise.all([first,second,third]),['sent','sent','sent'])
  assert.deepEqual(b.sent.map(s=>s.msgId),['1','2','4'])
  assert.equal(b.prompts.length,3)
  assert.match(b.prompts[2],/Cloudflare/)
  assert.match(b.prompts[2],/竞争对手/)
})

test('a failed middle turn, interleaving member or revoked permission stops the queue',async t=>{
  for(const late of [false,true])for(const change of ['delivery','speaker','policy']){
    const started=Promise.withResolvers<void>(),wait=Promise.withResolvers<void>()
    let n=0
    const b=fixture(t,{answer:async()=>{
      if(++n===2){started.resolve();await wait.promise}
      return '好呀'
    }})
    b.admin.setGroupSmart('social',b.now())
    const first=b.post('鸭仔，帮我分析一下微软')
    const second=b.post('最大的竞争对手是谁？')
    if(late){
      await started.promise
      b.advance(28000)
    }
    const third=b.post('为什么这么说？')
    await started.promise
    if(change==='delivery')b.fail(true)
    if(change==='speaker')await b.post('我到了','bob')
    if(change==='policy')b.admin.configure({mode:'manual'},b.now())
    wait.resolve()
    assert.equal(await first,'sent')
    await second
    assert.equal(await third,'ignored')
    assert.equal(b.prompts.length,2)
    assert.ok(b.admin.recentChecks(2,b.now()).some(r=>r.reason===(change==='speaker'?'switched':'prior')))
  }
})

test('status counts only live waiters, private traffic is independent and a speaker switch cancels immediately',async t=>{
  const started=Promise.withResolvers<void>(),reply=Promise.withResolvers<string>()
  const b=fixture(t,{answer:async()=>{started.resolve();return reply.promise}})
  b.admin.setGroupSmart('social',b.now())
  const first=b.post('鸭仔，帮我分析 Cloudflare')
  await started.promise
  const at=b.now(),second=b.post('最大的竞争对手是谁？')
  b.advance(1200)
  const third=b.post('为什么这么说？')
  assert.equal(await b.post('测试连接','owner',{author:{user_openid:'owner'},group_openid:undefined},'C2C_MESSAGE_CREATE'),'sent')
  assert.equal(b.admin.queueStatus(1,b.now()),undefined)
  assert.deepEqual({...b.admin.queueStatus(2,b.now())},{count:2,at})
  assert.equal(await b.post('我先回家了','bob'),'ignored')
  assert.equal(b.admin.queueStatus(2,b.now()),undefined)
  assert.deepEqual(await Promise.all([second,third]),['ignored','ignored'])
  assert.equal(b.admin.recentChecks(2,b.now()).filter(r=>r.reason==='switched').length,2)
  reply.resolve('分析')
  assert.equal(await first,'sent')
  assert.equal(b.prompts.length,1)
})

test('a mode change clears the indicator and suppresses pending questions',async t=>{
  const started=Promise.withResolvers<void>(),reply=Promise.withResolvers<string>()
  const b=fixture(t,{answer:async()=>{started.resolve();return reply.promise}})
  b.admin.setGroupSmart('social',b.now())
  const first=b.post('鸭仔，帮我分析 Cloudflare')
  await started.promise
  const next=b.post('最大的竞争对手是谁？')
  assert.equal(b.admin.queueStatus(2,b.now())?.count,1)
  b.smart(false)
  assert.equal(b.admin.queueStatus(2,b.now()),undefined)
  b.admin.setGroupSmart('social',b.now())
  reply.resolve('分析')
  await first
  assert.equal(await next,'ignored')
  assert.equal(b.prompts.length,1)
})

test('use the original message age including transit time, even when a suspended timer fires late',async t=>{
  for(const asleep of [false,true]){
    const started=Promise.withResolvers<void>(),reply=Promise.withResolvers<string>()
    const b=fixture(t,{answer:async()=>{started.resolve();return reply.promise}})
    b.admin.setGroupSmart('social',b.now())
    const first=b.post('鸭仔，帮我分析 Cloudflare')
    await started.promise
    b.advance(30000)
    const timestamp=new Date(b.now()-27000).toISOString()
    const second=b.post('最大的竞争对手是谁？','alice',{timestamp})
    b.advance(62000)
    const third=b.post('为什么这么说？')
    assert.equal(b.admin.queueStatus(2,b.now())?.count,2)
    if(asleep)b.advance(1000)
    reply.resolve('分析')
    assert.equal(await first,'sent')
    assert.equal(await second,asleep?'ignored':'sent')
    assert.equal(await third,asleep?'ignored':'sent')
    assert.equal(b.prompts.length,asleep?1:3)
    assert.equal(b.admin.queueStatus(2,b.now()),undefined)
  }
})

test('shutdown releases waiting callers and restart discards stale counts without replaying content',async t=>{
  const started=Promise.withResolvers<void>(),reply=Promise.withResolvers<string>()
  const b=fixture(t,{answer:async()=>{started.resolve();return reply.promise}})
  b.admin.setGroupSmart('social',b.now())
  const first=b.post('鸭仔，帮我分析 Cloudflare')
  await started.promise
  const second=b.post('最大的竞争对手是谁？')
  b.stop()
  assert.equal(await second,'ignored')
  assert.equal(b.admin.queueStatus(2,b.now()),undefined)
  reply.resolve('分析')
  await first
  assert.equal(b.sent.length,0)
  b.admin.queueChanged({rule:b.admin.groupRule(2)!.id,count:1,at:b.now(),expires:b.now()+90000})
  assert.equal(b.access.queueStatus(2,b.now())?.count,1)
  const restarted=combined({app:'bot',access:b.access,path:':memory:',model:async()=>assert.fail(),send:async()=>assert.fail()})
  assert.equal(b.admin.queueStatus(2,b.now()),undefined)
  restarted.close()
})
