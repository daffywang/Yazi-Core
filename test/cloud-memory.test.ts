import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync,type SQLInputValue } from 'node:sqlite'
import { client,newSecret,sha } from '../src/cloud-wire.ts'
import { Directory } from '../src/qq-access.ts'
import { themes,vocabulary } from '../src/themes.ts'

const {default:worker,maintain}=await import('../cloud/'+'worker.mjs')
const now=Date.now()
function setup(t:TestContext){
  // Run the deployed handler over local SQLite and an in-memory object store.
  const db=new DatabaseSync(':memory:')
  db.exec(readFileSync(new URL('../cloud/schema.sql',import.meta.url),'utf8'))
  t.after(()=>db.close())
  const objects=new Map<string,string>()
  const graph=Object.fromEntries(themes.map(([k])=>[k,k==='boba'?[['coffee',711]]:[]]))
  db.prepare('INSERT INTO service VALUES(?,?,?)').run(vocabulary,JSON.stringify(graph),now)
  const env={
    DB:{
      prepare(sql:string){
        const stmt=db.prepare(sql)
        return {bind:(...a:SQLInputValue[])=>({
          first:()=>stmt.get(...a),all:()=>({results:stmt.all(...a)}),run:()=>({meta:stmt.run(...a)})
        })}
      },
      batch(commands:{run:()=>unknown}[]){
        db.exec('BEGIN')
        try{const ret=commands.map(c=>c.run());db.exec('COMMIT');return ret}
        finally{if(db.isTransaction) db.exec('ROLLBACK')}
      }
    },
    BACKUPS:{
      put:(key:string,value:string)=>objects.set(key,value),
      delete:(keys:string|string[])=>[keys].flat().forEach(key=>objects.delete(key)),
      get:(key:string)=>{const data=objects.get(key);return data&&{text:()=>data,size:data.length}},
      list:({prefix}:{prefix:string})=>({objects:[...objects.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key,uploaded:new Date(0)}))})
    }
  }
  const transport:typeof fetch=async (input,init)=>worker.fetch(new Request(input,init),env)
  const secret=newSecret(),wire=client(secret,transport)
  db.prepare('INSERT INTO vaults(pub) VALUES(?)').run(wire.pub)
  const device=(reverse=false,dm='direct')=>{
    const d=new Directory(':memory:','demo')
    t.after(()=>d.close())
    const grants:[('dm'|'group'),string][]=[['dm',dm],['group','club']]
    for(const [kind,peer] of reverse?grants.reverse():grants) d.redeem(kind,peer,d.issue(kind,now),now)
    d.cloud.attach(wire.pub,!reverse)
    return d
  }
  return {db,objects,device,secret,wire,transport,env}
}

test('worker enforces device approval, signatures and revision checks; storage only contains authenticated ciphertext',async t=>{
  const {wire,secret,transport,objects,db,env}=setup(t)
  assert.throws(()=>client('invalid'),/recovery/)
  await assert.rejects(client(newSecret(),transport).request('/head'),/pending/)
  const invalid=client(secret,async (url,init)=>transport(String(url).replace('/head','/graph'),init))
  await assert.rejects(invalid.request('/head'),/clock/)
  const data='旧照片 '+newSecret()
  const sealed=await wire.seal(data,1)
  const head=await wire.request('/push',sealed)
  assert.equal(head.rev,1)
  await assert.rejects(wire.request('/push',sealed),/conflict/)
  assert.ok(![...objects.values()].join('').includes(data))
  assert.ok(!String(db.prepare('SELECT data FROM blocks').get()!.data).includes(data))
  await assert.rejects(client(newSecret(),transport).open(sealed,head),/integrity/)
  const pact=JSON.parse(sealed)
  const changed=JSON.stringify({...pact,box:(pact.box[0]==='A'?'B':'A')+pact.box.slice(1)})
  await assert.rejects(wire.open(changed,{...head,digest:sha(changed)}),/integrity/)
  await assert.rejects(wire.open(sealed,{...head,rev:2}),/integrity/)
  const orphan='v2/'+wire.pub+'/orphan'
  objects.set(orphan,'abandoned')
  await maintain(env)
  assert.equal(objects.size,1)
  assert.equal(await wire.open((await wire.request('/recover')).sealed,head),data)
  await assert.rejects(wire.request('/purge',JSON.stringify({rev:0})),/conflict/)
})

