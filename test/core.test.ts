import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Core, type Model } from '../src/core.ts'
import { qqEvent } from '../src/qq.ts'
import { ollama } from '../src/ollama.ts'

let seq = 0
function msg(text='你好',sender='a',group='g') {
  return {bot:'b', id:String(++seq), group, sender, text, mentioned:true}
}
const save='记住群约定：周六三点打球'
function setup(model:Model=async ({facts})=>facts.join(',')||'没有记录',path=':memory:',role='duck'){
  const core=new Core({bot:'b',groups:['g','h'],role,path,model})
  const replies:string[]=[]
  const ask=async (e:ReturnType<typeof msg>)=>{
    let answer=''
    await core.handle(e,async text=>{replies.push(text);answer=text})
    return answer
  }
  return {core,ask,replies}
}

test('A01 concurrent replies stay with their original recipient',async ()=>{
  const {ask}=setup(async ({question})=>question)
  assert.deepEqual(await Promise.all([ask(msg('甲')),ask(msg('乙','b2'))]),['甲','乙'])
})
test('A02 only trusted mentions in allowed rooms',async ()=>{
  let calls=0
  const {ask,replies}=setup(async()=>String(++calls))
  for(const e of [msg('hi','','g'),msg('hi','a','x'),{...msg('@鸭仔'),mentioned:false},{...msg(),bot:'x'},msg('hi','b')]) await ask(e)
  assert.deepEqual([calls,replies.length],[0,0])
})
test('A03 ten concurrent deliveries result in one saved fact and reply',async ()=>{
  const {ask,replies}=setup()
  const e=msg(save)
  await Promise.all(Array.from({length:10},()=>ask(e)))
  assert.equal(replies.length,1)
  assert.equal((await ask(msg('群约定'))).split('打球').length,2)
})
test('A04–06 restart, cross-group and role isolation, author deletion',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'yazi-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'test.sqlite')
  const first=setup(undefined,path)
  const e=msg(save)
  assert.match(await first.ask(e),/#1/)
  first.core.close()
  const {ask,core}=setup(undefined,path)
  const other=setup(undefined,path,'cat')
  assert.equal(await ask(e),'')
  assert.match(await ask(msg('何时打球','other')),/周六/)
  assert.doesNotMatch(await ask(msg('问','a','h')),/周六/)
  assert.doesNotMatch(await other.ask(msg('问')), /周六/)
  assert.match(await ask(msg('忘记群约定 1','other')),/无权/)
  assert.match(await ask(msg('忘记群约定 1')),/已删除/)
  assert.equal(await ask(msg('何时打球','other')),'没有记录')
  core.close();other.core.close()
})
test('A07–09 private data, desktop actions and live queries',async ()=>{
  const {ask}=setup(async()=>assert.fail('must not infer'))
  assert.match(await ask(msg('查看主人私人日程')),/权限/)
  assert.match(await ask(msg('执行命令 ls')),/权限/)
  assert.match(await ask(msg('今天实时天气')),/联网/)
  assert.match(await ask(msg('记住群约定：密码 123')),/拒绝/)
})
test('A08 failed send is not retried and inference errors are redacted',async ()=>{
  const {core,ask}=setup(async()=>{throw Error('secret')})
  const e=msg()
  assert.equal(await core.handle(e,async()=>{throw Error('network')}),'unknown')
  assert.equal(await ask(e),'')
  assert.match(await ask(msg()),/暂时/)
})
test('A08 per sender rate limit isolates other users',async ()=>{
  const {ask}=setup()
  for(let i=0;i<5;i++) await ask(msg())
  assert.match(await ask(msg()),/稍后/)
  assert.equal(await ask(msg()),'')
  assert.equal(await ask(msg('问','other')),'没有记录')
})
test('QQ fixtures reject ordinary messages, bots and missing identity',()=>{
  const d={id:'1',group_openid:'g',author:{member_openid:'a'},content:'hi'}
  const t='GROUP_AT_MESSAGE_CREATE'
  assert.equal(qqEvent('b',{t:'GROUP_MESSAGE_CREATE',d}),null)
  assert.equal(qqEvent('b',{t,d:{...d,author:{...d.author,bot:true}}}),null)
  assert.equal(qqEvent('b',{t,d:{...d,author:{}}}),null)
  assert.equal(qqEvent('b',{t,d})?.sender,'a')
})
test('Ollama request stays on loopback and carries no tools',async ()=>{
  const model=ollama(async (url,init)=>{
    assert.equal(url,'http://127.0.0.1:11434/api/chat')
    assert.equal(init.redirect,'error')
    const body=JSON.parse(String(init.body))
    assert.equal(body.tools,undefined)
    assert.equal(body.model,'qwen3:8b')
    return Response.json({message:{content:JSON.stringify({reply:'好'})}})
  })
  assert.equal(await model({facts:[],question:'hi'}),'好')
})
