import test from 'node:test'
import assert from 'node:assert/strict'
import { session } from '../src/qq-session.ts'
import { QQBot } from '@tencent-connect/qqbot-nodejs'
import { dispatchEvent } from '@tencent-connect/qqbot-nodejs/protocol'
import { qrConnect } from '@tencent-connect/qqbot-connector'

const mention='GROUP_AT_MESSAGE_CREATE'
const start=Date.now()
const stamp=new Date(start).toISOString()
function msg(id:string,content:string,group_openid='g'){
  return {id,content,group_openid,timestamp:stamp,author:{member_openid:'friend'}}
}
function fixture(){
  let now=start
  const replies:unknown[]=[]
  const s=session({app:'test',code:'abc',path:':memory:',clock:()=>now,
    model:async ({question})=>question,
    send:async(target,text)=>{replies.push([target,text])}})
  return {...s,replies,advance:(delta:number)=>{now+=delta}}
}
test('Tencent SDK dispatch to message callback, bind and passive reply only',async t=>{
  assert.equal(typeof qrConnect,'function')
  const bot=new QQBot({appId:'test',appSecret:'fixture'})
  const s=fixture()
  t.after(()=>s.close())
  const states:string[]=[]
  bot.on('message',async(_ctx,m)=>{states.push(await s.receive(m.rawEventType,m.raw))})
  for(const d of [msg('1','你好'),msg('2','绑定 abc'),msg('3','你好'),msg('3','你好'),msg('4','你好','other')]){
    const ev=dispatchEvent(mention,d,'test',console)
    assert.equal(ev.action,'message')
    if(ev.action==='message') await (bot as any).handleInboundMessage(ev.msg)
  }
  assert.deepEqual(states,['ignored','paired','sent','duplicate','ignored'])
  assert.deepEqual(s.replies,[[{scope:'group',targetId:'g',msgId:'3'},'你好']])
})
test('wrong code, ordinary text, bot, expired code and stale events never activate',async()=>{
  const s=fixture()
  const pair=msg('1','绑定 abc')
  assert.equal(await s.receive(mention,msg('2','绑定 other')),'ignored')
  assert.equal(await s.receive('GROUP_MESSAGE_CREATE',pair),'ignored')
  assert.equal(await s.receive(mention,{...pair,author:{...pair.author,bot:true}}),'ignored')
  s.advance(91000)
  assert.equal(await s.receive(mention,pair),'ignored')
  s.advance(510000)
  assert.equal(await s.receive(mention,{...pair,timestamp:new Date(start+601000).toISOString()}),'ignored')
  assert.equal(s.replies.length,0)
})
