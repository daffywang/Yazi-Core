import test from 'node:test'
import assert from 'node:assert/strict'
import { combined } from '../src/qq-combined.ts'

const c2c='C2C_MESSAGE_CREATE'
const at='GROUP_AT_MESSAGE_CREATE'
type Sent={scope:string,targetId:string,msgId:string,text:string}
function fixture(){
  let now=Date.now()
  let n=0,active=0,peak=0
  const sent:Sent[]=[]
  const calls:any[]=[]
  const hub=combined({app:'bot',path:':memory:',clock:()=>now,
    model:async input=>{
      calls.push(input)
      active++
      peak=Math.max(active,peak)
      await new Promise(r=>setTimeout(r,5))
      active--
      return '答复'+input.question
    },
    send:async (target,text)=>{sent.push({...target,text})}
  })
  function post(who:string,content:string,group='',type=group?at:c2c,id=String(++n)){
    return hub.receive(type,{id,content,timestamp:new Date(now).toISOString(),
      ...(group?{group_openid:group,author:{member_openid:who}}:{author:{user_openid:who}})})
  }
  return {hub,post,sent,calls,peak:()=>peak,advance:(delta:number)=>{now+=delta}}
}
test('one group and two private accounts interleave without sharing output, records, or history',async t=>{
  const {hub,post,sent,calls,peak}=fixture()
  t.after(()=>hub.close())
  const a=hub.issue('dm'),b=hub.issue('dm'),g=hub.issue('group')
  assert.notEqual(a,b)
  assert.equal(await post('a','绑定 '+a),'paired')
  assert.equal(await post('b','绑定 '+b),'paired')
  assert.equal(await post('a','绑定 '+g,'a'),'paired')
  await Promise.all([post('a','记住：青色'),post('b','记住：红色'),post('a','记住群约定：打球','a')])
  await Promise.all([post('a','甲问','','C2C_MESSAGE_CREATE','same'),
    post('b','乙问','','C2C_MESSAGE_CREATE','same'),post('a','群问','a',at,'same')])
  assert.equal(peak(),1)
  assert.deepEqual(sent.slice(3).map(s=>[s.scope,s.targetId,s.msgId,s.text]).sort(),[
    ['c2c','a','same','答复甲问'],['c2c','b','same','答复乙问'],['group','a','same','答复群问']])
  await Promise.all([post('a','甲追问'),post('b','乙追问'),post('b','群追问','a')])
  assert.deepEqual(calls.find(i=>i.question==='甲追问'),{question:'甲追问',facts:['青色'],history:[{question:'甲问',reply:'答复甲问'}]})
  assert.deepEqual(calls.find(i=>i.question==='乙追问'),{question:'乙追问',facts:['红色'],history:[{question:'乙问',reply:'答复乙问'}]})
  assert.deepEqual(calls.find(i=>i.question==='群追问'),{question:'群追问',facts:['打球']})
  await post('a','忘记 1')
  await post('a','再问')
  assert.deepEqual(calls.at(-1),{question:'再问',facts:[]})
})
test('invitations are scope-bound, one-use, expiring and never reach the model',async t=>{
  const {hub,post,advance,calls}=fixture()
  t.after(()=>hub.close())
  const dm=hub.issue('dm'),group=hub.issue('group')
  assert.equal(await post('a','绑定 '+group),'ignored')
  assert.equal(await post('a','绑定 '+dm,'g'),'ignored')
  assert.equal(await post('a','绑定 '+group,'g','GROUP_MESSAGE_CREATE'),'ignored')
  const race=await Promise.all([post('a','绑定 '+dm),post('b','绑定 '+dm)])
  assert.deepEqual(race.sort(),['ignored','paired'])
  assert.equal(await post('a','绑定 '+group,'g'),'paired')
  assert.equal(await post('b','在吗','other'),'ignored')
  assert.equal(await post('a','在吗','g','GROUP_MESSAGE_CREATE'),'ignored')
  const expired=hub.issue('dm')
  advance(600001)
  assert.equal(await post('other','绑定 '+expired),'ignored')
  assert.equal(await post('c','绑定 '+hub.issue('dm')),'paired')
  assert.equal(await post('c','绑定 '+dm),'ignored')
  assert.equal(calls.length,0)
  assert.equal(await post('c','你好'),'sent')
  assert.equal(await post('a','你好','g'),'sent')
})

test('DM follow-ups are bounded to three turns and clear independently',async t=>{
  const {hub,post,calls}=fixture()
  t.after(()=>hub.close())
  await post('a','绑定 '+hub.issue('dm'))
  await post('b','绑定 '+hub.issue('dm'))
  await post('b','继续聊')
  for(const q of ['一','二','三','四','五']) await post('a',q)
  assert.deepEqual(calls.at(-1).history.map((h:any)=>h.question),['二','三','四'])
  await post('b','清空上下文')
  await post('b','问题')
  assert.equal(calls.at(-1).history,undefined)
})
