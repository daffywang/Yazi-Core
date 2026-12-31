import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,writeFileSync,readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { combined } from '../src/qq-combined.ts'
import { Directory } from '../src/qq-access.ts'
import { openClawGPT, gptText, type AskGPT } from '../src/openclaw-gpt.ts'

function workspace(t:any){
  const dir=mkdtempSync(join(tmpdir(),'yazi cloud-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

function fixture(t:any,invoke?:AskGPT){
  const file=join(workspace(t),'test.sqlite')
  const admin=new Directory(file,'bot')
  const db=new Directory(file,'bot')
  let n=0
  const now=Date.now()
  const called:string[]=[],local:any[]=[],sent:any[]=[]
  const hub=combined({app:'bot',access:db,clock:()=>now,path:':memory:',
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
  assert.deepEqual(sent.at(-1),{scope:'c2c',targetId:'owner',msgId:'request',answer:'【GPT】你好'})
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
