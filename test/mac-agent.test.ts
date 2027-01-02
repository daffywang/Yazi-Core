import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { dispatchEvent } from '@tencent-connect/qqbot-nodejs/protocol'
import { agentRelease, agentPlist, credentials, readHealth, readState, needsRestart } from '../src/mac-agent.ts'
import { directBot, serve, stalled } from '../src/qq-online.ts'
import { Directory } from '../src/qq-access.ts'

test('interactive scan only once, no QR fallback for worker, no plaintext fallback on store errors',async()=>{
  let saved:string|null=null
  let scans=0
  const creds={appId:'test',appSecret:'dummy'}
  const scan=async()=>{scans++;return [{...creds,userOpenid:'unnecessary'}]}
  const store={getPassword:()=>saved,setPassword:(value:string)=>{saved=value}}
  await assert.rejects(credentials(store),/unlinked/)
  await assert.rejects(credentials({...store,getPassword(){throw Error('locked')}},scan),/locked/)
  assert.equal(scans,0)
  assert.deepEqual(await credentials(store,scan),{first:true,creds})
  assert.equal(saved,JSON.stringify(creds))
  assert.deepEqual(await credentials(store,scan),{first:false,creds})
  assert.deepEqual(await credentials(store),{first:false,creds})
  assert.equal(scans,1)
  await assert.rejects(credentials(store,async()=>[{...creds,appId:'foreign'}],true),/wrong bot/)
  assert.equal(saved,JSON.stringify(creds))
  const rotated={...creds,appSecret:'new fixture'}
  assert.deepEqual((await credentials(store,async()=>[rotated],true)).creds,rotated)
  await assert.rejects(credentials({getPassword:()=>null,setPassword(){}},scan),/keychain/)
})

test('launch arguments protect file paths, report stale health as unknown',t=>{
  const xml=agentPlist('/path with spaces/node','/home/A & B <X>','qwen3:4b')
  assert.match(xml,/A &amp; B &lt;X&gt;\/src\/qq-online.ts/)
  assert.match(xml,/<string>--worker<\/string>/)
  assert.match(xml,/<key>KeepAlive<\/key><true\/>/)
  assert.doesNotMatch(xml,/secret|password|token|--online/i)
  const dir=mkdtempSync(join(tmpdir(),'yazi-health-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'status.json')
  assert.equal(readState(path,999),'stale')
  writeFileSync(path,JSON.stringify({at:1000,state:'online'}))
  assert.equal(readState(path,1001),'online')
  assert.ok(needsRestart(readHealth(path,1001))) // legacy relay heartbeat
  writeFileSync(path,JSON.stringify({at:1000,state:'online',transport:'websocket'}))
  assert.ok(needsRestart(readHealth(path,1001))) // previous direct build
  writeFileSync(path,JSON.stringify({at:1000,state:'online',transport:'websocket',release:agentRelease,modelReady:false,album:'resident'}))
  assert.deepEqual(readHealth(path,1001),{direct:true,state:'online',modelReady:false,album:'resident'})
  assert.ok(!needsRestart(readHealth(path,1001)))
  assert.equal(readState(path,61000),'stale')
  assert.ok(needsRestart(readHealth(path,61000)))
  writeFileSync(path,JSON.stringify({at:1000,state:'__proto__'}))
  assert.equal(readState(path,1001),'stale')
})

test('SDK worker confirms each grant once, resumes without pairing or misrouting messages',async t=>{
  const access=new Directory(':memory:','test')
  t.after(()=>access.close())
  access.setRelay('legacy')
  const dm=access.issue('dm'),group=access.issue('group')
  const statuses:string[]=[],sent:any[]=[]
  let seq=0
  async function launch(first:boolean){
    const bot=directBot({appId:'test',appSecret:'fixture'})
    const sdk=bot as any
    assert.equal(sdk.opts.transport,'websocket')
    sdk.sendText=async(to:any,text:string)=>{sent.push([to.scope,to.targetId,to.msgId,text])}
    const message=async(who:string,text:string,room=false)=>{
      const data={id:String(++seq),content:text,timestamp:new Date().toISOString(),...(room?
        {author:{member_openid:who},group_openid:'group'}:{author:{user_openid:who}})}
      const event=dispatchEvent(room?'GROUP_AT_MESSAGE_CREATE':'C2C_MESSAGE_CREATE',data,'test',console)
      assert.equal(event.action,'message')
      if(event.action==='message') await sdk.handleInboundMessage(event.msg)
    }
    sdk.start=async()=>{
      assert.equal(access.relayed(),false)
      await sdk.emit('ready',{})
      if(first){
        await message('owner','绑定 '+dm)
        await message('owner','绑定 '+group,true)
        await message('owner','绑定 '+dm)
        await sdk.emit('disconnected',{willReconnect:true})
        await sdk.emit('resumed',{})
      }
      await message('stranger','绑定 '+dm)
      await message('stranger','你好')
      await message('owner','你好')
    }
    await serve(bot,access,s=>statuses.push(s),async()=> 'Nie',undefined,async()=>false,()=>{})
  }
  await launch(true)
  await launch(false)
  assert.deepEqual(statuses,['connecting','online','connecting','online','offline','connecting','online','offline'])
  assert.deepEqual(sent.map(row=>row.slice(0,3)),[
    ['c2c','owner','1'],['group','group','2'],['c2c','owner','6'],['c2c','owner','9']])
  assert.match(sent[0][3],/私聊已绑定/)
  assert.match(sent[1][3],/群聊已绑定/)
  assert.deepEqual(sent.slice(2).map(row=>row[3]),['Nie','Nie'])
})

test('QQ stays online when local model probes fail and only restarts when heartbeats stall',async t=>{
  t.mock.timers.enable({apis:['Date','setInterval'],now:1_800_000_000_000})
  const access=new Directory(':memory:','example')
  t.after(()=>access.close())
  const bot=directBot({appId:'example',appSecret:'fixture'})
  const sdk=bot as any
  const states:Array<[string,boolean|undefined]>=[]
  let wakes=0,stops=0
  sdk.stop=()=>stops++
  sdk.start=async()=>{
    await sdk.emit('ready',{})
    await Promise.resolve()
    for(let i=0;i<12;i++){
      sdk._lastHeartbeatAt=Date.now()
      t.mock.timers.tick(20000)
      await Promise.resolve()
      await Promise.resolve()
    }
    assert.equal(stops,0)
    assert.deepEqual(states.at(-1),['online',false])
    assert.ok(wakes>=1&&wakes<=5)
    t.mock.timers.tick(220000)
    assert.equal(stops,1)
  }
  await serve(bot,access,(s,d)=>states.push([s,d?.modelReady]),async()=>'ok',undefined,
    async()=>{throw Error('no local model')},()=>{wakes++})
  assert.equal(states.at(-1)?.[0],'offline')
  assert.equal(stalled(500000,100000,500100),false)
  assert.equal(stalled(1000,undefined,200000),true)
})

test('a never-ready model cannot delay the QQ handshake or mask an SDK failure',async t=>{
  const access=new Directory(':memory:','isolated')
  t.after(()=>access.close())
  const bot=directBot({appId:'isolated',appSecret:'fixture'})
  const statuses:string[]=[]
  bot.start=async()=>{throw Error('gateway failure')}
  await assert.rejects(serve(bot,access,s=>statuses.push(s),async()=>'ok',undefined,
    ()=>new Promise<boolean>(()=>{})),/gateway failure/)
  assert.deepEqual(statuses,['connecting','offline'])
})
