import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,writeFileSync,readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Lookup } from '../src/online-search.ts'
import { combined } from '../src/qq-combined.ts'
import { Directory } from '../src/qq-access.ts'
import { openClawGPT, gptText, type AskGPT } from '../src/openclaw-gpt.ts'

function workspace(t:any){
  const dir=mkdtempSync(join(tmpdir(),'yazi cloud-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

function fixture(t:any,invoke?:AskGPT,lookup?:Lookup){
  const file=join(workspace(t),'test.sqlite')
  const admin=new Directory(file,'bot')
  const db=new Directory(file,'bot')
  let n=0
  const now=Date.now()
  const called:string[]=[],local:any[]=[],sent:any[]=[]
  const hub=combined({app:'bot',access:db,lookup,clock:()=>now,path:':memory:',
    model:async input=>{local.push(input);return '本地'},
    gpt:async question=>{called.push(question);return invoke?invoke(question):'你好'},
    send:async (target,answer)=>{sent.push({...target,answer})}})
  t.after(()=>{hub.close();db.close();admin.close()})
  function post(who:string,content:string,group=false,id=String(++n)){
    return hub.receive(group?'GROUP_AT_MESSAGE_CREATE':'C2C_MESSAGE_CREATE',{
      id,timestamp:new Date(now).toISOString(),content,
      ...(group?{group_openid:'room',author:{member_openid:who}}:{author:{user_openid:who}})})
  }
  for(const name of ['owner','visitor','room']){
    const kind=name==='room'?'group':'dm'
    assert.equal(admin.redeem(kind,name,admin.issue(kind,now),now),true)
  }
  return {file,post,admin,now,called,local,sent}
}

test('GPT requires explicit opt-in, one DM grant and an explicit prefix, without history or saved facts',async t=>{
  const {post,admin,now,called,local,sent}=fixture(t)
  await post('owner','问GPT 开启前')
  assert.match(sent.at(-1).answer,/未开启/)
  admin.enableGPT(1,3,now)
  await post('owner','记住：蓝色')
  await post('owner','你听过 GPT 吗')
  assert.deepEqual(local[0].facts,['蓝色'])
  await post('owner','问GPT 只发这个',false,'request')
  assert.equal(await post('owner','问GPT 只发这个',false,'request'),'duplicate')
  assert.deepEqual(sent.at(-1),{scope:'c2c',targetId:'owner',msgId:'request',answer:'你好'})
  await post('visitor','/gpt 别人')
  await post('owner','GPT：群里',true)
  assert.equal(await post('unknown','问GPT 未绑定'),'ignored')
  assert.deepEqual(called,['只发这个'])
  assert.equal(admin.policy(now)?.used,1)
  assert.equal(local.length,1)
  admin.disableGPT()
  await post('owner','问GPT 关闭后')
  assert.match(sent.at(-1).answer,/未开启/)
  assert.equal(called.length,1)
})

test('budget and replay keys survive restart, invalid grants never replace the owner, revocation cascades',t=>{
  const {admin,now,file}=fixture(t)
  for(const id of [3,4,0]) assert.throws(()=>admin.enableGPT(id,5,now))
  assert.throws(()=>admin.enableGPT(1,0,now))
  admin.enableGPT(1,1,now)
  assert.throws(()=>admin.enableGPT(3,99,now))
  const v=admin.policy(now)!.version
  assert.equal(admin.reserveGPT(1,v,'private-id-123',now),true)
  const other=new Directory(file,'bot')
  t.after(()=>other.close())
  assert.equal(other.reserveGPT(1,v,'private-id-123',now),false)
  assert.equal(other.reserveGPT(1,v,'other',now+1),false)
  assert.equal(other.reserveGPT(1,v,'new',now+86400000),true)
  assert.equal(readFileSync(file).includes('private-id-123'),false)
  admin.revoke(1)
  assert.equal(other.policy(),undefined)
  assert.equal(other.reserveGPT(1,v,'again',now+99999999),false)
  admin.enableGPT(2,2,now)
  admin.clear()
  assert.equal(other.policy(),undefined)
})

test('sensitive prompts, missing question, live lookups and exhausted budget stay off the wire',async t=>{
  const {admin,now,post,sent,called}=fixture(t)
  admin.enableGPT(1,1,now)
  await post('owner','问GPT 密码是 abc')
  await post('owner','问GPT 你可以帮我查一下 SFO 到 PVG 的机票吗')
  assert.match(sent.at(-1).answer,/没有实时搜索/)
  await post('owner','/gpt')
  await post('owner','GPT：你好')
  await post('owner','问 GPT 还有吗')
  assert.match(sent.at(-1).answer,/上限/)
  assert.deepEqual(called,['你好'])
})

test('a disabled or replaced policy discards pending output and prevents queued calls',async t=>{
  const gate=Promise.withResolvers<string>()
  const started=Promise.withResolvers<void>()
  const {admin,post,sent,called,now}=fixture(t,async()=>{started.resolve();return gate.promise})
  admin.enableGPT(1,5,now)
  const first=post('owner','问GPT 第一条')
  await started.promise
  const second=post('owner','问GPT 第二条')
  admin.disableGPT()
  admin.enableGPT(1,5,now)
  gate.resolve('late')
  assert.equal(await first,'unknown')
  await second
  assert.deepEqual(called,['第一条'])
  assert.equal(sent.length,1)
  assert.match(sent[0].answer,/授权已变更/)
})

test('a provider error is redacted and never triggers a retry or local fallback',async t=>{
  const {admin,now,post,called,local,sent}=fixture(t,async()=>{throw Error('PRIVATE ERROR')})
  admin.enableGPT(1,2,now)
  await post('owner','/gpt 问题')
  assert.match(sent.at(-1).answer,/GPT 暂时不可用/)
  assert.doesNotMatch(sent.at(-1).answer,/PRIVATE/)
  assert.equal(local.length,0)
  assert.equal(called.length,1)
  assert.equal(admin.policy(now)?.used,1)
  await post('owner','普通聊天')
  assert.equal(sent.at(-1).answer,'本地')
})

const ok={ok:true,capability:'model.run',transport:'local',provider:'openai',
  model:'gpt-6.3-astra',outputs:[{text:'成功',mediaUrl:null}]}
test('only a validated text response from the exact GPT route can be relayed',()=>{
  assert.equal(gptText(JSON.stringify({...ok,thinking:'PRIVATE'})),'成功')
  for(const diff of [{ok:false},{transport:'gateway'},{model:'another'},{provider:'ollama'},
    {outputs:[]},{outputs:ok.outputs.concat(ok.outputs)},{outputs:[{text:'<think>PRIVATE</think>'}]},
    {outputs:[{text:'Bearer key'}]},{outputs:[{text:'x',mediaUrl:'file:///tmp/test'}]}])
    assert.throws(()=>gptText(JSON.stringify({...ok,...diff})))
})

test('OpenClaw subprocess uses fixed argv and receives the question only on stdin',async t=>{
  const dir=workspace(t)
  const exe=join(dir,'fake openclaw')
  writeFileSync(exe,`#!/usr/bin/env node
const fs=require('node:fs')
const q=fs.readFileSync(0,'utf8')
const args=process.argv.slice(2)
if(args.join(' ')!=='--profile yazi infer model run --local --model openai/gpt-6.3-astra --prompt-stdin --json')process.exit(1)
if(!q.endsWith('$(echo test) --file xyz'))process.exit(2)
console.log(JSON.stringify(${JSON.stringify(ok)}))
`,{mode:0o700})
  assert.equal(await openClawGPT(exe)('$(echo test) --file xyz'),'成功')
  await assert.rejects(openClawGPT(exe,1)('other'),/GPT unavailable/)
  await assert.rejects(openClawGPT(join(dir,'missing'))('test'),/GPT unavailable/)
})

function automatic(t:any,invoke?:AskGPT,cap=20,lookup?:Lookup){
  const f=fixture(t,invoke,lookup)
  f.admin.enableGPT(1,cap,f.now)
  f.admin.setGPTMode('auto',f.now)
  return f
}

test('auto routes normal questions and requests, keeps small talk local and permits explicit overrides',async t=>{
  const {post,called,local,sent}=automatic(t)
  await post('owner','你好')
  await post('owner','1+1 等于多少？')
  await post('owner','你是一只什么样的鸭子？')
  assert.equal(sent.at(-1).answer,'你好')
  await post('owner','帮我做一份周末行程')
  await post('owner','【问GPT】 你好')
  assert.deepEqual(called,['你是一只什么样的鸭子？','帮我做一份周末行程','你好'])
  assert.deepEqual(local.map(x=>x.question),['你好','1+1 等于多少？'])
})

test('flight questions and short follow-ups carry the route without claiming live quotes',async t=>{
  const {post,called,local,sent,admin,now}=automatic(t,async()=> '我刚查到 750 美元，12:30 出发')
  const first='你可以帮我查一下sfo到pvg的机票吗？'
  await post('owner',first)
  await post('owner','如何查询')
  await post('owner','1月15日，单程')
  assert.equal(called.length,3)
  assert.equal(local.length,0)
  assert.equal(admin.policy(now)?.used,3)
  assert.ok(called[1].includes(first))
  assert.ok(called[1].endsWith('如何查询'))
  for(const prompt of called) assert.match(prompt,/SFO → PVG/)
  for(const message of sent){
    assert.match(message.answer,/SFO → PVG · 未核实实时票价/)
    assert.match(message.answer,/Google 机票/)
    assert.doesNotMatch(message.answer,/750|12:30/)
  }
})

test('auto never includes local records, local chat or other grants in prompts',async t=>{
  const {post,called,local,sent}=automatic(t)
  await post('owner','记住：橙色')
  await post('owner','我的记录')
  assert.match(sent.at(-1).answer,/橙色/)
  await post('owner','本地：为什么是紫色？')
  assert.equal(local.at(-1).question,'为什么是紫色？')
  await post('owner','为什么天空是蓝色的')
  await post('visitor','为什么天空是黑色的？')
  await post('owner','为什么天空是黑色的？',true)
  await post('owner','详细讲讲')
  assert.equal(local.length,3)
  assert.equal(called.length,2)
  assert.match(called[1],/蓝色/)
  assert.doesNotMatch(called.join(' '),/橙色|紫色|黑色|owner|visitor|room/)
})

test('auto blocks sensitive messages, device operations and local memory queries',async t=>{
  const {post,called,admin,now}=automatic(t)
  for(const text of ['帮我查一下验证码 345678','分析一下 api_key=test','能帮我打开终端吗？','你记得我叫什么吗？','这是我的邮件 test@example.com 吗？'])
    await post('owner',text)
  assert.equal(called.length,0)
  assert.equal(admin.policy(now)?.used,0)
})

test('clearing, changing policy or starting a new topic drops previous GPT context',async t=>{
  const {post,called,admin,now}=automatic(t)
  await post('owner','讲讲物理')
  await post('owner','清空上下文')
  await post('owner','如何查询')
  admin.setGPTMode('manual',now)
  admin.setGPTMode('auto',now)
  await post('owner','再详细讲讲')
  await post('owner','怎么学习数学')
  assert.deepEqual(called,['讲讲物理','如何查询','再详细讲讲','怎么学习数学'])
})

test('auto follow-up context expires and a local turn breaks the chain',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const {post,called}=automatic(t)
  await post('owner','讲讲红色')
  t.mock.timers.tick(600001)
  await post('owner','如何查询')
  await post('owner','本地：这里看不到吗？')
  await post('owner','怎么查')
  assert.deepEqual(called,['讲讲红色','如何查询','怎么查'])
})

test('switching modes preserves the grant, budget and replay protection across restart',async t=>{
  const {file,admin,post,now,called,sent}=automatic(t,undefined,1)
  await post('owner','为什么？',false,'same-id')
  const original=admin.policy(now)!
  const second=new Directory(file,'bot')
  t.after(()=>second.close())
  assert.equal(second.policy(now)?.mode,'auto')
  second.setGPTMode('manual',now)
  await post('owner','为什么？')
  assert.equal(sent.at(-1).answer,'本地')
  second.setGPTMode('auto',now)
  assert.equal(admin.reserveGPT(1,original.version,'new',now),false)
  assert.equal(await post('owner','为什么？',false,'same-id'),'duplicate')
  await post('owner','为什么？')
  assert.match(sent.at(-1).answer,/上限/)
  assert.deepEqual(called,['为什么？'])
  assert.equal(admin.policy(now)?.used,1)
  admin.revoke(1)
  assert.throws(()=>second.setGPTMode('auto',now),/no gpt policy/)
  assert.equal(second.policy(now),undefined)
})

test('an earlier prefix-only installation migrates without opting in or losing usage',t=>{
  const file=join(workspace(t),'legacy.sqlite')
  const old=new Directory(file,'bot')
  old.redeem('dm','owner',old.issue('dm'),Date.now())
  old.enableGPT(1,20)
  const policy=old.policy()!
  old.reserveGPT(1,policy.version,'some-id',Date.now())
  old.close()
  const legacy=new DatabaseSync(file)
  legacy.exec('ALTER TABLE gpt_policy DROP COLUMN mode; ALTER TABLE gpt_policy DROP COLUMN vision; ALTER TABLE gpt_policy DROP COLUMN unlimited; DROP TABLE delivery')
  legacy.close()
  const upgraded=new Directory(file,'bot')
  t.after(()=>upgraded.close())
  assert.deepEqual({...upgraded.policy()},{...policy,mode:'manual',used:1})
  upgraded.setGPTMode('auto')
  assert.equal(upgraded.policy()?.cap,20)
  assert.equal(upgraded.policy()?.used,1)
  upgraded.enableGPT(1,10)
  assert.equal(upgraded.policy()?.mode,'manual')
})

test('unrelated English questions are not read as airport codes and new routes replace old ones',async t=>{
  const {post,called,sent}=automatic(t,async()=> '请选择出发日期。')
  await post('owner','How to use a camera?')
  assert.deepEqual(called,['How to use a camera?'])
  await post('owner','SFO 到 PVG 机票')
  assert.match(sent.at(-1).answer,/请选择出发日期/)
  await post('owner','那 LAX 到 HND 呢？')
  assert.match(called[2],/LAX → HND/)
  assert.doesNotMatch(called[2],/SFO|PVG/)
})

test('a mode switch cancels queued auto calls and suppresses the in-flight reply',async t=>{
  const gate=Promise.withResolvers<string>()
  const started=Promise.withResolvers<void>()
  const {admin,post,now,called,sent}=automatic(t,async()=>{started.resolve();return gate.promise})
  const first=post('owner','帮我分析第一条')
  await started.promise
  const second=post('owner','帮我分析第二条')
  admin.setGPTMode('manual',now)
  gate.resolve('late')
  assert.equal(await first,'unknown')
  await second
  assert.deepEqual(called,['帮我分析第一条'])
  assert.equal(sent.length,1)
  assert.match(sent[0].answer,/授权已变更/)
})

test('a copied numbered QQ follow-up gets the last GPT topic, not the preceding flight',async t=>{
  const {post,called,local,admin,now}=automatic(t,async()=> '主要风险是行业竞争。')
  await post('owner','你好鸭仔')
  await post('owner','你是一只什么样的鸭仔')
  await post('owner','你可以帮我查一下sfo到pvg的机票吗？')
  const topic='帮我分析一下 Cloudflare 未来五年的发展潜力。'
  await post('owner',topic)
  await post('owner','4. 那它最大的竞争对手是谁？')
  assert.equal(local.length,1)
  assert.equal(admin.policy(now)?.used,4)
  assert.equal(called[2],topic)
  assert.match(called[3],/Cloudflare/)
  assert.match(called[3],/主要风险是行业竞争/)
  assert.doesNotMatch(called[3],/SFO|PVG|机票|鸭仔/)
  assert.ok(called[3].endsWith('那它最大的竞争对手是谁？'))
})

test('a chain of short references retains the opening question until the topic changes',async t=>{
  const {post,called}=automatic(t,async()=> '需要分业务看。')
  await post('owner','请分析示例公司的业务')
  await post('owner','（四）请问它的优势是什么？')
  await post('owner','5、具体讲讲第二个')
  await post('owner','帮我推荐一部电影')
  await post('owner','6. 那它的导演是谁？')
  assert.equal(called.length,5)
  assert.match(called[1],/示例公司/)
  assert.match(called[2],/示例公司/)
  assert.match(called[2],/它的优势/)
  assert.equal(called[3],'帮我推荐一部电影')
  assert.match(called[4],/电影/)
  assert.doesNotMatch(called[4],/示例公司|它的优势/)
})

test('list markers do not defeat local-only routing or turn decimals into list items',async t=>{
  const {post,called}=automatic(t)
  await post('owner','分析月球轨道')
  await post('owner','4. 本地：那它有多大？')
  await post('owner','⑤ 记住：帮我买蓝色笔')
  await post('owner','- 那它的验证码是多少？')
  await post('owner','3.14 是什么数？')
  assert.deepEqual(called,['分析月球轨道','3.14 是什么数？'])
})

test('consecutive questions do not extend the ten minute lifetime of the original subject',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const {post,called}=automatic(t,async()=> '已回答')
  await post('owner','帮我分析原始主题')
  t.mock.timers.tick(300000)
  await post('owner','４．那它的主要风险是什么？')
  assert.match(called[1],/原始主题/)
  t.mock.timers.tick(300001)
  await post('owner','④ 详细解释一下')
  assert.match(called[2],/主要风险/)
  assert.doesNotMatch(called[2],/原始主题/)
})

test('a pronoun inside ordinary conversation does not by itself initiate a GPT request',async t=>{
  const {post,called,local}=automatic(t)
  await post('owner','请介绍这部电影')
  await post('owner','我很喜欢它')
  assert.deepEqual(called,['请介绍这部电影'])
  assert.equal(local[0].question,'我很喜欢它')
})

test('one model serves only the authorized group and owner without a visible model label',async t=>{
  const {admin,now,called,post,sent}=automatic(t,async()=> '【gPt】Nie～在呀！')
  assert.throws(()=>admin.configure({group:2},now),/gpt group/)
  await post('visitor','请分析旧主题',true)
  assert.equal(sent.at(-1).answer,'本地')
  admin.configure({group:3},now)
  await post('owner','帮我分析红苹果')
  await post('owner','帮我分析蓝莓',true)
  await post('visitor','帮我分析橘子',true)
  await post('owner','那它适合什么时候吃？',true)
  await post('visitor','它的产地是哪里？',true)
  await post('visitor','帮我分析香蕉')
  assert.equal(sent.at(-1).answer,'本地')
  assert.equal(called.length,5)
  assert.equal(admin.policy(now)?.used,5)
  assert.match(called[3],/蓝莓/)
  assert.doesNotMatch(called[3],/红苹果|橘子/)
  assert.match(called[4],/橘子/)
  assert.doesNotMatch(called[4],/红苹果|蓝莓/)
  for(const row of sent.slice(1,6)) assert.equal(row.answer,'Nie～在呀！')
  assert.equal(sent[4].targetId,'room')
  admin.configure({group:null},now)
  await post('owner','继续详细分析',true)
  assert.equal(sent.at(-1).answer,'本地')
  assert.equal(admin.policy(now)?.id,1)
})

test('group and search settings survive restart, revocation or reauthorization cannot grant another room',t=>{
  const {admin,file,now}=automatic(t)
  admin.configure({group:3,search:true},now)
  const other=new Directory(file,'bot')
  t.after(()=>other.close())
  assert.equal(other.policy(now)?.groupId,3)
  assert.equal(other.policy(now)?.search,1)
  assert.equal(admin.revoke(3),true)
  assert.equal(other.policy(now)?.groupId,null)
  assert.equal(admin.redeem('group','other',admin.issue('group',now),now),true)
  assert.equal(other.reserveGPT(4,other.policy(now)!.version,'test',now),false)
  admin.configure({group:4},now)
  admin.enableGPT(2,10,now)
  assert.equal(other.policy(now)?.groupId,null)
  assert.equal(other.policy(now)?.search,0)
})

test('search is opt-in and redacts local context, binding ids and credentials from providers',async t=>{
  const inputs:any[]=[]
  const {admin,post,now,sent,called}=automatic(t,async()=> '文档在这里 [1] https://made-up.invalid/',20,async req=>{
    inputs.push(req)
    return {sources:[{title:'公开资料',url:'https://example.org/docs',excerpt:'测试内容'}]}
  })
  await post('owner','查一下消息')
  assert.equal(inputs.length,0)
  admin.configure({group:3,search:true},now)
  await post('owner','记住：红苹果')
  await post('owner','本地：查一下苹果')
  await post('owner','查一下验证码')
  await post('owner','帮我查一下公开资料')
  assert.equal(sent.at(-1).answer,'文档在这里')
  await post('owner','请提供链接')
  assert.match(sent.at(-1).answer,/https:\/\/example.org\/docs/)
  assert.doesNotMatch(sent.at(-1).answer,/made-up|【GPT】/)
  assert.match(called.at(-1)!,/测试内容/)
  await post('visitor','帮我查一下公开资料')
  await post('visitor','查一下公开资料',true)
  assert.equal(inputs.length,2)
  assert.notEqual(inputs[0].session,inputs[1].session)
  assert.doesNotMatch(JSON.stringify(inputs),/红苹果|owner|visitor|room|验证码/)
  assert.equal(admin.policy(now)?.searches,2)
})

test('group and owner share a search cap. Flight clarification and live quotes do not call GPT',async t=>{
  const requests:any[]=[]
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T20:00:00Z')})
  const {admin,post,sent,now,called}=automatic(t,undefined,1,async req=>{
    requests.push(req)
    return {text:'测试报价'}
  })
  admin.configure({group:3,search:true},now)
  await post('owner','直接帮我查一下sfo到pvg的实时机票价格。')
  assert.match(sent.at(-1).answer,/哪天出发/)
  assert.equal(requests.length,0)
  await post('owner','2027 年 1 月 15 日、单程、1 名成人、经济舱')
  assert.equal(sent.at(-1).answer,'测试报价')
  assert.deepEqual(requests[0],{kind:'flight',trip:{route:'SFO → PVG',depart:'2027-01-15',adults:1,cabin:'M',round:false,direct:false}})
  await post('guest','查一下最新天气',true)
  assert.match(sent.at(-1).answer,/上限/)
  assert.equal(requests.length,1)
  assert.equal(called.length,0)
  assert.equal(admin.policy(now)?.searches,1)
  assert.equal(admin.policy(now)?.used,0)
})

test('search outage never produces a model-invented fare and in-flight revocation suppresses search output',async t=>{
  const gate=Promise.withResolvers<void>()
  const started=Promise.withResolvers<void>()
  const {admin,post,now,called,sent}=automatic(t,undefined,10,async req=>{
    if(req.kind==='flight') throw Error('hidden detail')
    started.resolve()
    await gate.promise
    return {sources:[{title:'late',excerpt:'late',url:'https://example.org/'}]}
  })
  admin.configure({group:3,search:true},now)
  await post('owner','查一下 SFO 到 PVG 明天单程的机票')
  assert.match(sent.at(-1).answer,/未取得可核实的票价/)
  assert.doesNotMatch(sent.at(-1).answer,/hidden/)
  const late=post('guest','帮我查一下新闻',true)
  await started.promise
  admin.configure({search:false},now)
  gate.resolve()
  assert.equal(await late,'unknown')
  assert.equal(sent.length,1)
  assert.equal(called.length,0)
})

test('local unlimited mode lifts both caps for the owner and invited group, without bypassing permissions or replays',async t=>{
  const {post,admin,now,file,sent,called}=automatic(t,async()=> '回答',20,
    async()=>({sources:[{title:'test',url:'https://example.org',excerpt:'示例'}]}))
  admin.configure({group:3,search:true},now)
  admin.configure({unlimited:true},now)
  admin.configure({vision:true},now)
  for(let i=0;i<46;i++){
    const group=i%2===0
    assert.equal(await post(group?'member':'owner','帮我查一下公开资料',group,String(i)),'sent')
    assert.match(sent.at(-1).answer,/回答/)
  }
  assert.equal(admin.policy(now)?.used,46)
  assert.equal(admin.policy(now)?.searches,46)
  assert.equal(await post('owner','帮我查一下公开资料',false,'45'),'duplicate')
  assert.equal(await post('stranger','帮我查一下公开资料',false,'new'),'ignored')
  const other=new Directory(file,'bot')
  t.after(()=>other.close())
  const policy=other.policy(now)!
  assert.equal(policy.unlimited,1)
  assert.equal(policy.vision,1)
  assert.equal(policy.groupId,3)
  assert.equal(other.reserveGPT(2,policy.version,'visitor',now),false)
  assert.equal(other.reserveGPT(1,policy.version,'45',now),false)
  assert.equal(other.reserveGPT(1,policy.version,'45',now,'search'),false)
  other.configure({unlimited:false},now)
  await post('owner','帮我查一下公开资料',false,'after')
  assert.match(sent.at(-1).answer,/上限/)
  assert.equal(called.length,46)
  assert.equal(other.policy(now)?.cap,20)
  other.enableGPT(1,5,now)
  assert.equal(other.policy(now)?.vision,0)
  assert.equal(other.policy(now)?.unlimited,0)
})

test('private ping replies even during inference, and a burst of DMs no longer vanishes',async t=>{
  const entered=Promise.withResolvers<void>(),wait=Promise.withResolvers<string>()
  const {admin,post,sent}=automatic(t,async()=>{entered.resolve();return wait.promise})
  const first=post('owner','帮我解释一个问题')
  await entered.promise
  assert.equal(admin.delivery(1)?.state,'pending')
  assert.equal(await post('owner','测试连接'),'sent')
  assert.match(sent[0].answer,/私聊已连接/)
  assert.equal(admin.delivery(1)?.state,'sent')
  wait.resolve('回答')
  await first
  for(let i=0;i<12;i++) assert.equal(await post('owner','你好'),'sent')
  assert.equal(sent.length,14)
  assert.equal(admin.policy()?.used,1)
  admin.revoke(1)
  assert.equal(admin.delivery(1),undefined)
})

test('queued private turn times out promptly and cannot run later or consume quota',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const entered=Promise.withResolvers<void>(),wait=Promise.withResolvers<string>()
  const {post,sent,admin}=automatic(t,async()=>{entered.resolve();return wait.promise})
  const first=post('owner','帮我写一篇文章')
  await entered.promise
  const second=post('owner','帮我写另一篇文章')
  t.mock.timers.tick(25000)
  assert.equal(await second,'sent')
  assert.match(sent[0].answer,/排队超时/)
  wait.resolve('第一篇')
  await first
  assert.equal(admin.policy()?.used,1)
  assert.equal(sent.length,2)
})
