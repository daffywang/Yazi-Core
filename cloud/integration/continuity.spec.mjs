import { env,exports } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { test,expect } from 'vitest'
import { StandbyMemory } from '../continuity.mjs'
import { deliver } from '../standby.mjs'
import { proof,policyDigest,continuity } from '../../src/relay-auth.ts'

const p={...JSON.parse(env.YAZI_ROOMS),memory:true,role:'蛤蟆子',group:{byName:true,origin:2,peer:'1'.repeat(64),
  members:[{role:'蛤蟆子',member:'2'.repeat(64)},{role:'师傅猫',member:'3'.repeat(64)}]}}
const snapshot={slots:[
  {slot:'dm',notes:[{kind:'喜欢',subject:'薄荷',body:'我喜欢薄荷',at:20}],rows:[
    {id:'s',title:'植物园',type:'REAL_EVENT',people:['鸭仔','蛤蟆子'],event:'鸭仔去了植物园看风铃花。',time:'',source:'',evidence:'',incident:'',location:'植物园',terms:['植物园'],links:[]}]},
  {slot:'蛤蟆子',notes:[]},{slot:'师傅猫',notes:[{kind:'喜欢',subject:'奶茶',body:'我喜欢奶茶',at:10}]}
]}
test('private recall without Mac, group isolation, encrypted durable outbox and transactional acknowledgements',async()=>{
  await runInDurableObject(env.HUB.getByName('cloud41'),async (obj,ctx)=>{
    const m=new StandbyMemory(ctx.storage,env.QQ_APP_SECRET,p)
    expect(m.exchange({snapshot}).ready).toBe(true)
    expect(m.answer({role:'蛤蟆子',text:'还记得植物园吗？'})).toContain('风铃花')
    const sent=[],models=[]
    const fake={AI:{run:async(_,input)=>{models.push(input);return {response:'想聊聊这个呀？'}}}}
    const transport=async(url,opts)=>{
      if(url.includes('AccessToken'))return Response.json({access_token:'fake'})
      sent.push(JSON.parse(opts.body).content)
      return Response.json({})
    }
    const ask=async(text,group=false,role='蛤蟆子',digest=String(sent.length).padStart(64,'1'))=>{
      expect(await deliver(fake,p,{id:'x',bucket:role+group,group,target:'fake',role,text,digest},transport,obj.sessions,()=>false,m)).toBe('sent')
      return sent.at(-1)
    }
    expect(await ask('还记得植物园吗？')).toContain('风铃花')
    expect(await ask('你还记得我喜欢什么吗？')).toContain('薄荷')
    expect(await ask('我喜欢什么？',true)).not.toContain('薄荷')
    expect(await ask('还记得植物园吗？',true)).not.toContain('风铃花')
    expect(await ask('我喜欢什么？',true,'师傅猫')).toContain('奶茶')
    expect(await ask('群里师傅猫喜欢什么？')).toContain('奶茶')
    await ask('我喜欢红豆冰')
    expect(await ask('我喜欢什么？')).toContain('红豆冰')
    expect(JSON.stringify(models)).not.toMatch(/风铃花|薄荷|奶茶/)
    const resumed=new StandbyMemory(ctx.storage,env.QQ_APP_SECRET,p)
    const pending=resumed.exchange({}).changes
    expect(pending.length).toBe(1)
    expect(pending[0].line).toBe('我喜欢红豆冰')
    for(const table of ['pending_notes','active_book']){
      const row=ctx.storage.sql.exec('SELECT packet FROM '+table).one()
      expect(new TextDecoder().decode(row.packet)).not.toMatch(/风铃花|薄荷|奶茶|红豆冰/)
    }
    expect(()=>resumed.exchange({ack:pending[0].seq})).toThrow()
    expect(resumed.exchange({snapshot,ack:pending[0].seq}).waiting).toBe(0)
    await ask('暂停自动记忆')
    expect(await ask('我喜欢什么？')).not.toContain('薄荷')
    resumed.exchange({snapshot:{...snapshot,shared:snapshot.slots[0].rows},ack:resumed.pending().at(-1).seq})
    expect(await ask('还记得植物园吗？',true,'师傅猫')).toContain('风铃花')
    resumed.exchange({snapshot})
    expect(await ask('还记得植物园吗？',true,'师傅猫')).not.toContain('风铃花')
    resumed.clear()
    expect(resumed.stats()).toEqual({ready:false,waiting:0})
  })
})
test('continuity POST rejects wrong purpose, modified body, replay and revocation',async()=>{
  await env.RECEIPTS.prepare('CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,bucket TEXT,at INTEGER,state TEXT)').run()
  const policy=JSON.parse(env.YAZI_ROOMS)
  const body=JSON.stringify({snapshot:{slots:[]}})
  const token=()=>proof(env.QQ_APP_SECRET,continuity(policyDigest(policy),body))
  const post=(pass,data=body)=>exports.default.fetch('https://example.test/continuity',{method:'POST',headers:{Authorization:'Bearer '+pass},body:data})
  expect((await post(proof(env.QQ_APP_SECRET,policy))).status).toBe(401)
  expect((await post(token(),'{}')).status).toBe(401)
  const pass=token()
  expect((await post(pass)).status).toBe(200)
  expect((await post(pass)).status).toBe(409)
  const {createHash}=await import('node:crypto')
  const key=createHash('sha256').update(JSON.stringify(['router',policy.appId,policy.route])).digest('hex')
  await env.HUB.getByName(key).revoke()
  expect((await post(token())).status).toBe(403)
})
test('two linked people share a group, have different DM slots and never inherit the other private album',async()=>{
  await runInDurableObject(env.HUB.getByName('circle'),async(_obj,ctx)=>{
    const m=new StandbyMemory(ctx.storage,env.QQ_APP_SECRET,p)
    const peer='c'.repeat(64),slot='dm:'+peer
    const routes={cat:peer,guests:[],introduced:[]}
    const cat={slot,notes:[{kind:'喜欢',subject:'草莓',body:'我喜欢草莓',at:50}]}
    const slots=[...snapshot.slots,cat]
    expect(m.exchange({snapshot:{slots,routes}}).ready).toBe(true)
    expect(m.route(false,peer,false)).toBe('cat')
    expect(m.route(false,'z'.repeat(64),false)).toBeUndefined()
    expect(m.route(false,'z'.repeat(64),true)).toBe('hello')
    const ask=(text,extra={})=>m.answer({text,role:'师傅猫',slot,digest:'f'.repeat(64),...extra})
    expect(ask('我喜欢什么？')).toContain('草莓')
    expect(ask('我喜欢什么？',{group:true})).toContain('奶茶')
    expect(ask('还记得植物园吗？')).toBeUndefined()
    expect(ask('我喜欢什么？',{role:'蛤蟆子',slot:undefined})).toContain('薄荷')
    ask('我喜欢椰奶')
    expect(m.pending().at(-1).slot).toBe(slot)
    expect(ask('我喜欢什么？')).toContain('椰奶')
    expect(ask('我喜欢什么？',{role:'蛤蟆子',slot:undefined})).toContain('薄荷')
    expect(()=>m.exchange({snapshot:{slots,routes:{...routes,cat:p.dm}}})).toThrow()
    expect(()=>m.exchange({snapshot:{slots:[{...cat,rows:snapshot.slots[0].rows}],routes}})).toThrow()
    m.exchange({snapshot,ack:m.pending().at(-1).seq})
    expect(m.route(false,peer,false)).toBeUndefined()
    expect(ask('我喜欢什么？')).toBeUndefined()
  })
})
