import {env,exports} from 'cloudflare:workers'
import {test,expect} from 'vitest'
import {createHash,createPrivateKey,sign,randomBytes} from 'node:crypto'
import {Buffer} from 'node:buffer'
import {proof,inspection,retirement,policyDigest} from '../../src/relay-auth.ts'

test('approved device only, encrypted single enrollment, challenge, relay, revoke, no old replay',async()=>{
  await env.RECEIPTS.exec('CREATE TABLE receipts(id TEXT PRIMARY KEY,bucket TEXT,at INTEGER,state TEXT); CREATE TABLE mac_qq_enrollment(id INTEGER PRIMARY KEY,stamp INTEGER,packet TEXT);')
  const domain='https://example.test'
  const policy={appId:'demo',auto:true,memory:true,dm:'f'.repeat(64),role:'蛤蟆子',route:'a'.repeat(32),
    group:{members:[{role:'蛤蟆子',member:'1'.repeat(64)}],byName:true,origin:2,peer:'d'.repeat(64)}}
  const secret=randomBytes(16).toString('hex')
  const privateKey=createPrivateKey({format:'der',type:'pkcs8',key:Buffer.from(env.TEST_ONLY_SIGNER,'base64')})
  const body=JSON.stringify({QQ_APP_SECRET:secret,YAZI_ROOMS:JSON.stringify(policy)})
  const time=Date.now()
  const headers=at=>({'x-yazi-time':String(at),'x-yazi-signature':sign(null,
    Buffer.from(['yazi-qq-standby/device-enrollment/v1',at,createHash('sha256').update(body).digest('hex')].join('\n')),privateKey).toString('base64url')})
  const bind=(data=body,stamp=time)=>exports.default.fetch(domain+'/pair-mac',{method:'POST',headers:headers(stamp),body:data})
  const health=async()=>(await exports.default.fetch(domain+'/health')).json()
  expect(await health()).toMatchObject({devicePairing:true,configured:false})
  expect((await bind(body+' ')).status).toBe(401)
  expect((await bind(body,time-110000)).status).toBe(401)
  expect((await bind()).status).toBe(204)
  expect((await bind()).status).toBe(409)
  const stored=await env.RECEIPTS.prepare('SELECT packet FROM mac_qq_enrollment').first()
  expect(stored.packet).not.toContain(secret)
  expect(stored.packet).not.toContain(policy.route)
  const state=await health()
  expect(state).toMatchObject({devicePairing:true,configured:true,automatic:true})
  expect(JSON.stringify(state)).not.toContain(policy.route)
  const auth=(path,scope)=>exports.default.fetch(domain+path,{method:'POST',
    headers:{Authorization:'Bearer '+proof(secret,scope(policyDigest(policy)))}})
  const inspect=async()=>{const res=await auth('/inspect',inspection);expect(res.status).toBe(200);return res.json()}
  const before=await inspect()
  expect(state.release).toBe('4.3.0')
  expect(Number.isSafeInteger(before.checkedAt)).toBe(true)
  expect(before.pairedRoute).toBe(policy.route)
  expect(before.callback).toBe(false)
  expect(before.memory).toBeTruthy()
  const verify=await exports.default.fetch(domain+'/qq/'+policy.route,{method:'POST',body:JSON.stringify({
    op:13,d:{plain_token:'challenge',event_ts:String(Math.floor(Date.now()/1000))}})})
  expect(verify.status).toBe(200)
  expect((await verify.json()).signature).toHaveLength(128)
  expect((await inspect()).callback).toBe(true)
  const socket=await exports.default.fetch(domain+'/probe',{headers:{upgrade:'websocket','sec-websocket-protocol':'yazi22, '+proof(secret,policy)}})
  expect(socket.status).toBe(101)
  socket.webSocket.accept()
  socket.webSocket.close()
  expect((await auth('/retire',retirement)).status).toBe(204)
  expect((await health()).configured).toBe(false)
  expect((await bind()).status).toBe(409)
  expect((await env.RECEIPTS.prepare('SELECT packet FROM mac_qq_enrollment').first()).packet).toBeNull()
})
