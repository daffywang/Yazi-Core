import {env,exports} from 'cloudflare:workers'
import {test,expect} from 'vitest'
import {createHash} from 'node:crypto'
import {proof,retirement,policyDigest} from '../../src/relay-auth.ts'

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
