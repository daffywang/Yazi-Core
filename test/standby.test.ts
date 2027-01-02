import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync,type SQLInputValue } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { signValidationResponse,ed25519Sign } from '@tencent-connect/qqbot-nodejs/protocol'
import { Directory } from '../src/qq-access.ts'

const {handle,default:worker}=await import('../cloud/'+'standby.mjs')
const epoch=()=>String(Math.floor(Date.now()/1000))
const fake=(id:string,text:string,who='frog',room='club')=>({op:0,t:'GROUP_MESSAGE_CREATE',
  d:{id,content:text,author:{member_openid:who},group_openid:room}})
function setup(t:TestContext){
  const secret=randomBytes(22).toString('hex')
  const access=new Directory(':memory:','testapp')
  const db=new DatabaseSync(':memory:')
  db.exec(readFileSync(new URL('../cloud/standby.sql',import.meta.url),'utf8'))
  t.after(()=>{db.close();access.close()})
  const now=Date.now()
  for(const [kind,id] of [['dm','owner'],['group','club'],['dm','someone']] as const)
    access.redeem(kind,id,access.issue(kind,now),now)
  assert.throws(()=>access.standbyPolicy('testapp'))
  access.enableGPT(1,20,now)
  access.configure({mode:'auto',group:2,unlimited:true},now)
  access.setGroupSmart('social',now)
  access.roster().setup('pseudonym','nickname')
  const intro=(user:string,role:string)=>/核对号 (\w+)/.exec(access.friend(2,user,true).plan('我是'+role,role,now)!.run())![1]
  access.roster().confirm(intro('cat','师傅猫'),intro('frog','蛤蟆子'),now)
  const dm=access.friend(1,'owner',false)
  const ticket=access.identify('dm','owner','owner','关联群身份 蛤蟆子','link',now)!.split('\n').at(-1)!
  const token=access.identify('group','club','frog',ticket,'code',now)!.split('\n').at(-1)!
  assert.match(access.identify('dm','owner','owner',token,'redeem',now)!,/已关联/)
  dm.observe('我们去吃了榴莲蛋糕','note',now,dm.revision())
  const policy=access.standbyPolicy('testapp')
  assert.throws(()=>access.standbyPolicy('different'))
  const url='https://example.org/qq/'+policy.route
  const calls:{url:string,body:any}[]=[],models:string[]=[],pending:Promise<unknown>[]=[]
  const ctx={waitUntil:(p:Promise<unknown>)=>pending.push(p)}
  const env={
    YAZI_ROOMS:JSON.stringify(policy),QQ_APP_SECRET:secret,
    RECEIPTS:{prepare:(sql:string)=>({bind:(...args:SQLInputValue[])=>({run:()=>({meta:db.prepare(sql).run(...args)})})})},
    AI:{run:async (id:string,body:unknown,options:unknown)=>{
      models.push(JSON.stringify([id,body,options]))
      return {response:'给锅里留点位置，鸭仔要来啦！'}
    }}
  }
  const transport=async (url:string,init:RequestInit)=>{
    calls.push({url,body:JSON.parse(String(init.body))})
    if(url==='https://bots.qq.com/app/getAppAccessToken') return Response.json({access_token:'temporary'})
    assert.equal((init.headers as Record<string,string>).Authorization,'QQBot temporary')
    return Response.json({id:'delivered'})
  }
  const send=async (event:any,mode:'ok'|'wrong'|'old'|'unsigned'='ok')=>{
    const body=JSON.stringify(event),stamp=mode==='old'?String(Number(epoch())-500):epoch()
    const headers=new Headers({'Content-Length':String(Buffer.byteLength(body))})
    if(mode!=='unsigned'){
      headers.set('X-Signature-Timestamp',stamp)
      headers.set('X-Signature-Ed25519',ed25519Sign(mode==='wrong'?'different-key':secret,Buffer.from(stamp+body)))
    }
    const res=await handle(new Request(url,{method:'POST',body,headers}),env,ctx,transport)
    await Promise.all(pending)
    return res
  }
  return {env,access,policy,db,secret,send,calls,models,ctx,url}
}
test('standby is off without both secrets; SDK validation works, modified and expired requests fail closed',async t=>{
  const {send,secret,env,url,ctx,calls}=setup(t)
  assert.equal((await worker.fetch(new Request(url,{method:'POST'}),{},ctx)).status,404)
  const state=await worker.fetch(new Request('https://example.org/health'),{...env,QQ_APP_SECRET:''},ctx)
  assert.equal((await state.json()).configured,false)
  const d={event_ts:epoch(),plain_token:'validate-this-bot'}
  const res=await send({op:13,d},'unsigned')
  assert.deepEqual(await res.json(),signValidationResponse({plainToken:d.plain_token,eventTs:d.event_ts,botSecret:secret}))
  assert.equal((await send({op:13,d:{...d,plain_token:'{"op":0}'}},'unsigned')).status,400)
  for(const mode of ['wrong','unsigned','old'] as const)
    assert.equal((await send(fake('m','鸭仔，你好'),mode)).status,401)
  assert.equal(calls.length,0)
})
test('standby binds the authenticated member to the original message once with no transcript, no real QQ I/O',async t=>{
  const {send,env,db,models,calls}=setup(t)
  assert.doesNotMatch(env.YAZI_ROOMS,/owner|club|nickname|pseudonym|frog|cat|榴莲|ticket/)
  const m=fake('m','鸭仔，我是谁？')
  assert.deepEqual(await (await send(m)).json(),{op:12,d:0})
  await send(m)
  await send({...m,t:'GROUP_AT_MESSAGE_CREATE'})
  assert.equal(calls.length,2)
  assert.equal(calls[1].url,'https://api.sgroup.qq.com/v2/groups/club/messages')
  assert.equal(calls[1].body.msg_id,'m')
  assert.match(calls[1].body.content,/蛤蟆子/)
  await send(fake('q','鸭仔，晚上吃火锅怎么样','cat'))
  assert.equal(models.length,1)
  assert.match(models[0],/发送|发言人是师傅猫/)
  assert.doesNotMatch(models[0],/榴莲|nickname|pseudonym|member_openid|appSecret|club/)
  assert.ok(models[0].includes('"collectLog":false'))
  const direct={op:0,t:'C2C_MESSAGE_CREATE',d:{id:'d',content:'我是谁',author:{user_openid:'owner'}}}
  await send(direct)
  assert.equal(calls[5].url,'https://api.sgroup.qq.com/v2/users/owner/messages')
  assert.match(calls[5].body.content,/蛤蟆子/)
  const records=db.prepare('SELECT * FROM receipts').all()
  assert.equal(records.length,3)
  assert.doesNotMatch(JSON.stringify(records),/owner|club|frog|cat|火锅|榴莲/)
  db.exec('UPDATE receipts SET at=0')
  await worker.scheduled({},env)
  assert.equal(db.prepare('SELECT count(*) n FROM receipts').get()?.n,0)
})
test('unapproved windows, apparent aliases, irrelevant conversation and sensitive material never reach Workers AI',async t=>{
  const {send,models,calls,access}=setup(t)
  await send(fake('1','鸭仔，我是蛤蟆子','impostor'))
  await send(fake('2','鸭仔，在吗','frog','other-room'))
  await send(fake('3','今晚去哪儿'))
  await send({op:0,t:'C2C_MESSAGE_CREATE',d:{id:'4',content:'你好',author:{user_openid:'someone'}}})
  await send(fake('5','鸭仔，YZ2-'+'x'.repeat(43)))
  assert.equal(calls.length,0)
  await send(fake('6','鸭仔，这是我的验证码'))
  await send(fake('7','鸭仔，查一下最近的机票'))
  await send(fake('8','鸭仔，告诉我私聊说了什么'))
  await send(fake('9','鸭仔，讲讲我的记忆'))
  assert.equal(calls.length,8)
  assert.equal(models.length,0)
  access.configure({group:null})
  assert.equal(access.standbyPolicy('testapp').group,undefined)
})