test('D1 and R2 restore notes, private markers, identities and graph with different grant numbers, never permissions',async t=>{
  const {wire,device,objects,db}=setup(t)
  const d=device(),a=d.friend(1,'direct',false),g=d.friend(2,'cat',true),f=d.friend(2,'frog',true)
  const intro=(who:typeof g,role:string)=>/核对号 (\w+)/.exec(who.plan('我是'+role,role,now)!.run())![1]
  d.enableGPT(1,20,now)
  d.configure({mode:'auto',group:2,unlimited:true},now)
  d.roster().setup('Kit','F')
  d.roster().confirm(intro(g,'师傅猫'),intro(f,'蛤蟆子'),now)
  a.observe('我们仨在大阪通天阁一起吃了炸虾串','event',now,0)
  a.observe('我喜欢冰淇淋，保密','secret',now,0)
  g.observe('我们上次一起去喝了拿铁','coffee',now,g.revision())
  d.personal.command(1,'长期记住：窗台上的白花','memo',now,false)
  await d.cloud.sync(wire,'push')
  assert.equal(d.cloud.state()?.rev,1)
  await d.cloud.sync(wire,'push')
  assert.equal(d.cloud.state()?.rev,1)
  assert.equal(await d.cloud.verify(wire),1)
  const payload=await wire.request('/pull')
  const plain=await wire.open(payload.sealed,payload.head)
  assert.match(plain,/"hidden":1/)
  assert.doesNotMatch(plain,/gpt|access_token|direct|club|ticket|invite|aliasSecret/)
  assert.doesNotMatch(payload.sealed,/白花|炸虾串/)
  const second=device(true),third=device(true)
  await second.cloud.sync(wire,'pull')
  db.exec("UPDATE blocks SET data='corrupt'")
  await assert.rejects(device(true).cloud.sync(wire,'pull'),/remote/)
  await third.cloud.sync(wire,'recover')
  for(const restored of [second,third]){
    assert.match(restored.friend(2,'direct',false).plan('查回忆 大阪','query',now)!.run(),/炸虾串/)
    assert.match(restored.personal.command(2,'我的长期记忆','memo2',now,false)!.answer!,/白花/)
    assert.equal(restored.friend(1,'frog',true).verifiedRole(),'蛤蟆子')
    const cat=restored.friend(1,'cat',true)
    assert.equal(cat.verifiedRole(),'师傅猫')
    assert.match(cat.plan('想喝奶茶了','query',now)!.run(),/拿铁/)
    assert.equal(restored.roster().linked('蛤蟆子'),undefined)
    assert.equal(restored.policy(now),undefined)
    assert.equal(restored.cloud.state()?.enabled,0)
  }
  const other=device(true,'stranger')
  await assert.rejects(other.cloud.sync(wire,'recover'),/scope/)
  assert.equal(other.memoryCount(2),0)
  a.plan('忘记自动记忆 #1','forget',now)!.run()
  await d.cloud.sync(wire,'push')
  assert.equal(objects.size,1)
  await second.cloud.sync(wire,'pull')
  assert.doesNotMatch(second.friend(2,'direct',false).plan('查回忆 大阪','query',now)!.run(),/炸虾串/)
  await d.cloud.erase(wire)
  assert.equal(objects.size,0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM blocks').get()!.n,0)
  await assert.rejects(third.cloud.sync(wire,'recover'),/missing/)
  await assert.rejects(d.cloud.sync(wire,'push'),/disabled/)
})

test('local edits survive failed restore and competing pushes never silently overwrite another device',async t=>{
  const {wire,device,objects}=setup(t)
  const d=device(),second=device(true)
  await d.cloud.sync(wire,'push')
  await second.cloud.sync(wire,'pull')
  second.cloud.attach(wire.pub,true)
  second.friend(2,'direct',false).observe('我们昨天一起吃了火锅','meal',now,0)
  d.friend(1,'direct',false).observe('我们刚才一起去了无锡','trip',now,0)
  await d.cloud.sync(wire,'push')
  await assert.rejects(second.cloud.sync(wire,'push'),/conflict/)
  await assert.rejects(second.cloud.sync(wire,'pull'),/changed/)
  await assert.rejects(second.cloud.erase(wire),/conflict/)
  assert.match(second.friend(2,'direct',false).plan('我的自动记忆','q',now)!.run(),/火锅/)
  const untouched=device(true)
  for(const name of objects.keys()) objects.set(name,'damaged')
  await assert.rejects(d.cloud.verify(wire),/remote/)
  await assert.rejects(untouched.cloud.sync(wire,'recover'),/remote/)
  assert.equal(untouched.memoryCount(2),0)
  assert.equal(untouched.cloud.state()?.rev,0)
  await untouched.cloud.sync(wire,'pull')
  assert.match(untouched.friend(2,'direct',false).plan('我的自动记忆','q',now)!.run(),/无锡/)
})

test('removing a paired installation cannot silently overwrite its earlier cloud copy',async t=>{
  const {wire,device}=setup(t)
  const d=device()
  d.friend(1,'direct',false).observe('我和你吃了火锅','hotpot',now,0)
  await d.cloud.sync(wire,'push')
  d.clear()
  assert.equal(d.cloud.state(),undefined)
  d.redeem('dm','direct',d.issue('dm',now),now)
  d.redeem('group','club',d.issue('group',now),now)
  d.cloud.attach(wire.pub,true)
  await assert.rejects(d.cloud.sync(wire,'push'),/conflict/)
  await d.cloud.sync(wire,'recover')
  assert.equal(d.memoryCount(d.lookup('dm','direct')!.id),1)
})

test('group confidentiality follows the person through unlinks and a fresh device challenge',async t=>{
  const {wire,device}=setup(t)
  const d=device(),a=d.friend(1,'direct',false),g=d.friend(2,'cat',true),f=d.friend(2,'frog',true)
  const intro=(who:typeof g,role:string)=>/核对号 (\w+)/.exec(who.plan('我是'+role,role,now)!.run())![1]
  d.roster().setup('Kit','F')
  d.roster().confirm(intro(g,'师傅猫'),intro(f,'蛤蟆子'),now)
  const code=a.plan('关联群身份 蛤蟆子','link',now)!.run().split('\n').at(-1)!
  assert.match(f.plan(code,'confirm',now)!.run(),/已关联/)
  a.plan('群聊保密','privacy',now)!.run()
  a.plan('取消关联','unlink',now)!.run()
  await d.cloud.sync(wire,'push')
  const second=device(true)
  await second.cloud.sync(wire,'recover')
  const dm=second.friend(2,'direct',false)
  assert.equal(second.roster().linked('蛤蟆子'),undefined)
  const ticket=dm.plan('关联群身份 蛤蟆子','new',now)!.run()
  assert.match(ticket,/仍保密/)
  second.friend(1,'frog',true).plan(ticket.split('\n').at(-1)!,'ok',now)!.run()
  assert.match(dm.plan('查看关联','state',now)!.run(),/偏好已保密/)
})

test('segmented backups exceed the legacy envelope limit, validate each copy and retain the previous head during interruption',async t=>{
  const {db,env,objects,wire,transport,secret}=setup(t)
  const {randomBytes}=await import('node:crypto')
  const data=randomBytes(6553600).toString('base64url')
  const initial=await wire.upload(await wire.seal('old',1),1)
  const packet=await wire.seal(data,2)
  assert.ok(packet.length>8388608)
  let calls=0
  await assert.rejects(wire.upload(packet,2,()=>++calls<3),/changed/)
  assert.equal((await wire.request('/head')).rev,1)
  assert.equal(await wire.download('recover',initial),'old')
  const {manifest}=await import('../src/snapshot-parts.ts')
  await assert.rejects(wire.request('/commit',JSON.stringify({rev:2,manifest:manifest(packet,sha)})),/conflict/)
  const head=await wire.upload(packet,2)
  assert.equal(head.rev,2)
  assert.equal(sha(await wire.download('pull',head)),sha(data))
  assert.equal(sha(await wire.download('recover',head)),sha(data))
  const bad=client(secret,async(url,opts)=>{
    const result=await transport(url,opts)
    return String(url).endsWith('/part')?Response.json({data:'tamper'}):result
  })
  await assert.rejects(bad.download('recover',head),/integrity/)
  db.exec('DELETE FROM segments WHERE slot=1')
  await assert.rejects(wire.download('pull',head),/remote/)
  await maintain(env)
  assert.equal(sha(await wire.download('recover',head)),sha(data))
  const next=await wire.upload(await wire.seal('small again',3),3)
  assert.equal(await wire.download('pull',next),'small again')
  assert.equal(objects.size,1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM segments').get()!.n,0)
})

test('concurrent split batches and cleanup never mix a losing upload into the current one',async t=>{
  const {wire,db,objects,env}=setup(t)
  const {randomBytes}=await import('node:crypto')
  const p=await Promise.all([0,1].map(()=>wire.seal(randomBytes(830000).toString('base64url'),1)))
  const results=await Promise.allSettled(p.map(data=>wire.upload(data,1)))
  const winner=results.findIndex(r=>r.status==='fulfilled')
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  const head=await wire.request('/head')
  db.exec('UPDATE segments SET staged=1')
  await maintain(env)
  for(const source of ['pull','recover'] as const)
    assert.equal(sha(await wire.download(source,head)),sha(await wire.open(p[winner],head)))
  assert.equal(objects.size,3)
  const victim=[...objects.keys()].find(k=>k.startsWith('v23/'))!
  objects.delete(victim)
  await assert.rejects(wire.download('recover',head),/remote/)
  assert.ok(await wire.download('pull',head))
  await wire.request('/purge',JSON.stringify({rev:1}))
  assert.equal(objects.size,0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM segments').get()!.n,0)
})

test('restore rehearsal installs both copies independently, reporting a damaged store without altering the live DB',async t=>{
  const {device,wire,db}=setup(t)
  const d=device()
  const user=d.friend(1,'direct',false)
  user.observe('昨天我们在大阪合影了，太开心了！📸','first',now,0)
  d.personal.command(1,'长期记住：新花盆','plant',now,false)
  await d.cloud.sync(wire,'push')
  user.observe('昨天我们一起去了长沙','second',now+1,user.revision())
  const oldState=d.cloud.state(),grants=d.list()
  const trial=await d.cloud.drill(wire)
  assert.equal(trial.rev,1)
  assert.deepEqual(trial.d1,{ok:true,notes:1,manual:1,contacts:0})
  assert.deepEqual(trial.d1,trial.r2)
  db.exec("UPDATE blocks SET data='corrupt'")
  const failed=await d.cloud.drill(wire)
  assert.equal(failed.d1.ok,false)
  assert.deepEqual(failed.r2,trial.r2)
  assert.equal(d.memoryCount(1),2)
  assert.deepEqual(d.cloud.state(),oldState)
  assert.deepEqual(d.list(),grants)
  assert.match(user.plan('我的自动记忆','q',now+10)!.run(),/长沙/)
})
