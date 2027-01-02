import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { ed25519Sign } from '@tencent-connect/qqbot-nodejs/protocol'
import { Directory } from '../src/qq-access.ts'
import { openRelay, policyChanged, retireRelay, verifiedEvent } from '../src/qq-relay.ts'
import { policyDigest, authenticate, retirement } from '../src/relay-auth.ts'
const {Dispatch}=await import('../cloud/'+'dispatch.mjs')
const {handle}=await import('../cloud/'+'standby.mjs')

class Socket extends EventTarget{
  sent:string[]=[]
  readyState=1
  send(s:string){this.sent.push(s)}
  post(data:string){this.dispatchEvent(new MessageEvent('message',{data}))}
  close(){this.readyState=3}
}
test('Mac verifies the signed event and live permissions after accepting an opaque offer',async t=>{
  const access=new Directory(':memory:','app')
  const creds={appId:'app',appSecret:randomBytes(18).toString('hex')}
  const now=Date.now()
  assert.equal(access.relayed(),false)
  access.redeem('dm','owner',access.issue('dm',now),now)
  access.enableGPT(1,20,now)
  const p=access.standbyPolicy('app')
  const digest=policyDigest(p)
  access.setRelay(digest)
  assert.equal(policyChanged(access,'app'),false)
  const ws=new Socket(),seen:any[]=[]
  const relay=openRelay(creds,access,async(type,d)=>{seen.push([type,d])},()=>{},(url,protocols)=>{
    assert.match(url,/^wss:.*\/relay$/)
    assert.equal(protocols[0],'yazi22')
    assert.ok(authenticate(creds.appSecret,p,protocols[1]))
    assert.ok(!authenticate(creds.appSecret,p,protocols[1],now+120000))
    assert.ok(!protocols.join().includes(creds.appSecret))
    return ws as unknown as WebSocket
  })
  t.after(()=>{relay.close();access.close()})
  const time=String(Math.floor(now/1000))
  const d={id:'1',content:'你在吗',author:{user_openid:'owner'}}
  const body=JSON.stringify({op:0,t:'C2C_MESSAGE_CREATE',d})
  const signature=ed25519Sign(creds.appSecret,Buffer.from(time+body))
  const packet={type:'event',id:'a',body,time,signature}
  assert.equal(verifiedEvent(packet,creds.appSecret,now+125000),undefined)
  const offer=(id:string)=>ws.post(JSON.stringify({type:'offer',id}))
  offer('a')
  assert.equal(ws.sent.length,0)
  ws.post('connected')
  ws.post(JSON.stringify(packet))
  assert.equal(seen.length,0)
  offer('a')
  ws.post(JSON.stringify({...packet,body:body+' '}))
  assert.equal(seen.length,0)
  offer('b')
  ws.post(JSON.stringify({...packet,id:'b'}))
  ws.post(JSON.stringify({...packet,id:'b'}))
  assert.deepEqual(seen,[['C2C_MESSAGE_CREATE',d]])
  relay.health(false)
  offer('c')
  assert.equal(JSON.parse(ws.sent.at(-1)!).type,'skip')
  relay.health(true)
  offer('d')
  assert.equal(JSON.parse(ws.sent.at(-1)!).type,'ready')
  access.revoke(1)
  assert.equal(policyChanged(access,'app'),true)
  ws.post(JSON.stringify({...packet,id:'d'}))
  offer('e')
  assert.equal(JSON.parse(ws.sent.at(-1)!).type,'deny')
  assert.equal(seen.length,1)
  assert.ok(await retireRelay(creds,digest,async(url,opts)=>{
    assert.match(String(url),/\/retire$/)
    const wire=new Headers(opts?.headers).get('Authorization')!.slice(7)
    assert.ok(!authenticate(creds.appSecret,p,wire))
    assert.ok(authenticate(creds.appSecret,retirement(digest),wire))
    return new Response(null,{status:204})
  }))
  access.clear()
  assert.equal(access.relayed(),false)
})
test('dispatch expiry, wrong socket, rejected offers and late acknowledgments never release a second packet',async()=>{
  const d=new Dispatch(15),ws=new Socket()
  const send=(type:string,socket=ws)=>d.message(socket,JSON.stringify({type,id:JSON.parse(ws.sent.at(-1)!).id}))
  const a=d.offer(ws,{body:'one'})
  send('ready',new Socket())
  assert.equal(await a,'offline')
  send('ready')
  assert.equal(ws.sent.length,1)
  const b=d.offer(ws,{body:'two'})
  send('skip')
  assert.equal(await b,'offline')
  const c=d.offer(ws,{body:'three'})
  send('deny')
  assert.equal(await c,'denied')
  const e=d.offer(ws,{body:'four'})
  send('ready')
  assert.equal(await e,'mac')
  send('ready')
  assert.deepEqual(ws.sent.map(item=>JSON.parse(item).body).filter(Boolean),['four'])
  const f=d.offer(ws,{body:'five'})
  d.closed(ws)
  assert.equal(await f,'offline')
  assert.equal(d.pending.size,0)
})
test('only the same speaker queues behind a pending turn, and a failed send releases the queue',async()=>{
  const d=new Dispatch(),order:string[]=[]
  let release!:()=>void
  const gate=new Promise<void>(r=>{release=r})
  const a=d.serial('frog',async()=>{await gate;order.push('first');throw Error('failure')}).catch(()=>{})
  const b=d.serial('frog',()=>order.push('second'))
  await d.serial('cat',()=>order.push('other'))
  assert.deepEqual(order,['other'])
  release()
  await Promise.all([a,b])
  assert.deepEqual(order,['other','first','second'])
  assert.equal(d.queues.size,0)
})
test('missing coordination binding cannot silently fall back to an independent QQ sender',async()=>{
  const p={appId:'app',auto:true,route:'a'.repeat(32),dm:'3'.repeat(64)}
  const req=new Request('https://example.test/qq/'+p.route,{method:'POST',body:'{}'})
  const result=await handle(req,{QQ_APP_SECRET:randomBytes(22).toString('hex'),YAZI_ROOMS:JSON.stringify(p)},{})
  assert.equal(result.status,503)
})