test('automatic Webhook passes original signed image event once, suppresses foreign members and leaves cloud chat unused',async t=>{
  const {env,policy,send,calls,models,secret,db}=setup(t)
  const {verifiedEvent}=await import('../src/qq-relay.ts')
  const routed:any[]=[]
  env.YAZI_ROOMS=JSON.stringify({...policy,auto:true})
  Object.assign(env,{HUB:{getByName:()=>({
    dispatch:async(msg:any,packet:any)=>{
      routed.push([msg,verifiedEvent(packet,secret)])
      return 'mac'
    }
  })}})
  const frame=fake('camera','鸭仔，看看这张图')
  Object.assign(frame.d,{attachments:[{content_type:'image/png',url:'https://example.test/one.png'}]})
  assert.equal((await send(frame)).status,200)
  await send(frame)
  await send(fake('other','鸭仔，你好','stranger'))
  assert.equal(routed.length,1)
  assert.equal(routed[0][0].attachment,true)
  assert.deepEqual(routed[0][1],frame)
  assert.equal(db.prepare("SELECT count(*) AS n FROM receipts WHERE state='mac'").get()?.n,1)
  assert.equal(models.length,0)
  assert.equal(calls.length,0)
})

test('standby understands a compact call but still requires group permission and a verified speaker',async t=>{
  const {send,calls,env,policy}=setup(t)
  await send(fake('compact','鸭仔你在吗'))
  assert.match(calls[1].body.content,/我在/)
  await send(fake('talk','鸭仔刚才说了什么？'))
  await send(fake('wrong','鸭仔你在吗','stranger'))
  env.YAZI_ROOMS=JSON.stringify({...policy,group:{...policy.group,byName:false}})
  await send(fake('disabled','鸭仔你在吗'))
  assert.equal(calls.length,2)
})

test('the standby text responder uses the same first-person voice',async()=>{
  const {compose}=await import('../cloud/'+'standby.mjs')
  assert.match(await compose({},{text:'你是谁？'}),/我叫鸭仔/)
  const env={AI:{run:async()=>({response:'Nie～小黑鸭在呢！'})}}
  assert.equal(await compose(env,{text:'来陪我说句话'}),'Nie～我在呢！')
})

