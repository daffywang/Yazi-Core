import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { selectQQProfile } from '../src/qq-profile.ts'

const gb=1024**3
test('8 GiB Mac uses 4B, higher memory uses 8B, allow only explicit local overrides',()=>{
  assert.deepEqual(selectQQProfile(8*gb),{model:'qwen3:4b',context:4096,predict:192,size:'2.5 GB'})
  assert.equal(selectQQProfile(16*gb).model,'qwen3:8b')
  assert.equal(selectQQProfile(8*gb,'qwen3:8b').context,8192)
  assert.equal(selectQQProfile(16*gb,'qwen3:4b').context,4096)
  assert.throws(()=>selectQQProfile(8*gb,'remote:cloud'))
})
test('QQ startup checks the selected model even if only that model is present',()=>{
  const check=(name:string)=>spawnSync(process.execPath,['--input-type=module','-e',`
    process.argv.push('--doctor','--qq')
    globalThis.fetch=async()=>Response.json({models:[{name:'${name}'}]})
    await import('./src/chat.ts')
  `],{encoding:'utf8',env:{...process.env,YAZI_QQ_MODEL:'qwen3:4b'}})
  const ok=check('qwen3:4b')
  assert.equal(ok.status,0)
  assert.match(ok.stdout,/qwen3:4b/)
  assert.equal(check('qwen3:8b').status,1)
})
