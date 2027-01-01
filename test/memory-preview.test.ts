import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync,spawnSync } from 'node:child_process'
import { mkdtempSync,mkdirSync,writeFileSync,rmSync,readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { preview,readArchive } from '../src/memory-preview.ts'

const row=(memory_id:string,extra={})=>JSON.stringify({
  memory_id,memory_type:'REAL_EVENT',event:'私有的测试片段',confirmed:true,source:'测试',
  source_evidence:['只做结构检查'],...extra
})
test('v3.6 archive preview keeps canon separate, rejects weak evidence and never prints payloads',()=>{
  const report=preview([
    row('a'),row('b',{memory_type:'CANON_STORY'}),row('c',{source_evidence:[]}),
    row('d',{confirmed:'true'}),row('e',{visibility:'group'}),row('f',{event:'验证码是123456'}),
    row('g',{memory_type:'INFERENCE'}),row('h',{memory_type:'DRAFT'}),row('i',{memory_type:'PLAN'}),
    row('j',{memory_type:'REJECTED'}),row('k',{memory_type:'UNKNOWN'}),'','[','null'
  ].join('\r\n'))
  for(const s of ['候选 2','REAL_EVENT · 1','CANON_STORY · 1','缺来源或内容 1','待确认 1',
    '需核对范围 1','需检查隐私 1','排除类型 4','需核对类型 1','格式错误 2 条 · 行 13、14'])
    assert.ok(report.includes(s),s)
  assert.doesNotMatch(report,/私有的测试片段|只做结构检查|验证码|123456|UNKNOWN/)
})
test('v3.6 preview holds both sides of duplicate and replacement conflicts regardless of order',()=>{
  const report=preview([row('dup'),row('earlier'),row('dup',{confirmed:false}),row('new',{supersedes:['earlier']})].join('\n'))
  assert.match(report,/重复编号 2 条 · 行 1、3/)
  assert.match(report,/更正关联 2 条 · 行 2、4/)
  assert.doesNotMatch(report,/候选 \d/)
  assert.throws(()=>preview(' \n '))
})
test('v3.6 zipped and plain previews agree and refuse duplicate members without extraction or logging names',t=>{
  const dir=mkdtempSync(join(tmpdir(),'yazi36-'))
  t.after(()=>rmSync(dir,{force:true,recursive:true}))
  const member='07_Yazi_Memory_Database.jsonl'
  const file=join(dir,member),archive=join(dir,'archive.zip'),script=resolve('src/memory-preview.ts')
  mkdirSync(join(dir,'folder'))
  writeFileSync(file,'\uFEFF'+row('z'))
  writeFileSync(join(dir,'folder',member),row('z'))
  execFileSync('/usr/bin/zip',['-q',archive,'folder/'+member],{cwd:dir})
  const before=readdirSync(dir)
  const expected=preview(readArchive(file))
  assert.equal(execFileSync(process.execPath,[script,archive],{encoding:'utf8',cwd:dir}).trim(),expected)
  assert.deepEqual(readdirSync(dir),before)
  execFileSync('/usr/bin/zip',['-q',archive,member],{cwd:dir})
  const failure=spawnSync(process.execPath,[script,archive],{encoding:'utf8',cwd:dir})
  assert.equal(failure.status,1)
  assert.equal(failure.stdout,'')
  assert.doesNotMatch(failure.stderr,/yazi36-|私有的测试片段|archive.zip/)
  assert.deepEqual(readdirSync(dir),before)
})