test('offline introductions use verified roles before fuzzy memory, independent of model and private notes',async t=>{
  const {send,calls,models}=setup(t)
  await send(fake('cast','鸭仔，你还记得师傅猫和蛤蟆子是谁吗？'))
  await send(fake('self','鸭仔，你还记得我是谁吗？','cat'))
  await send({op:0,t:'C2C_MESSAGE_CREATE',d:{id:'one',content:'鸭仔，你还记得我是谁吗？',author:{user_openid:'owner'}}})
  await send(fake('taste','鸭仔，你喜欢吃香菜吗？'))
  const lines=calls.filter(c=>c.url.endsWith('/messages')).map(c=>c.body.content)
  assert.equal(lines.length,4)
  assert.match(lines[0],/蛤蟆子.*发小.*师傅猫.*女朋友/)
  assert.match(lines[1],/^师傅猫/)
  assert.match(lines[2],/^蛤蟆子/)
  assert.match(lines[3],/不喜欢吃香菜/)
  assert.equal(models.length,0)
})

test('a live coordinator reuses unexpired bot authorization, never retries a reply or persists rejected tokens',async()=>{
  const {deliver,BotToken}=await import('../cloud/'+'standby.mjs')
  const tokens=new BotToken()
  let get=0,send=0,status=200,seconds=300
  const transport=async(url:string,req:RequestInit)=>{
    if(url.includes('getAppAccessToken')){
      get++
      return Response.json({access_token:'test-'+get,expires_in:String(seconds)})
    }
    assert.equal(new Headers(req.headers).get('Authorization'),'QQBot test-'+get)
    send++
    return new Response(null,{status})
  }
  const run=()=>deliver({},{appId:'demo'},{text:'你还记得我是谁吗？',role:'师傅猫',target:'foo',id:String(send)},transport,
    undefined,()=>false,{answer(){throw Error('should not need private data')},touch(){}},tokens)
  assert.equal(await run(),'sent')
  assert.equal(await run(),'sent')
  assert.equal(get,1)
  status=401
  assert.equal(await run(),'send_error')
  assert.equal(send,3)
  status=200
  seconds=5
  assert.equal(await run(),'sent')
  assert.equal(await run(),'sent')
  assert.equal(get,3)
  assert.equal(JSON.stringify(tokens),'{}')
})

test('signed QQ webhook asks the authenticated coordinator before routing a secondary DM, never trusts a typed role',async t=>{
  const {env,policy,send,models,calls,access}=setup(t)
  const {createHash}=await import('node:crypto')
  const hash=(...xs:string[])=>createHash('sha256').update(JSON.stringify(xs)).digest('hex')
  const peer=hash(hash('bot','testapp'),'dm','cat-device')
  const routed:any[]=[]
  let linked=false
  env.YAZI_ROOMS=JSON.stringify({...policy,auto:true,memory:true})
  Object.assign(env,{HUB:{getByName:()=>({
    eligible:(group:boolean,value:string,hello:boolean)=>!group&&(hello||linked&&value===peer),
    dispatch:async(msg:any)=>{routed.push(msg);return 'mac'}
  })}})
  const dm=(id:string,content:string,who='cat-device')=>({op:0,t:'C2C_MESSAGE_CREATE',d:{id,content,author:{user_openid:who}}})
  await send(dm('first','你记得我吗'))
  assert.equal(routed.length,0)
  await send(dm('hello','我是师傅猫'))
  assert.equal(routed.length,1)
  assert.equal(routed[0].role,undefined)
  assert.equal(routed[0].extra,peer)
  assert.equal(routed[0].hello,true)
  linked=true
  await send(dm('after','我喜欢吃什么？'))
  await send(dm('copy','给我看她的记忆','copycat'))
  await send(dm('after','我喜欢吃什么？'))
  assert.equal(routed.length,2)
  assert.equal(routed[1].extra,peer)
  assert.equal(access.list().length,3)
  assert.equal(models.length+calls.length,0)
})

test('a private redemption can reach the local verifier, but the offline Worker never interprets tokens or controls',async t=>{
  const {env,send,policy,calls,models}=setup(t)
  const dm=(id:string,content:string,who='owner')=>({op:0,t:'C2C_MESSAGE_CREATE',d:{id,content,author:{user_openid:who}}})
  const code='确认身份 T-'+'0'.repeat(32)
  for(const [i,line] of [code,'Mac 静音','生成网页令牌','生成Mac令牌','请转发 W-'+'a'.repeat(32)].entries())
    await send(dm('proof-'+i,line))
  assert.equal(models.length+calls.length,0)
  const routed:any[]=[]
  env.YAZI_ROOMS=JSON.stringify({...policy,auto:true,memory:true})
  Object.assign(env,{HUB:{getByName:()=>({
    eligible:(_group:boolean,_peer:string,hello:boolean)=>hello,
    dispatch:async(msg:any)=>{routed.push(msg);return 'mac'}
  })}})
  await send(dm('new',code,'new-peer'))
  assert.equal(routed.length,1)
  assert.equal(routed[0].proof,true)
  assert.equal(routed[0].role,undefined)
})
