import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { qqProfile } from '../src/qq-profile.ts'
import { ollama } from '../src/ollama.ts'

function run(code:string){
  return spawnSync(process.execPath,['--input-type=module','-e',`
    globalThis.fetch=async(url,init)=>{ ${code} }
    await import('./src/warmup.ts')
  `],{encoding:'utf8',timeout:5000})
}

test('QQ probe uses a short generation and the same model settings as chat',async()=>{
  const r=run("console.log(init.body); return Response.json({message:{content:JSON.stringify({reply:'OK'})}})")
  assert.equal(r.status,0)
  const probe=JSON.parse(r.stdout.split('\n')[1])
  assert.equal(probe.options.num_predict,96)
  assert.equal(probe.options.num_ctx,qqProfile.context)
  const model=ollama(async(_,init)=>{
    const chat=JSON.parse(String(init.body))
    assert.equal(chat.options.num_ctx,probe.options.num_ctx)
    assert.equal(chat.model,probe.model)
    assert.equal(chat.keep_alive,probe.keep_alive)
    assert.equal(chat.options.num_predict,qqProfile.predict)
    return Response.json({message:{content:JSON.stringify({reply:'OK'})}})
  },'qq')
  assert.equal(await model({facts:[],question:'你好'}),'OK')
})
test('warmup fails cleanly before QR login when Ollama is unavailable',()=>{
  for(const [code,pattern] of [
    ["throw new DOMException('delay','TimeoutError')",/180 秒/],
    ["return new Response('requires more system memory',{status:500})",/内存/],
    ["return Response.json({message:{content:''}})",/有效文字/],
    ["throw new TypeError('connection refused')",/连接本机/]
  ] as const){
    const r=run(code)
    assert.equal(r.status,1)
    assert.match(r.stderr,pattern)
    assert.doesNotMatch(r.stderr,/node:internal/)
  }
})
