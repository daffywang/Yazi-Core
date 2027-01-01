import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync,symlinkSync,linkSync } from 'node:fs'
import { resolve,join } from 'node:path'
import { tmpdir } from 'node:os'
import { connectArt, openClawArt,readArtwork } from '../src/openclaw-draw.ts'

const data='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const png={ext:'png' as const,bytes:Buffer.from(data,'base64')}
const signal=new AbortController().signal

function setup(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),'yazi-fixture-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const executable=join(dir,'openclaw')
  const calls=join(dir,'calls')
  writeFileSync(executable,[
    '#!/usr/bin/env node',
    "const fs=require('node:fs'), path=require('node:path')",
    'const args=process.argv.slice(2)',
    "const value=key=>args[args.indexOf(key)+1]",
    "const ref=args.includes('--file')?fs.readFileSync(value('--file')).toString('base64'):null",
    "const files=args.flatMap((arg,i)=>arg==='--file'?[fs.readFileSync(args[i+1]).toString('base64')]:[])",
    "fs.appendFileSync("+JSON.stringify(calls)+",JSON.stringify({args,cwd:process.cwd(),ref,files,key:!!process.env.OPENAI_API_KEY})+'\\n')",
    "if(args.includes('--help')){console.log('--output --model --prompt');process.exit(0)}",
    "if(args.includes('auth')) process.exit(0)",
    "const task=args.includes('edit')?'image.edit':'image.generate'",
    "if(value('--prompt')==='delay'){setTimeout(()=>{},10000);return}",
    "if(value('--prompt')==='bad'){console.error('quota exhausted: private text');process.exit(1)}",
    "const file=path.resolve(value('--output'))",
    "fs.writeFileSync(file,Buffer.from('"+data+"','base64'))",
    "console.log(JSON.stringify({ok:true,provider:'openai',transport:'local',model:'gpt-image-2',capability:task,outputs:[{path:file,mimeType:'image/png'}]}))"
  ].join('\n'),{mode:0o700})
  const read=()=>readFileSync(calls,'utf8').trim().split('\n').map(s=>JSON.parse(s))
  return {dir,executable,read}
}

test('OpenClaw login uses a separate OAuth profile, never an API key or the text profile',t=>{
  const b=setup(t)
  connectArt(b.executable)
  const calls=b.read()
  assert.equal(calls.length,3)
  for(const call of calls){
    assert.deepEqual(call.args.slice(0,2),['--profile','yazi-art'])
    assert.equal(call.key,false)
  }
  assert.deepEqual(calls[1].args.slice(2),['models','auth','login','--provider','openai','--method','oauth','--profile-id','openai:yazi-art'])
  assert.deepEqual(calls[2].args.slice(2),['models','auth','order','set','--provider','openai','openai:yazi-art'])
  assert.throws(()=>connectArt('/bin/false'),/draw cli/)
})

test('OpenClaw generation and editing use isolated temporary directories and exactly one reference',async t=>{
  const b=setup(t)
  const invoke=openClawArt(b.executable)
  const mark=join(b.dir,'not-created')
  const untrusted='flowers & $(touch '+mark+')'
  const [generate,edit]=await Promise.all([invoke(untrusted,undefined,signal),invoke('edit a photo',png,signal)])
  assert.equal(existsSync(mark),false)
  assert.deepEqual(generate,png)
  assert.deepEqual(edit,png)
  const calls=b.read()
  assert.equal(calls.length,2)
  assert.notEqual(calls[0].cwd,calls[1].cwd)
  for(const {args,cwd,ref} of calls){
    assert.deepEqual(args.slice(0,4),['--profile','yazi-art','infer','image'])
    assert.equal(args[args.indexOf('--model')+1],'openai/gpt-image-2')
    assert.equal(args[args.indexOf('--count')+1],'1')
    assert.equal(existsSync(cwd),false)
    if(args[4]==='edit'){
      assert.equal(ref,data)
      assert.equal(args[args.indexOf('--file')+1],'./input.png')
    }else{
      assert.equal(args[4],'generate')
      assert.equal(args.at(-1),untrusted)
      assert.equal(ref,null)
    }
  }
})

test('failed and cancelled jobs do not leak CLI errors, leave files or retry',async t=>{
  const b=setup(t)
  await assert.rejects(openClawArt(b.executable)('bad',png,signal),error=>{
    assert.match(String(error),/额度/)
    assert.doesNotMatch(String(error),/private text/)
    return true
  })
  await assert.rejects(openClawArt(b.executable,800)('delay',png,signal),/太久/)
  await assert.rejects(openClawArt(b.executable)('never',png,AbortSignal.abort()))
  const calls=b.read()
  assert.equal(calls.length,2)
  for(const c of calls) assert.equal(existsSync(c.cwd),false)
})

test('refuse symlinks, hard links, external paths, malformed files and extra images',async t=>{
  const {dir}=setup(t)
  const file=join(dir,'render.png')
  const raw=(path:string,override:object={})=>JSON.stringify({ok:true,transport:'local',provider:'openai',
    model:'gpt-image-2',capability:'image.generate',outputs:[{path}],...override})
  writeFileSync(join(dir,'input.png'),png.bytes)
  symlinkSync(join(dir,'input.png'),file)
  await assert.rejects(readArtwork(dir,raw(file),false))
  rmSync(file)
  linkSync(join(dir,'input.png'),file)
  await assert.rejects(readArtwork(dir,raw(file),false))
  rmSync(file)
  writeFileSync(file,'not an image'.repeat(50))
  await assert.rejects(readArtwork(dir,raw(file),false))
  writeFileSync(file,png.bytes)
  for(const invalid of [raw('./input.png'),raw(resolve(dir,'../render.png')),raw(file,{outputs:[{path:file},{path:file}]}),
    raw(file,{transport:'gateway'}),raw(file,{provider:'other'}),raw(file,{model:'other'}),raw(file,{capability:'image.edit'}),raw(file,{ok:false})])
    await assert.rejects(readArtwork(dir,invalid,false))
})

test('image edit passes each sheet as an ordered --file and cleans up even when the model echoes a sheet',async t=>{
  const b=setup(t)
  const invoke=openClawArt(b.executable)
  const refs=['one','two','three'].map(s=>({ext:'png' as const,bytes:Buffer.from(s)}))
  await invoke('comic',undefined,signal,refs)
  await invoke('edit photo',png,signal,refs)
  await assert.rejects(invoke('echo',undefined,signal,[png]),/没有拿到/)
  const calls=b.read()
  assert.equal(calls.length,3)
  const files=refs.map(i=>i.bytes.toString('base64'))
  assert.deepEqual(calls[0].files,files)
  assert.deepEqual(calls[1].files,[data,...files])
  for(const {args,cwd} of calls){
    assert.equal(args[4],'edit')
    assert.equal(existsSync(cwd),false)
  }
})
