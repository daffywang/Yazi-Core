import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,writeFileSync,mkdirSync,statSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {parseBook,digest} from '../src/lifetime-store.ts'
import {complete,deskCopy,publishedAlbum} from '../src/personal-album.ts'
import {renderBook} from '../src/lifetime-web.ts'

test('match a complete edition only, retain selected first-person notes and never overwrite user edits',t=>{
  const home=mkdtempSync(join(tmpdir(),'yazi-doc-'))
  t.after(()=>rmSync(home,{force:true,recursive:true}))
  mkdirSync(join(home,'Downloads'))
  mkdirSync(join(home,'Yazi'),{mode:0o700})
  const text=['绿玻璃','紫丝带'].map((item,i)=>JSON.stringify({memory_id:'E'+i,memory_type:'CANON_STORY',
    title:item,participants:['鸭仔'],event:'鸭仔捡到了'+item+'。',source:'测试',source_evidence:'示例',
    keywords:[item],recall_triggers:[],confirmed:true,eligible_for_import:true,visibility:'private'})).join('\n')
  const book=parseBook(text),expected=digest(book)
  assert.equal(complete(book.rows),false)
  writeFileSync(join(home,'Downloads','Yazi-Album-79.jsonl'),text.replaceAll('绿','红'))
  writeFileSync(join(home,'other.jsonl'),text)
  symlinkSync(join(home,'other.jsonl'),join(home,'Downloads','Yazi-Album-79 (1).jsonl'))
  assert.throws(()=>publishedAlbum(home,expected),/edition-missing/)
  writeFileSync(join(home,'Downloads','Yazi-4.0 (1).html'),renderBook(book.rows,[]))
  assert.equal(digest(publishedAlbum(home,expected)),expected)
  const renamed=join(home,'my album.txt')
  writeFileSync(renamed,text)
  assert.equal(digest(publishedAlbum(home,expected,renamed)),expected)
  for(const path of ['Yazi-Album-79.jsonl','Yazi-Album-79 (1).jsonl','missing'])
    assert.throws(()=>publishedAlbum(home,expected,join(home,'Downloads',path)),/edition-selected/)
  rmSync(join(home,'Downloads','Yazi-4.0 (1).html'))
  writeFileSync(join(home,'Downloads','Yazi-Album-79.jsonl.txt'),text)
  assert.equal(digest(publishedAlbum(home,expected)),expected)
  const save=()=>deskCopy(book.rows,new Set(['E1']),home)
  const path=save()
  assert.equal(save(),path)
  assert.equal(statSync(path).mode&0o077,0)
  assert.match(readFileSync(path,'utf8'),/我捡到了紫丝带/)
  assert.doesNotMatch(readFileSync(path,'utf8'),/绿玻璃|示例|故事里/)
  writeFileSync(path,'修改过')
  assert.throws(save,/desk/)
  assert.equal(readFileSync(path,'utf8'),'修改过')
})

test('a different edition cannot be filed or shared just by reusing album IDs or row counts',async t=>{
  const {reviewedRoomIds,fileAlbum}=await import('../src/personal-album.ts')
  const home=mkdtempSync(join(tmpdir(),'yazi-private-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const book=parseBook(Array.from({length:79},(_,i)=>JSON.stringify({memory_id:'E'+(i+1),
    memory_type:'REAL_EVENT',title:'测试',participants:['鸭仔'],event:'鸭仔捡到了松果。',source:'示例',source_evidence:'示例',
    keywords:[],recall_triggers:[],confirmed:true,eligible_for_import:true,visibility:'private'})).join('\n'))
  assert.throws(()=>reviewedRoomIds(book.rows,['E1','E2']),/room-edition/)
  assert.throws(()=>fileAlbum(book.rows,home),/edition-missing/)
  assert.throws(()=>statSync(join(home,'Yazi','Yazi-Album-79.jsonl')),/ENOENT/)
})
