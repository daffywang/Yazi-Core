import test from 'node:test'
import assert from 'node:assert/strict'
import { session } from '../src/qq-session.ts'
import { ollama } from '../src/ollama.ts'

function result(reply:string) {
  return {done:true,done_reason:'stop',message:{
    thinking:'PRIVATE_MARKER',content:JSON.stringify({reply})
  }}
}
const greeting={question:'你好',facts:[]}

test('greeting is a plain user turn, and only the final reply is displayed',async()=>{
  const model=ollama(async(_,init)=>{
    const body=JSON.parse(String(init.body))
    assert.equal(body.think,false)
    assert.equal(body.stream,false)
    assert.equal(body.messages.length,2)
    assert.deepEqual(body.messages.at(-1),{role:'user',content:'你好'})
    assert.equal(body.format.additionalProperties,false)
    assert.deepEqual(body.format.required,['reply'])
    return Response.json(result('Nie～你好呀！'))
  },'qq')
  assert.equal(await model(greeting),'Nie～你好呀！')
})

test('rejects incomplete, unstructured, wrapped or analytical output',async()=>{
  const bad=[
    {message:{content:'首先，用户的消息是：{"question":"你好","facts":[]}'}},
    {...result('半句话'),done_reason:'length'},
    {...result('半句话'),done:false},
    {message:{content:'{"reply":"截断'}},
    {message:{content:'{"reply":"你好","analysis":"PRIVATE_MARKER"}'}},
    result('首先，用户的消息是“你好”，我应该……'),
    result('作为鸭仔，我需要：分析输入。'),
    result('{"question":"你好","facts":[]}'),
    result('The user said hello. I should respond briefly.'),
    result('<think>PRIVATE_MARKER</think>你好'),
    result('  ')
  ]
  for(const body of bad){
    const model=ollama(async()=>Response.json(body),'qq')
    await assert.rejects(model(greeting))
  }
})

for(const mode of ['dm','group'] as const) {
  test(mode+' uses only authorized records, no raw analysis reaches QQ, no replay',async t=>{
    const sent:string[]=[]
    const calls:any[]=[]
    const model=ollama(async(_,init)=>{
      calls.push(JSON.parse(String(init.body)))
      if(calls.length===1) return Response.json({done_reason:'length',message:{content:'PRIVATE_MARKER'}})
      if(calls.length===2) return Response.json(result('4'))
      return Response.json(result('周六见面。'))
    },'qq')
    const s=session({mode,app:'bot',path:':memory:',code:'abc123',model,
      send:async(_,text)=>{sent.push(text)}})
    t.after(()=>s.close())
    const post=(id:string,content:string)=>s.receive(mode==='dm'?'C2C_MESSAGE_CREATE':'GROUP_AT_MESSAGE_CREATE',
      {id,content,timestamp:new Date().toISOString(),...(mode==='dm'?{author:{user_openid:'u'}}:
        {group_openid:'g',author:{member_openid:'u'}})})
    assert.equal(await post('1','绑定 abc123'),'paired')
    await post('2','你好')
    assert.equal(await post('2','你好'),'duplicate')
    await post('3','2+2 等于多少？')
    await post('4',mode==='dm'?'记住：周六见面':'记住群约定：周六见面')
    await post('5','哪天见面？')
    assert.equal(calls.length,3)
    assert.equal(sent.length,4)
    assert.doesNotMatch(sent.join(''),/PRIVATE_MARKER/)
    assert.match(sent[0],/完整|重试/)
    assert.equal(sent[1],'4')
    assert.equal(sent[3],'周六见面。')
    assert.equal(calls[2].messages.at(-1).content,'哪天见面？')
    assert.match(JSON.stringify(calls[2].messages),/周六见面/)
    assert.doesNotMatch(calls[2].messages[0].content,/周六见面/)
  })
}
