import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cast, characterSheets } from '../src/character-sheets.ts'

test('no auto-import, no arbitrary PNGs and no partial activation',t=>{
  const root=mkdtempSync(join(tmpdir(),'yazi-config-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const db=characterSheets(root)
  assert.deepEqual(db.load(cast),[])
  assert.match(db.status(),/未开启/)
  assert.throws(()=>db.install(root),/cast source/)
  writeFileSync(join(root,'yazi.png'),Buffer.alloc(917774))
  assert.throws(()=>db.install(root),/cast source/)
  assert.deepEqual(readdirSync(root),['yazi.png'])
})

test('active installation rejects missing, corrupted and linked references without affecting unrelated files',t=>{
  const root=mkdtempSync(join(tmpdir(),'yazi-config-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const db=characterSheets(root)
  const link=join(root,'cast-v1.7-yazi.png')
  const other=join(root,'personal.png')
  writeFileSync(join(root,'cast-v1.7-enabled'),'1')
  assert.match(db.status(),/校验失败/)
  assert.throws(()=>db.load(['鸭仔']))
  writeFileSync(link,Buffer.alloc(917774))
  assert.throws(()=>db.load(['鸭仔']))
  rmSync(link)
  writeFileSync(other,Buffer.alloc(917774))
  symlinkSync(other,link)
  assert.throws(()=>db.load(['鸭仔']))
  assert.deepEqual(db.load([]),[])
  db.remove()
  db.remove()
  assert.equal(existsSync(other),true)
  assert.deepEqual(db.load(cast),[])
})

test('download discovery recognizes browser duplicate names and ignores unrelated archives',t=>{
  const root=mkdtempSync(join(tmpdir(),'yazi-download-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const db=characterSheets(root,root)
  for(const name of ['other.zip','Yazi-Cast-v1.7.zip.crdownload','Yazi-Cast-v1.70.zip','Yazi-Cast-v1.7-notes']){
    writeFileSync(join(root,name),'unrelated')
  }
  assert.throws(()=>db.install(),/cast missing/)
  for(const name of ['Yazi-Cast-v1.7 (1).zip','Yazi-Cast-v1.7(2).zip','Yazi-Cast-v1.7 2','Yazi-Cast-v1.7-3.ZIP']){
    const file=join(root,name)
    writeFileSync(file,'unfinished')
    assert.throws(()=>db.install(),/cast source/)
    rmSync(file)
  }
  assert.match(db.status(),/未开启/)
})

test('interactive fallback preserves settings on cancel and never replaces an explicit path',t=>{
  const root=mkdtempSync(join(tmpdir(),'yazi-pick-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const db=characterSheets(root,root)
  const reasons:string[]=[]
  const cancel=(reason:string)=>{reasons.push(reason);return ''}
  assert.throws(()=>db.install(undefined,cancel),/cast cancelled/)
  writeFileSync(join(root,'Yazi-Cast-v1.7.zip'),'truncated')
  assert.throws(()=>db.install(undefined,cancel),/cast cancelled/)
  assert.throws(()=>db.install(join(root,'missing.zip'),cancel),/cast missing/)
  assert.deepEqual(reasons,['cast missing','cast source'])
  assert.deepEqual(readdirSync(root),['Yazi-Cast-v1.7.zip'])
})
