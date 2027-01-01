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
