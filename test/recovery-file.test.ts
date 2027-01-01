import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,truncateSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Directory } from '../src/qq-access.ts'
import { client,newSecret } from '../src/cloud-wire.ts'
import { maxEnvelope } from '../src/snapshot-parts.ts'
import { readRecovery,writeRecovery } from '../src/recovery-file.ts'
import { cloudCommand } from '../src/cloud-mac.ts'

test('local recovery commands work without network, refuse replacement and require a stopped, empty target',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'yazi-offline-'))
  const path=join(folder,'副本 1.yazi')
  const d=new Directory(':memory:','test'),target=new Directory(':memory:','test')
  t.after(()=>{d.close();target.close();rmSync(folder,{recursive:true,force:true})})
  for(const db of [d,target])db.redeem('dm','one',db.issue('dm'),Date.now())
  const key=newSecret(),keys={getPassword:()=>key,setPassword:()=>assert.fail('must not replace keys')}
  t.mock.method(globalThis,'fetch',async()=>assert.fail('offline action made a network call'))
  const logs:string[]=[]
  t.mock.method(console,'log',(...args:unknown[])=>logs.push(args.join(' ')))
  d.cloud.attach(client(key).pub,true)
  d.friend(1,'one',false).observe('昨天我们一起去了大阪','first',Date.now(),0)
  await cloudCommand('--cloud-export',d.cloud,keys,true,path)
  assert.equal(statSync(path).mode&0o777,0o600)
  const original=readFileSync(path,'utf8')
  assert.doesNotMatch(original,/大阪|YZ2-/)
  await assert.rejects(cloudCommand('--cloud-export',d.cloud,keys,true,path),/cloud:file/)
  assert.equal(readRecovery(path),original)
  await cloudCommand('--cloud-check-file',target.cloud,keys,true,path)
  assert.equal(target.memoryCount(1),0)
  await assert.rejects(cloudCommand('--cloud-restore-file',target.cloud,keys,true,path),/cloud:locked/)
  assert.equal(target.cloud.state(),undefined)
  await cloudCommand('--cloud-restore-file',target.cloud,keys,false,path)
  assert.match(target.friend(1,'one',false).plan('查回忆 大阪','e',Date.now())!.run(),/大阪/)
  await assert.rejects(cloudCommand('--cloud-restore-file',target.cloud,keys,false,path),/cloud:occupied/)
  assert.equal(target.cloud.state()?.enabled,0)
  assert.ok(!logs.join(' ').includes(key))
  assert.doesNotMatch(logs.join(' '),/大阪/)
})

test('recovery file reader refuses symlinks, directories, empty files and oversized input',t=>{
  const folder=mkdtempSync(join(tmpdir(),'yazi-offline-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const path=join(folder,'file.yazi'),link=join(folder,'alias.yazi')
  writeFileSync(path,'')
  assert.throws(()=>readRecovery(path),/file/)
  assert.throws(()=>readRecovery(folder),/file/)
  symlinkSync(path,link)
  assert.throws(()=>writeRecovery(link,'data'),/file/)
  writeFileSync(path,'data')
  assert.throws(()=>readRecovery(link),/file/)
  truncateSync(path,maxEnvelope+1)
  assert.throws(()=>readRecovery(path),/file/)
})

test('restored episodes answer detail questions offline without restoring an active conversation',async t=>{
  const d=new Directory(':memory:','test'),fresh=new Directory(':memory:','test')
  t.after(()=>{d.close();fresh.close()})
  const now=Date.now()
  for(const db of [d,fresh])db.redeem('dm','owner',db.issue('dm',now),now)
  t.mock.method(globalThis,'fetch',async()=>assert.fail('unexpected network call'))
  const wire=client(newSecret())
  d.cloud.attach(wire.pub,true)
  d.friend(1,'owner',false).observe('昨天我和鸭仔在长沙吃了米粉，因为下雨了，保密','note',now,0)
  const {payload}=await d.cloud.exportFile(wire)
  assert.doesNotMatch(payload,/长沙|米粉|下雨/)
  await fresh.cloud.checkFile(wire,payload,true)
  const f=fresh.friend(1,'owner',false)
  assert.doesNotMatch(f.plan('那次为什么去的？','ask0',now)!.run(),/下雨/)
  const start=f.plan('还记得长沙那次吗？','ask',now)!
  assert.match(start.run(),/米粉/)
  start.sent!()
  assert.match(f.plan('那次为什么去的？','ask2',now)!.run(),/下雨/)
  assert.match(f.plan('我和鸭仔有哪些共同回忆？','pair',now)!.run(),/长沙.*米粉/)
})
