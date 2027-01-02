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
  relink(d,1,2)
  a.plan('群聊保密','privacy',now)!.run()
  a.plan('取消关联','unlink',now)!.run()
  await d.cloud.sync(wire,'push')
  const second=device(true)
  await second.cloud.sync(wire,'recover')
  const dm=second.friend(2,'direct',false)
  assert.equal(second.roster().linked('蛤蟆子'),undefined)
  relink(second,2,1)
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

async function bigDevice(t:TestContext){
  const {mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const {randomBytes}=await import('node:crypto')
  const folder=mkdtempSync(join(tmpdir(),'yazi-resume-'))
  const path=join(folder,'access.sqlite')
  const backend=setup(t)
  let d=new Directory(path,'demo')
  d.redeem('dm','direct',d.issue('dm',now),now)
  d.cloud.attach(backend.wire.pub,true)
  const sql=new DatabaseSync(path)
  t.after(()=>{sql.close();d.close();rmSync(folder,{recursive:true,force:true})})
  const text=randomBytes(950000).toString('base64url')
  sql.prepare('INSERT INTO personal_notes(owner,body) VALUES(1,?)').run(text)
  const slots:number[]=[]
  let stop=true
  const interrupted=client(backend.secret,async(u,opts)=>{
    if(String(u).endsWith('/stage')){
      const {slot}=JSON.parse(String(opts?.body))
      slots.push(slot)
      if(stop&&slot===1)throw Error('offline')
    }
    return backend.transport(u,opts)
  })
  return {...backend,d,sql,slots,interrupted,text,
    restart(){d.close();d=new Directory(path,'demo');return d},
    resume(){stop=false}}
}

test('restart resumes at the first unacknowledged part and preserves the prior cloud version',async t=>{
  const b=await bigDevice(t)
  await assert.rejects(b.d.cloud.sync(b.interrupted,'push'),/offline/)
  assert.deepEqual(b.d.cloud.uploadStatus(),{rev:1,next:1,total:2,resumable:true})
  assert.equal((await b.wire.request('/head')).rev,0)
  assert.ok(!String(b.sql.prepare('SELECT sealed FROM backup_upload').get()?.sealed).includes(b.text.slice(0,60)))
  b.d.trace(1,now,'dm','sent',42)
  b.resume()
  const d=b.restart()
  await d.cloud.sync(b.interrupted,'push')
  assert.deepEqual(b.slots,[0,1,1])
  assert.equal(d.cloud.uploadStatus(),undefined)
  assert.equal(await d.cloud.verify(b.wire),1)
  assert.equal(b.sql.prepare('SELECT count(*) AS n FROM backup_cursor').get()?.n,0)
})

test('expired and corrupted batches restart from zero, disabled or edited batches are discarded',async t=>{
  const b=await bigDevice(t)
  for(const issue of ['expired','corrupt','disabled','edited']){
    b.slots.length=0
    await assert.rejects(b.d.cloud.sync(b.interrupted,'push'),/offline/)
    assert.deepEqual(b.slots,[0,1],issue)
    if(issue==='expired'){
      b.sql.exec('UPDATE backup_upload SET started=0')
      assert.equal(b.d.cloud.uploadStatus()?.resumable,false)
    }
    if(issue==='corrupt')b.sql.exec("UPDATE backup_upload SET sealed='damaged'")
    if(issue==='disabled'){
      b.d.cloud.disable()
      assert.equal(b.d.cloud.uploadStatus(),undefined)
      b.d.cloud.attach(b.wire.pub,true)
    }
    if(issue==='edited'){
      b.sql.exec('DELETE FROM personal_notes')
      assert.equal(b.d.cloud.uploadStatus(),undefined)
    }
  }
  await b.d.cloud.sync(b.interrupted,'push')
  assert.doesNotMatch(await b.wire.download('pull',await b.wire.request('/head')),new RegExp(b.text.slice(0,40)))
})

test('a missing commit acknowledgement never causes a new upload of delivered segments',async t=>{
  const b=await bigDevice(t)
  const lost=client(b.secret,async(u,opts)=>{
    const result=await b.transport(u,opts)
    if(String(u).endsWith('/commit'))throw Error('lost reply')
    return result
  })
  await assert.rejects(b.d.cloud.sync(lost,'push'),/lost reply/)
  assert.equal(b.d.cloud.uploadStatus()?.next,2)
  const d=b.restart()
  await d.cloud.sync(b.interrupted,'push')
  assert.deepEqual(b.slots,[])
  assert.equal(d.cloud.uploadStatus(),undefined)
  assert.equal(await d.cloud.verify(b.wire),1)
})

test('an offline archive round-trips through a disposable database and fresh paired device without grants or cloud traffic',async t=>{
  const {device,secret}=setup(t)
  const wire=client(secret,async()=>{assert.fail('offline operation used transport')})
  const d=device()
  d.enableGPT(1,20,now)
  d.configure({mode:'auto',group:2,unlimited:true},now)
  d.roster().setup('Kit','F')
  const intro=(who:string,role:string)=>/核对号 (\w+)/.exec(d.friend(2,who,true).plan('我是'+role,role,now)!.run())![1]
  d.roster().confirm(intro('cat','师傅猫'),intro('frog','蛤蟆子'),now)
  d.friend(1,'direct',false).observe('我们仨在大阪通天阁一起吃了炸虾串，保密','e',now,0)
  d.personal.command(1,'长期记住：窗台上的白花','memo',now,false)
  const before=d.cloud.state()
  const {payload,report}=await d.cloud.exportFile(wire)
  assert.deepEqual(d.cloud.state(),before)
  assert.deepEqual([report.notes,report.manual,report.contacts],[1,1,2])
  assert.doesNotMatch(payload,/白花|大阪|师傅猫|demo|direct|club|YZ2-/)
  assert.match(await wire.openFile(payload),/"hidden":1/)
  await assert.rejects(wire.open(payload,{rev:1,digest:sha(payload),updated:0}),/integrity/)
  await assert.rejects(wire.openFile(await wire.seal('cloud',1)),/integrity/)
  const fresh=new Directory(':memory:','demo')
  t.after(()=>fresh.close())
  for(const [kind,id] of [['group','club'],['dm','direct']] as const)fresh.redeem(kind,id,fresh.issue(kind,now),now)
  await fresh.cloud.checkFile(wire,payload)
  assert.equal(fresh.cloud.state(),undefined)
  assert.equal(fresh.memoryCount(2),0)
  await fresh.cloud.checkFile(wire,payload,true)
  assert.equal(fresh.friend(1,'frog',true).verifiedRole(),'蛤蟆子')
  assert.equal(fresh.friend(1,'cat',true).verifiedRole(),'师傅猫')
  assert.match(fresh.friend(2,'direct',false).plan('查回忆 大阪','local',now)!.run(),/炸虾串/)
  assert.match(fresh.personal.command(2,'我的长期记忆','read',now,false)!.answer!,/白花/)
  assert.equal(fresh.policy(),undefined)
  assert.equal(fresh.cloud.state()?.enabled,0)
  assert.equal(fresh.cloud.state()?.rev,0)
  await assert.rejects(fresh.cloud.checkFile(wire,payload,true),/occupied/)
})

test('wrong key, corrupted file, different pairing or an occupied device never destroy data',async t=>{
  const {device,wire}=setup(t)
  const d=device(),other=device(true,'other')
  d.friend(1,'direct',false).observe('我们一起去了大阪','e',now,0)
  const {payload}=await d.cloud.exportFile(wire)
  await assert.rejects(d.cloud.checkFile(client(newSecret()),payload,true),/integrity/)
  await assert.rejects(d.cloud.checkFile(wire,payload.slice(0,-4)+'xx"}',true),/integrity/)
  await assert.rejects(other.cloud.checkFile(wire,payload,true),/scope/)
  await assert.rejects(d.cloud.checkFile(wire,payload,true),/occupied/)
  assert.equal(d.memoryCount(1),1)
  assert.equal(other.memoryCount(2),0)
})

import { parseBook } from '../src/lifetime-store.ts'
import { policyDigest,continuity,authenticate } from '../src/relay-auth.ts'
import { exchange } from '../src/relay-memory.ts'

function prepare41(d:Directory){
  const dm=d.friend(1,'direct',false),cat=d.friend(2,'cat',true),frog=d.friend(2,'frog',true)
  const intro=(who:typeof cat,role:string)=>/核对号 (\w+)/.exec(who.plan('我是'+role,role,now)!.run())![1]
  d.enableGPT(1,20,now)
  d.configure({mode:'auto',group:2,unlimited:true},now)
  d.roster().setup('Kit','F')
  d.roster().confirm(intro(cat,'师傅猫'),intro(frog,'蛤蟆子'),now)
  relink(d,1,2)
  const book=parseBook(JSON.stringify({memory_id:'Q1',memory_type:'REAL_EVENT',title:'郊外散步',
    participants:['鸭仔','师傅猫'],event:'鸭仔去植物园找了蓝风铃。',source:'来源不应出现在工作副本',source_evidence:'证据只备份',eligible_for_import:true,
    visibility:'private',confirmed:true,keywords:['郊外'],recall_triggers:['植物园']}))
  d.installLife(book)
  return {dm,cat,frog,book}
}
function relink(d:Directory,dm:number,room:number){
  const code=d.identify('dm','direct','direct','关联群身份 蛤蟆子','ticket-'+dm,now)!.split('\n').at(-1)!
  const token=d.identify('group','club','frog',code,'issue-'+room,now)!.split('\n').at(-1)!
  assert.match(d.identify('dm','direct','direct',token,'redeem-'+dm,now)!,/已关联/)
}
test('4.1 both encrypted copies restore the album locked to the same verified pair, or remove it after unlink',async t=>{
  const {wire,device,objects,db}=setup(t)
  const d=device()
  const {book,dm}=prepare41(d)
  await d.cloud.sync(wire,'push')
  assert.equal(await d.cloud.verify(wire),1)
  assert.equal(d.cloud.albumStatus()?.synced,true)
  const {d1,r2}=await d.cloud.drill(wire)
  assert.deepEqual(d1,r2)
  assert.equal(d1.ok&&d1.life,1)
  assert.ok(![...objects.values()].join('').includes('蓝风铃'))
  assert.ok(!String(db.prepare('SELECT data FROM blocks').get()!.data).includes('蓝风铃'))
  for(const op of ['pull','recover'] as const){
    const restored=device(true)
    await restored.cloud.sync(wire,op)
    assert.equal(restored.life(),undefined)
    assert.equal(restored.cloud.albumStatus()?.pending,true)
    assert.equal(await restored.cloud.verify(wire),1)
    relink(restored,2,1)
    assert.deepEqual(restored.life()?.rows,book.rows)
    assert.equal(await restored.cloud.verify(wire),1)
  }
  const {payload}=await d.cloud.exportFile(wire)
  const fresh=device(true)
  await fresh.cloud.checkFile(wire,payload,true)
  assert.equal(fresh.life(),undefined)
  relink(fresh,2,1)
  assert.deepEqual(fresh.life()?.rows,book.rows)
  dm.plan('取消关联','unlink',now)!.run()
  assert.equal(d.cloud.albumStatus(),undefined)
  await d.cloud.sync(wire,'push')
  assert.equal(await d.cloud.verify(wire),2)
  const verified=device(true)
  await verified.cloud.sync(wire,'recover')
  assert.equal(verified.cloud.albumStatus(),undefined)
})
test('4.1 web and QQ share selective recall and learning, old web sessions expire on unlink',t=>{
  const d=setup(t).device()
  const {dm,cat}=prepare41(d)
  const web=d.webMemory(d.life()!.key)
  assert.match(web('还记得植物园吗？').answer!,/蓝风铃/)
  assert.match(dm.plan('当时还有谁？','ask',Date.now())!.run(),/师傅猫/)
  const turn=web('我喜欢冰淇淋')
  turn.commit!()
  assert.match(web('我的自动记忆').answer!,/冰淇淋/)
  assert.match(dm.plan('我喜欢什么？','ask2',Date.now())!.run(),/冰淇淋/)
  cat.observe('我喜欢巧克力','group',now,cat.revision())
  assert.match(JSON.stringify(web('群里师傅猫喜欢什么？')),/巧克力/)
  assert.equal(web('取消关联').commit,undefined)
  const group=()=>cat.plan('还记得植物园吗？','event',Date.now())
  assert.doesNotMatch(group()?.run()??'',/蓝风铃/)
  assert.equal(web.share('Q1',true),true)
  const pending=group()!
  assert.match(pending.run(),/蓝风铃/)
  assert.equal(web.share('Q1',false),false)
  assert.equal(pending.valid!(),false)
  assert.doesNotMatch(group()?.run()??'',/蓝风铃/)
  assert.ok(d.life())
  dm.plan('取消关联','off',now)!.run()
  assert.throws(()=>web('讲讲以前的事'),/life-link/)
})
test('4.1 standby inbox is replay-safe, signed, role-bound and excludes hidden notes and evidence',async t=>{
  const d=setup(t).device()
  const {dm}=prepare41(d)
  dm.observe('我喜欢草莓，保密','hidden',now,dm.revision())
  const creds={appId:'demo',appSecret:'only-a-test-password'}
  const digest=policyDigest(d.standbyPolicy('demo'))
  d.setRelay(digest)
  let acks=0
  const request:typeof fetch=async(input,init)=>{
    const req=new Request(input,init)
    const body=await req.text()
    const token=req.headers.get('authorization')!.slice(7)
    assert.ok(authenticate(creds.appSecret,continuity(digest,body),token))
    assert.ok(!authenticate(creds.appSecret,continuity(digest,'{}'),token))
    const {ack,snapshot}=JSON.parse(body)
    if(snapshot){
      assert.doesNotMatch(body,/草莓|证据只备份|来源不应出现/)
      assert.match(body,/蓝风铃/)
    }
    if(ack){
      assert.match(body,/大阪/)
      if(!acks++)throw Error('disconnect')
      return Response.json({ready:true,changes:[]})
    }
    return Response.json({ready:true,changes:[{id:'a'.repeat(64),seq:1,at:now,slot:'dm',line:'我昨天去了大阪'}]})
  }
  await assert.rejects(exchange(creds,d,request,true),/disconnect/)
  await exchange(creds,d,request,true)
  assert.equal(d.memorySummary(1).events,1)
  assert.equal(d.memorySummary(2).events,0)
  dm.plan('取消关联','off',now)!.run()
  await assert.rejects(exchange(creds,d,request,true),/identity/)
})

import { provision } from '../src/handoff-setup.ts'
test('4.1 preparation writes both secrets in one request only to the matching Cloudflare account',async t=>{
  const d=setup(t).device()
  prepare41(d)
  const creds={appId:'demo',appSecret:'private-mocked-bot-credential'}
  const token='token-for-test-only-not-real'
  let count=0,domain='other',route=''
  const request:typeof fetch=async(input,init)=>{
    const req=new Request(input,init)
    assert.equal(req.redirect,'error')
    if(req.url.endsWith('/health')){
      assert.equal(req.headers.has('authorization'),false)
      return Response.json({service:'yazi-qq-standby',version:'4.1',configured:false})
    }
    assert.equal(new URL(req.url).hostname,'api.cloudflare.com')
    assert.equal(req.headers.get('authorization'),'Bearer '+token)
    if(req.url.endsWith('/subdomain'))return Response.json({success:true,result:{subdomain:domain}})
    count++
    assert.equal(req.method,'PATCH')
    assert.ok(req.url.endsWith('/workers/scripts/yazi-qq-standby/secrets-bulk'))
    const {secrets}=await req.json()
    assert.equal(secrets.QQ_APP_SECRET.text,creds.appSecret)
    const p=JSON.parse(secrets.YAZI_ROOMS.text)
    assert.equal(p.memory,true)
    assert.equal(p.auto,true)
    assert.equal(p.role,'蛤蟆子')
    assert.equal(p.group.members.length,2)
    assert.doesNotMatch(secrets.YAZI_ROOMS.text,/风铃|private-mocked|token-for-test/)
    route=p.route
    return Response.json({success:true})
  }
  const ask=(line:string)=>line.includes('账户 ID')?'a'.repeat(32):token
  await assert.rejects(provision(d,creds,ask,request),/cf-setup/)
  assert.equal(count,0)
  domain='yazi-studio-6d7e87'
  const uri=await provision(d,creds,ask,request)
  assert.equal(count,1)
  assert.ok(uri?.endsWith('/qq/'+route))
  assert.ok(!uri?.includes(creds.appSecret))
})
test('4.1 both directions retain the selected album thread across a handoff without adding a memory',t=>{
  const d=setup(t).device()
  const {dm}=prepare41(d)
  const copy=d.workingCopy()
  const epoch=copy.slots.find(s=>s.slot==='dm')!.edition
  const at=Date.now()
  const after=d.workingCopy([{seq:12,id:'f'.repeat(64),line:'',at,slot:'dm',focus:'Q1',edition:epoch}])
  assert.equal(after.slots.find(s=>s.slot==='dm')!.last?.id,'Q1')
  assert.match(dm.plan('当时还有谁？','follow',at+1)!.run(),/师傅猫/)
  assert.equal(d.memorySummary(1).total,0)
})

test('4.1.1 original backup device activates standby with no operator token and can recover the callback',async t=>{
  const {device,wire}=setup(t),d=device()
  prepare41(d)
  const {createPublicKey,verify}=await import('node:crypto')
  const publicKey=createPublicKey({format:'der',type:'spki',key:Buffer.concat([
    Buffer.from('302a300506032b6570032100','hex'),Buffer.from(wire.pub,'base64url')])})
  const creds={appId:'demo',appSecret:'synthetic-test-secret'}
  let route='',count=0
  const request:typeof fetch=async(input,init)=>{
    const req=new Request(input,init)
    assert.equal(req.redirect,'error')
    assert.equal(new URL(req.url).hostname,'yazi-qq-standby.yazi-studio-6d7e87.workers.dev')
    if(req.url.endsWith('/health'))return Response.json({service:'yazi-qq-standby',version:'4.1.1',
      devicePairing:true,configured:!!route})
    if(req.url.endsWith('/inspect'))return Response.json({pairedRoute:route,memory:{ready:false},callback:false})
    assert.ok(req.url.endsWith('/pair-mac'))
    const body=await req.text()
    const sig=Buffer.from(req.headers.get('x-yazi-signature')!,'base64url')
    const stamp=req.headers.get('x-yazi-time')!
    assert.ok(verify(null,Buffer.from(['yazi-qq-standby/device-enrollment/v1',stamp,sha(body)].join('\n')),publicKey,sig))
    assert.equal(JSON.parse(body).QQ_APP_SECRET,creds.appSecret)
    assert.ok(!body.includes(wire.pub)&&!body.includes('蓝风铃'))
    route=JSON.parse(JSON.parse(body).YAZI_ROOMS).route
    count++
    return new Response(null,{status:204})
  }
  const ask=()=>{throw Error('Unexpected token request')}
  await assert.rejects(provision(d,creds,ask,request),/pair-key/)
  const url=await provision(d,creds,ask,request,wire.signPair)
  assert.ok(url?.endsWith('/qq/'+route))
  assert.equal(await provision(d,creds,ask,request,wire.signPair),url)
  assert.equal(count,1)
})

test('4.4 audit verifies both copies, limits reads, reports stale snapshots and retries failed checks',async t=>{
  const {device,wire,objects}=setup(t)
  const d=device()
  const {dm}=prepare41(d)
  await d.cloud.sync(wire,'push')
  assert.deepEqual(await d.cloud.audit(wire,now),{rev:1,album:1})
  assert.equal(d.cloud.auditStatus().current,true)
  const [key,value]=[...objects.entries()][0]
  objects.delete(key)
  assert.equal(await d.cloud.audit(wire,now+60000),undefined)
  await assert.rejects(d.cloud.audit(wire,now+86400000))
  assert.equal(d.cloud.auditStatus().current,false)
  assert.ok(d.cloud.auditStatus().row?.error)
  objects.set(key,value)
  assert.equal(await d.cloud.audit(wire,now+86410000),undefined)
  assert.deepEqual(await d.cloud.audit(wire,now+87000000),{rev:1,album:1})
  dm.observe('我昨天去了大阪','new',now,dm.revision())
  assert.equal(d.cloud.auditStatus().pending,true)
  await assert.rejects(d.cloud.audit(wire,now,true),/changed/)
  await d.cloud.sync(wire,'push')
  assert.equal(d.cloud.auditStatus().current,false)
  assert.deepEqual(await d.cloud.audit(wire,now+87600000),{rev:2,album:1})
})

test('4.4 changes during a relay upload require another projection before reporting success',async t=>{
  const d=setup(t).device()
  const {dm}=prepare41(d)
  d.setRelay(policyDigest(d.standbyPolicy('demo')))
  let sent=0
  const generation=await exchange({appId:'demo',appSecret:'only-test'},d,async(_,init)=>{
    const body=String(init?.body)
    if(!sent++){
      assert.doesNotMatch(body,/乌龙茶/)
      dm.observe('我喜欢乌龙茶','newer',now,dm.revision())
    }else assert.match(body,/乌龙茶/)
    return Response.json({ready:true,changes:[]})
  },true)
  assert.equal(sent,2)
  assert.equal(generation,d.relayGeneration())
})

import {preferences,defaults} from '../src/album-preferences.ts'
import {portableRows} from '../src/lifetime-store.ts'
import {prime} from '../src/relay-memory.ts'
import {mkdtempSync,rmSync,writeFileSync,symlinkSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

function diskAlbum(t:TestContext){
  const backend=setup(t)
  const home=mkdtempSync(join(tmpdir(),'yazi-tier-'))
  const path=join(home,'access.sqlite')
  let d=new Directory(path,'demo')
  d.redeem('dm','direct',d.issue('dm',now),now)
  d.redeem('group','club',d.issue('group',now),now)
  d.cloud.attach(backend.wire.pub,true)
  const {book,dm}=prepare41(d)
  dm.observe('我昨天去了水族馆','recent',now,0)
  const two=parseBook(portableRows([...book.rows,{...book.rows[0],id:'Q2',event:'单独的藏书测试片段',title:'旧街'}])
    .map(r=>JSON.stringify(r)).join('\n'))
  const sql=new DatabaseSync(path)
  t.after(()=>{sql.close();d.close();rmSync(home,{recursive:true,force:true})})
  return {...backend,d,sql,home,book,two,restart(){d.close();d=new Directory(path,'demo');return d},
    persisted(){return String(sql.prepare('SELECT data FROM private_book').get()!.data)}}
}
test('cloud album preserves sharing, restores both copies and never pushes a cold subset',async t=>{
  const b=diskAlbum(t),{d,wire}=b
  d.webMemory(d.life()!.key).share('Q1',true)
  await d.cloud.sync(wire,'push')
  assert.deepEqual(await d.cloud.arrange(wire,new Set(['Q1']),b.two),{rev:2,total:2,resident:1})
  assert.equal(d.webMemory(d.life()!.key).share('Q1'),true)
  assert.equal(d.webMemory(d.life()!.key).share('Q2'),false)
  assert.match(b.persisted(),/蓝风铃/)
  assert.doesNotMatch(b.persisted(),/藏书测试片段/)
  assert.equal(d.cloud.auditStatus().current,true)
  const cold=b.restart()
  assert.equal(cold.life()!.rows.length,1)
  assert.equal(cold.cloud.albumStatus()!.total,2)
  assert.match(cold.friend(1,'direct',false).plan('翻翻旧相册','q',now)!.run(),/云端相册有 2 条.*常驻的 1 条/)
  assert.throws(()=>cold.workingCopy(),/cloud-album/)
  assert.throws(()=>cold.installLife(b.book,true),/tiered/)
  await assert.rejects(cold.cloud.erase(wire),/tiered/)
  const broken=client(b.secret,async()=>{throw Error('offline')})
  cold.friend(1,'direct',false).observe('我去过大阪','new',now+1,0)
  await assert.rejects(cold.cloud.sync(broken,'push'))
  assert.equal((await wire.request('/head')).rev,2)
  await cold.cloud.sync(wire,'push')
  assert.equal(cold.life()!.rows.length,2)
  assert.equal(cold.cloud.albumStatus()?.resident,1)
  assert.equal(await cold.cloud.verify(wire),3)
  const test=await cold.cloud.drill(wire)
  assert.deepEqual(test.d1,test.r2)
  assert.equal(test.d1.ok&&test.d1.life,2)
  const restored=b.device(true)
  await restored.cloud.sync(wire,'recover')
  relink(restored,2,1)
  assert.deepEqual(restored.life()?.rows,b.two.rows)
  assert.equal(restored.memoryCount(2),2)
  assert.equal((await b.restart().cloud.exportFile(wire)).report.life,2)
  const again=b.restart()
  await again.cloud.arrange(wire,new Set(['Q2']))
  assert.doesNotMatch(b.persisted(),/蓝风铃/)
  const online=b.restart()
  assert.equal(await online.cloud.fullLocal(wire),2)
  assert.equal(b.restart().life()?.rows.length,2)
  assert.equal((await wire.request('/head')).rev,3)
})
test('no local eviction on conflicting input, damaged backups or a concurrent note',async t=>{
  const b=diskAlbum(t),{d,wire}=b
  const keep=new Set(['Q1'])
  await d.cloud.sync(wire,'push')
  const altered=structuredClone(b.two)
  altered.rows[0].event='不同的经历'
  await assert.rejects(d.cloud.arrange(wire,keep,altered),/album-diff/)
  await assert.rejects(d.cloud.arrange(wire,new Set(['Q3']),b.two),/selection/)
  assert.equal((await wire.request('/head')).rev,1)
  let fail=false
  const damaged=client(b.secret,async(u,opts)=>{
    if(fail&&String(u).endsWith('/recover'))throw Error('damaged')
    if(String(u).endsWith('/push'))fail=true
    return b.transport(u,opts)
  })
  await assert.rejects(d.cloud.arrange(damaged,keep,b.two))
  assert.match(b.persisted(),/藏书测试片段/)
  assert.equal(d.cloud.cold(),false)
  let checks=0
  const during=client(b.secret,async(u,opts)=>{
    if(String(u).endsWith('/recover')&&++checks===2)
      d.friend(1,'direct',false).observe('我昨天去了杭州','changed',now+5,0)
    return b.transport(u,opts)
  })
  await assert.rejects(d.cloud.arrange(during,keep,b.two),/changed/)
  assert.match(b.persisted(),/藏书测试片段/)
  await d.cloud.arrange(wire,keep,b.two)
  assert.doesNotMatch(b.persisted(),/藏书测试片段/)
  const cold=b.restart()
  b.db.exec("UPDATE blocks SET data='corrupt'")
  await cold.cloud.hydrate(wire)
  assert.deepEqual(cold.life()?.rows,b.two.rows)
  await assert.rejects(cold.cloud.verify(wire))
})
test('album preferences are private, restricted to IDs and refuse linked files',t=>{
  const {home}=diskAlbum(t)
  const path=join(home,'Yazi','keep.txt')
  assert.equal(preferences(home).size,defaults.length)
  assert.equal(statSync(path).mode&0o077,0)
  writeFileSync(path,'Q1 # test\nQ2\n')
  assert.deepEqual([...preferences(home)],['Q1','Q2'])
  writeFileSync(path,'../../file')
  assert.throws(()=>preferences(home),/selection/)
  rmSync(path)
  symlinkSync(join(home,'access.sqlite'),path)
  assert.throws(()=>preferences(home),/folder/)
})
test('preparing a callback sends a signed working copy without switching the Mac or acknowledging new notes',async t=>{
  const {d}=diskAlbum(t)
  const creds={appId:'demo',appSecret:'secret'}
  const digest=policyDigest(d.standbyPolicy('demo'))
  let count=0
  const mock=(waiting=0):typeof fetch=>async(u,o)=>{
    if(String(u).endsWith('/inspect'))return Response.json({callback:false,revoked:false,memory:{waiting,ready:false}})
    assert.ok(String(u).endsWith('/continuity'))
    const body=String(o?.body)
    assert.ok(authenticate(creds.appSecret,continuity(digest,body),new Headers(o?.headers).get('Authorization')!.slice(7)))
    assert.equal(JSON.parse(body).ack,0)
    assert.match(body,/蓝风铃/)
    assert.doesNotMatch(body,/证据只备份/)
    count++
    return Response.json({ready:true,changes:[]})
  }
  await prime(creds,d,mock())
  assert.equal(d.relayed(),false)
  await assert.rejects(prime(creds,d,mock(1)),/standby-status/)
  assert.equal(count,1)
})

test('a direct QQ session serves local notes during a stalled fetch, then uses its R2 album without reconnecting',async t=>{
  const {serve,directBot}=await import('../src/qq-online.ts')
  const {scheduleCloud}=await import('../src/cloud-mac.ts')
  const {dispatchEvent}=await import('@tencent-connect/qqbot-nodejs/protocol')
  const b=diskAlbum(t)
  await b.d.cloud.sync(b.wire,'push')
  await b.d.cloud.arrange(b.wire,new Set(['Q2']),b.two)
  b.d.setRelay('legacy-mode')
  const d=b.restart()
  const blocked=Promise.withResolvers<void>(),routes:string[]=[]
  const request:typeof fetch=async(input,init)=>{
    const url=new URL(String(input))
    assert.equal(url.hostname,'yazi-memory-v2.yazi-studio-6d7e87.workers.dev')
    routes.push(url.pathname)
    await blocked.promise
    if(url.pathname==='/pull')return new Response(null,{status:503})
    return b.transport(input,init)
  }
  t.mock.method(globalThis,'fetch',request)
  const finish=scheduleCloud(d.cloud,{getPassword:()=>b.secret,setPassword:()=>assert.fail('unexpected write')})
  const sdk=directBot({appId:'demo',appSecret:'fixture'}) as any
  const sent:string[]=[]
  sdk.sendText=async(to:any,text:string)=>{assert.equal(to.scope,'c2c');sent.push(text)}
  const ask=async(content:string)=>{
    const event=dispatchEvent('C2C_MESSAGE_CREATE',{id:'msg'+sent.length,content,
      timestamp:new Date().toISOString(),author:{user_openid:'direct'}},'demo',console)
    assert.equal(event.action,'message')
    if(event.action==='message')await sdk.handleInboundMessage(event.msg)
    return sent.at(-1)??''
  }
  sdk.start=async()=>{
    await sdk.emit('ready',{})
    assert.ok(!d.relayed())
    assert.match(await ask('旧相册'),/本机常驻的 1 条/)
    assert.match(await ask('查回忆 水族馆'),/水族馆/)
    blocked.resolve()
    await finish()
    assert.ok(routes.includes('/recover'))
    assert.equal(d.cloud.cold(),false)
    assert.match(await ask('翻翻旧相册'),/2 条确认过的记录/)
    assert.match(await ask('还记得植物园吗？'),/蓝风铃/)
    assert.doesNotMatch(d.friend(2,'cat',true).plan('还记得植物园吗？','private',Date.now())?.run()??'',/蓝风铃/)
    assert.doesNotMatch(b.persisted(),/蓝风铃/)
  }
  try{await serve(sdk,d,()=>{},async()=>'本地',undefined,async()=>true)}
  finally{blocked.resolve();await finish()}
})
