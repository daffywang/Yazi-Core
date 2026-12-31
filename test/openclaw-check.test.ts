import test from 'node:test'
import assert from 'node:assert/strict'
import { checkConfig,readAnswer } from '../src/openclaw-check.ts'
import { InvalidReply } from '../src/ollama.ts'

const make=(text:string)=>({ok:true,capability:'model.run',provider:'ollama',transport:'local',
  model:'qwen3:4b',outputs:[{text,mediaUrl:null}]})
const good=make(JSON.stringify({reply:'5'}))

test('the OpenClaw check uses loopback with the QQ schema and a 4K context',()=>{
  const {ollama}=checkConfig().models.providers
  assert.equal(ollama.baseUrl,'http://127.0.0.1:11434')
  assert.equal(ollama.api,'ollama')
  const [model]=ollama.models
  assert.equal(model.id,good.model)
  assert.equal(model.params.think,false)
  assert.equal(model.params.num_ctx,4096)
  assert.deepEqual(model.params.format.required,['reply'])
  assert.equal(model.params.format.additionalProperties,false)
})

test('only the selected local result is decoded, extra CLI metadata stays private',()=>{
  assert.equal(readAnswer(JSON.stringify({...good,thinking:'PRIVATE_MARKER'})),'5')
  const other=make(JSON.stringify({reply:'Nie～我在呀！'}))
  assert.equal(readAnswer(JSON.stringify(other)),'Nie～我在呀！')
  for(const diff of [{ok:false},{capability:'chat'},{provider:'other'},{transport:'gateway'},
    {model:'other'},{outputs:[]},{outputs:[...good.outputs,...other.outputs]}]){
    assert.throws(()=>readAnswer(JSON.stringify({...good,...diff})),InvalidReply)
  }
})

test('rejects unstructured, truncated, multiline, analytical or control text, never takes the last line',()=>{
  assert.throws(()=>readAnswer('status\n'+JSON.stringify(good)),InvalidReply)
  for(const raw of ['首先，用户的问题是…\n5','5','{"reply":"5"', '{"reply":"5","analysis":"hidden"}',
    ...['5\n6','<think>PRIVATE</think>5','首先，用户的问题是…','用户要求只输出数字。','最终回答：5',
      '我需要计算这个问题。','\u001b[31m5','x'.repeat(121)].map(reply=>JSON.stringify({reply}))]){
    assert.throws(()=>readAnswer(JSON.stringify(make(raw))),InvalidReply)
  }
})
