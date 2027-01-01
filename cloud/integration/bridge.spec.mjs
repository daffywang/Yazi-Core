import { env,exports } from 'cloudflare:workers'
import { runInDurableObject,runDurableObjectAlarm } from 'cloudflare:test'
import { test,expect } from 'vitest'
import { proof } from '../../src/relay-auth.ts'
import { createHash } from 'node:crypto'

test('authenticated outbound relay grants a single event to a live Mac, rejects replay and respects revocation',async()=>{
  await env.RECEIPTS.prepare('CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,bucket TEXT,at INTEGER,state TEXT)').run()
  const p=JSON.parse(env.YAZI_ROOMS)
  const url='https://example.test'
  const upgrade=token=>exports.default.fetch(url+'/relay',{headers:{upgrade:'websocket','sec-websocket-protocol':'yazi22, '+token}})
  expect((await upgrade('bogus')).status).toBe(401)
  expect((await upgrade(proof(env.QQ_APP_SECRET,p))).status).toBe(409)
  const challenged=await exports.default.fetch(url+'/qq/'+p.route,{method:'POST',body:JSON.stringify({op:13,d:{plain_token:'handshake',event_ts:String(Math.floor(Date.now()/1000))}})})
  expect(challenged.status).toBe(200)
  const token=proof(env.QQ_APP_SECRET,p)
  const res=await upgrade(token)
  expect(res.status).toBe(101)
  const ws=res.webSocket
  const received=[]
  const got=new Promise(resolve=>{
    ws.addEventListener('message',evt=>{
      if(evt.data==='connected')return
      const data=JSON.parse(evt.data)
      if(data.type==='offer'){
        expect(Object.keys(data).sort()).toEqual(['id','type'])
        ws.send(JSON.stringify({type:'ready',id:data.id}))
      }else if(data.type==='event'){received.push(data.body);resolve()}
    })
  })
  ws.accept()
  expect((await upgrade(token)).status).toBe(409)
  const key=createHash('sha256').update(JSON.stringify(['router',p.appId,p.route])).digest('hex')
  const hub=env.HUB.getByName(key)
  expect(await hub.dispatch({bucket:'member',macOnly:true},{body:'one'})).toBe('mac')
  await got
  expect(received).toEqual(['one'])
  const closed=new Promise(resolve=>ws.addEventListener('close',resolve))
  ws.send('revoke')
  await closed
  expect((await upgrade(proof(env.QQ_APP_SECRET,p))).status).toBe(403)
  expect(await hub.dispatch({bucket:'member',macOnly:true},{})).toBe('denied')
})
test('encrypted recent turns persist within one isolated object and expire on alarm',async()=>{
  const stub=env.HUB.getByName('expiry')
  await runInDurableObject(stub,async (obj,state)=>{
    await obj.sessions.append('person','测试问题','测试回答')
    const row=state.storage.sql.exec('SELECT * FROM turns').one()
    expect(row.packet).not.toContain('测试')
    expect(obj.sessions.read('person')[0].question).toBe('测试问题')
    expect(obj.sessions.read('other')).toEqual([])
    expect(await state.storage.getAlarm()).toBeGreaterThan(Date.now())
    state.storage.sql.exec('UPDATE turns SET until_ms=1')
  })
  expect(await runDurableObjectAlarm(stub)).toBe(true)
  await runInDurableObject(stub,(_,state)=>{
    expect(state.storage.sql.exec('SELECT count(*) AS n FROM turns').one().n).toBe(0)
  })
})

import { deliver } from '../standby.mjs'
import { policyDigest,retirement } from '../../src/relay-auth.ts'
test('isolated cloud conversations use only four completed exchanges, suppress sensitive inputs, and honor clearing',async()=>{
  const stub=env.HUB.getByName('turns')
  await runInDurableObject(stub,async obj=>{
    const logged=[]
    const model={AI:{run:async (_,x)=>{logged.push(x.messages);return {response:'小鸭回答'+logged.length}}}}
    let ok=true,retired=false
    const transport=async url=>url.includes('AccessToken')?Response.json({access_token:'fake'}):new Response('',{status:ok?200:500})
    const reply=(text,bucket='alice',quiet=false)=>deliver(model,obj.policy,
      {text,bucket,quiet,group:true,id:'mock',target:'group'},transport,obj.sessions,()=>retired)
    expect(await reply('那怎么办','alice',true)).toBe('ignored')
    for(let i=0;i<6;i++)expect(await reply('聊聊做菜'+i)).toBe('sent')
    expect(logged[5].length).toBe(10)
    expect(logged[5][1].content).toBe('聊聊做菜1')
    expect(await reply('那煮多久','alice',true)).toBe('sent')
    expect(await reply('那煮多久','bob',true)).toBe('ignored')
    expect(await reply('你喜欢谁','alice-dm')).toBe('sent')
    expect(logged.at(-1).length).toBe(2)
    const before=obj.sessions.read('alice')
    expect(await reply('密码不应该发给你')).toBe('sent')
    expect(logged.length).toBe(8)
    ok=false
    expect(await reply('这句话没有发出去')).toBe('send_error')
    expect(obj.sessions.read('alice')).toEqual(before)
    ok=true
    model.AI.run=async()=>{retired=true;return {response:'撤销前的回复'}}
    expect(await reply('换个话题')).toBe('denied')
    expect(obj.sessions.read('alice')).toEqual(before)
    retired=false
    expect(await reply('清空上下文')).toBe('sent')
    expect(obj.sessions.read('alice')).toEqual([])
    expect(obj.sessions.read('alice-dm').length).toBe(1)
  })
})
test('a retired policy cannot reconnect, even when Mac no longer has the original pairing',async()=>{
  await env.RECEIPTS.prepare('CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,bucket TEXT,at INTEGER,state TEXT)').run()
  const p=JSON.parse(env.YAZI_ROOMS),url='https://example.test'
  const key=createHash('sha256').update(JSON.stringify(['router',p.appId,p.route])).digest('hex')
  const hub=env.HUB.getByName(key)
  await hub.validated()
  const retire=token=>exports.default.fetch(url+'/retire',{method:'POST',headers:{Authorization:'Bearer '+token}})
  expect((await retire(proof(env.QQ_APP_SECRET,p))).status).toBe(401)
  const revoke=proof(env.QQ_APP_SECRET,retirement(policyDigest(p)))
  expect((await retire(revoke)).status).toBe(204)
  expect((await retire(revoke)).status).toBe(409)
  expect(await hub.dispatch({bucket:'one',macOnly:true},{})).toBe('denied')
})
test('the first turn expires independently during a longer conversation',async()=>{
  await runInDurableObject(env.HUB.getByName('per-turn'),async(obj,state)=>{
    const start=Date.now()
    await obj.sessions.append('cat','旧问题','旧回答',start-400000)
    await obj.sessions.append('cat','新问题','新回答',start)
    expect(await state.storage.getAlarm()).toBe(start+200000)
    expect(obj.sessions.read('cat',start+200001).map(t=>t.question)).toEqual(['新问题'])
    await obj.sessions.schedule()
    expect(await state.storage.getAlarm()).toBe(start+600000)
  })
})