test('Mac diagnostics use their own proof and distinguish handoff from a successful cloud send',async t=>{
  const {diagnose}=await import('../src/qq-relay.ts')
  const {inspection}=await import('../src/relay-auth.ts')
  const a=new Directory(':memory:','bot')
  t.after(()=>a.close())
  a.redeem('dm','owner',a.issue('dm'),Date.now())
  a.enableGPT(1,20)
  const cred={appId:'bot',appSecret:randomBytes(18).toString('hex')}
  const output=await diagnose(cred,a,async(url,opt)=>{
    const proof=new Headers(opt?.headers).get('Authorization')!.slice(7)
    const p=a.standbyPolicy('bot')
    assert.match(String(url),/\/inspect$/)
    assert.equal(authenticate(cred.appSecret,p,proof),false)
    assert.equal(authenticate(cred.appSecret,inspection(policyDigest(p)),proof),true)
    return Response.json({callback:true,connected:true,revoked:false,
      dm:{at:Date.now(),outcome:'mac',ms:98},group:{at:Date.now(),outcome:'sent',ms:1200}})
  })
  assert.match(output[2],/交给 Mac.*98 ms/)
  assert.match(output[3],/云端回复已获 QQ 接受.*1200 ms/)
  assert.equal(a.relayed(),false)
})

test('offline drill needs a live Mac then two fresh cloud receipts after confirmed disconnect',async()=>{
  const {drill}=await import('../src/qq-relay.ts')
  const at=Date.now()
  const msg={at:at+1,outcome:'sent',ms:10}
  const live={connected:true,revoked:false,callback:true,memory:{ready:true},checkedAt:at,dm:msg,group:msg}
  const off={...live,connected:false,checkedAt:at+200}
  const check=(phase:string,s:typeof live)=>drill(phase,async()=>s,async()=>{})
  assert.equal((await check('preflight',live)).ok,true)
  assert.equal((await check('preflight',{...live,callback:false})).ok,false)
  assert.equal((await check('preflight',{...live,memory:{ready:false}})).ok,false)
  assert.equal((await check('baseline',live)).ok,false)
  assert.equal((await check('baseline',off)).line,'YAZI_START='+(at+200))
  const start=String(at)
  for(const invalid of [live,{...off,dm:{...msg,at}},{...off,group:{...msg,outcome:'mac'}},
    {...off,checkedAt:at+900001},{...off,revoked:true}])
    assert.equal((await check(start,invalid)).ok,false)
  assert.equal((await check(start,off)).ok,true)
  let tries=0
  const delayed=await drill(start,async()=>++tries===1?{...off,dm:null}:off,async()=>{})
  assert.equal(delayed.ok,true)
  assert.equal(tries,2)
})

test('4.4 offline rehearsal waits for actual reconnection and a drained queue',async()=>{
  const {drill}=await import('../src/qq-relay.ts')
  const state={checkedAt:Date.now(),connected:true,callback:true,revoked:false,memory:{ready:true,waiting:1}}
  const wait=async()=>{}
  assert.equal((await drill('preflight',async()=>state,wait)).ok,false)
  assert.equal((await drill('rejoin',async()=>state,wait)).ok,false)
  let times=0
  assert.equal((await drill('rejoin',async()=>({...state,memory:{ready:true,waiting:++times===3?0:1}}),wait)).ok,true)
  assert.equal(times,3)
  assert.equal((await drill('rejoin',async()=>({...state,connected:false,memory:{ready:true,waiting:0}}),wait)).ok,false)
})
