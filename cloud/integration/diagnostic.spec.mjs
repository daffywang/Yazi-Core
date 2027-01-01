import {env,exports} from 'cloudflare:workers'
import {test,expect} from 'vitest'
import {createHash} from 'node:crypto'
import {proof,inspection,policyDigest} from '../../src/relay-auth.ts'

test('authenticated diagnostics distinguish a callback challenge, a probe, a Mac connection and revocation',async()=>{
  await env.RECEIPTS.prepare('CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,bucket TEXT,at INTEGER,state TEXT)').run()
  const p=JSON.parse(env.YAZI_ROOMS),url='https://example.test'
  const issue=()=>proof(env.QQ_APP_SECRET,inspection(policyDigest(p)))
  const inspect=(token=issue())=>exports.default.fetch(url+'/inspect',{method:'POST',headers:{Authorization:'Bearer '+token}})
  const upgrade=path=>exports.default.fetch(url+path,{headers:{upgrade:'websocket','sec-websocket-protocol':'yazi22, '+proof(env.QQ_APP_SECRET,p)}})
  expect((await inspect(proof(env.QQ_APP_SECRET,p))).status).toBe(401)
  const token=issue()
  expect(await (await inspect(token)).json()).toEqual({memory:{ready:false,waiting:0},connected:false,revoked:false,callback:false,group:null,dm:null})
  expect((await inspect(token)).status).toBe(409)
  const hash=(...args)=>createHash('sha256').update(JSON.stringify(args)).digest('hex')
  const hub=env.HUB.getByName(hash('router',p.appId,p.route))
  await hub.validated()
  const probe=(await upgrade('/probe')).webSocket
  probe.accept()
  expect((await (await inspect()).json()).connected).toBe(false)
  probe.close()
  const live=(await upgrade('/relay')).webSocket
  live.accept()
  const at=Date.now()
  for(const [group,when] of [[true,at],[false,at-86400001]]){
    await env.RECEIPTS.prepare('INSERT INTO receipts VALUES(?,?,?,?)')
      .bind(hash('status23',p.route,group),'opaque',when,'mac:96').run()
  }
  const state=await (await inspect()).json()
  expect(state).toEqual({memory:{ready:false,waiting:0},connected:true,revoked:false,callback:true,dm:null,group:{outcome:'mac',at,ms:96}})
  const health=await (await exports.default.fetch(url+'/health')).json()
  expect(Object.keys(health).sort()).toEqual(['automatic','configured','service','version'])
  await hub.revoke()
  expect((await (await inspect()).json()).revoked).toBe(true)
})
