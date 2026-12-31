import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Core } from '../src/core.ts'
import { dispatch } from '../src/qq.ts'
import { ollama } from '../src/ollama.ts'

function frame(id:string,group:string,content='hi'){
  return {t:'GROUP_AT_MESSAGE_CREATE',d:{id,group_openid:group,content,author:{member_openid:'u'}}}
}

test('reply target captured before caller mutates the original payload',async t=>{
  const core=new Core({path:':memory:',bot:'b',groups:['a','c'],role:'duck',
    model:async()=> 'reply to another room'})
  t.after(()=>core.close())
  const targets:string[]=[]
  const input=frame('1','a')
  const first=dispatch(core,'b',input,async to=>{targets.push(to.group+to.message)})
  input.d.group_openid='c'
  await Promise.all([first,dispatch(core,'b',frame('2','c'),async to=>{targets.push(to.group+to.message)})])
  assert.deepEqual(targets.sort(),['a1','c2'])
})
test('overload refuses the eleventh outstanding inference',async t=>{
  const core=new Core({path:':memory:',bot:'b',groups:['a'],role:'duck',model:async()=> 'ok'})
  t.after(()=>core.close())
  const replies:string[]=[]
  await Promise.all(Array.from({length:11},(_,i)=>{
    const f=frame(String(i),'a')
    f.d.author.member_openid='user'+i
    return dispatch(core,'b',f,async(_,text)=>{replies.push(text)})
  }))
  assert.equal(replies.filter(v=>v==='ok').length,10)
  assert.equal(replies.filter(v=>v.includes('稍后')).length,1)
})
test('model input has only the selected room facts and question',async t=>{
  const calls:unknown[]=[]
  const core=new Core({path:':memory:',bot:'b',groups:['a','c'],role:'duck',
    model:async input=>{calls.push(input);return 'ok'}})
  t.after(()=>core.close())
  for(const f of [frame('1','a','记住群约定：隔离标记'),frame('2','c'),frame('3','a','忘记群约定 1'),frame('4','a')]){
    await dispatch(core,'b',f,async()=>{})
  }
  assert.deepEqual(calls,Array(2).fill({question:'hi',facts:[]}))
})
test('failed Ollama transport does not retry or fall back',async()=>{
  let n=0
  const model=ollama(async()=>{n++;return new Response(null,{status:503})})
  await assert.rejects(model({question:'hi',facts:[]}))
  assert.equal(n,1)
})
