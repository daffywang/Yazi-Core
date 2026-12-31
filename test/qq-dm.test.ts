import test from 'node:test'
import assert from 'node:assert/strict'
import { QQBot } from '@tencent-connect/qqbot-nodejs'
import { dispatchEvent } from '@tencent-connect/qqbot-nodejs/protocol'
import { session } from '../src/qq-session.ts'

const dm='C2C_MESSAGE_CREATE'
const at='GROUP_AT_MESSAGE_CREATE'
let seq=0
function message(content:string,user='one'){
  return {id:String(++seq),content,timestamp:new Date().toISOString(),author:{user_openid:user}}
}
function fixture(mode:'dm'|'group'='dm'){
  const replies:unknown[]=[]
  const inputs:unknown[]=[]
  const handler=session({mode,app:'bot',code:'abc123',path:mode==='dm'?'/does-not-exist/no.sqlite':':memory:',
    model:async input=>{inputs.push(input);return input.facts.join()||'你好'},
    send:async(target,text)=>{replies.push([target,text])}})
  return {...handler,replies,inputs}
}

test('C2C from Tencent SDK binds only once and replies to the bound user and original message',async t=>{
  const bot=new QQBot({appId:'bot',appSecret:'fixture'})
  const s=fixture()
  t.after(()=>s.close())
  const states:string[]=[]
  bot.on('message',async(_ctx,m)=>{states.push(await s.receive(m.rawEventType,m.raw))})
  const hello=message('你好')
  for(const d of [message('hi'),message('绑定 wrong'),message('绑定 abc123'),message('绑定 abc123','two'),message('hi','two'),hello,hello]){
    const ev=dispatchEvent(dm,d,'bot',console)
    assert.equal(ev.action,'message')
    if(ev.action==='message') await (bot as any).handleInboundMessage(ev.msg)
  }
  assert.deepEqual(states,['ignored','ignored','paired','ignored','ignored','sent','duplicate'])
  assert.deepEqual(s.replies,[[{scope:'c2c',targetId:'one',msgId:hello.id},'你好']])
  assert.deepEqual(s.inputs,[{question:'你好',facts:[]}])
})

test('modes reject each other, malformed identities, bots and expired messages',async t=>{
  const a=fixture(),b=fixture('group')
  t.after(()=>{a.close();b.close()})
  const pair=message('绑定 abc123')
  const group={...pair,group_openid:'one',author:{member_openid:'one'}}
  assert.equal(await b.receive(dm,pair),'ignored')
  assert.equal(await a.receive(at,group),'ignored')
  for(const d of [group,{...pair,author:{...pair.author,bot:true}},{...pair,timestamp:'2000-01-01'},message('绑定 abc123','')]){
    assert.equal(await a.receive(dm,d),'ignored')
  }
  assert.equal(await b.receive(at,group),'paired')
  assert.equal(await a.receive(dm,pair),'paired')
  assert.equal(await b.receive(dm,message('hello')),'ignored')
  assert.equal(await a.receive(at,{...group,content:'hello'}),'ignored')
  assert.deepEqual([...a.inputs,...b.inputs,...a.replies,...b.replies],[])
})

test('DM test ping bypasses inference and private test facts disappear when the session stops',async t=>{
  const a=fixture()
  await a.receive(dm,message('绑定 abc123'))
  await a.receive(dm,message('测试连接'))
  assert.equal(a.inputs.length,0)
  assert.match(JSON.stringify(a.replies),/私聊已连接/)
  await a.receive(dm,message('记住：周末骑车'))
  await a.receive(dm,message('周末做什么'))
  assert.deepEqual(a.inputs,[{question:'周末做什么',facts:['周末骑车']}])
  a.close()
  const b=fixture()
  t.after(()=>b.close())
  await b.receive(dm,message('绑定 abc123'))
  await b.receive(dm,message('周末做什么'))
  assert.deepEqual(b.inputs,[{question:'周末做什么',facts:[]}])
})
