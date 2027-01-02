import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Exercise the actual shell control flow without contacting launchd, QQ, npm
// or the user's home. Simulate a job that stays listed after bootout returns.
function fixture(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'yazi-agent-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const bin=join(root,'scripts')
  mkdirSync(bin)
  const plist=join(root,'Library','LaunchAgents','com.daffywang.yazi.qq.plist')
  mkdirSync(join(root,'Library','LaunchAgents'),{recursive:true})
  writeFileSync(plist,'test')
  const file=join(bin,'mac-qq.sh')
  const original=readFileSync(new URL('../scripts/mac-qq.sh',import.meta.url),'utf8')
  const script=original.replaceAll('/bin/launchctl','mock-launch-service')
  assert.doesNotMatch(script,/\blaunchctl\b/)
  writeFileSync(file,script)
  function stub(command:string,body:string){
    writeFileSync(join(bin,command),'#!/bin/bash\n'+body+'\n',{mode:0o700})
  }
  stub('uname','if [[ "$1" == -s ]]; then echo Darwin; else echo arm64; fi')
  stub('sleep','exit 0')
  stub('mock-launch-service',`
    if [[ "$1" == bootout ]]; then echo "$DELAY" > "$HOME/remaining"; exit 0; fi
    [[ "$1" == print ]] || exit 2
    [[ -e "$HOME/remaining" ]] || exit 0
    read -r left < "$HOME/remaining"
    ((left > 0)) || exit 1
    echo "$((left - 1))" > "$HOME/remaining"
  `)
  stub('node',`
    case "$1" in
      -p) echo 24 ;;
      -e) [[ ! -f "$HOME/missing" ]] ;;
      -v) echo v24 ;;
      --input-type=module) echo 'qwen3:4b 4096 2.5GB' ;;
      src/qq-online.ts) echo "CLI $2" ;;
    esac
  `)
  stub('npm','echo "stub-npm $1"')
  stub('ollama','exit 0')
  const env={HOME:root,PATH:bin+':/usr/bin:/bin',DELAY:'4'}
  const run=(arg:string)=>execFileSync('/bin/bash',[file,arg],{env,encoding:'utf8'})
  return {run,file,env,root,plist}
}

test('stop waits for the old job to disappear before online can select its fast path',t=>{
  const b=fixture(t)
  assert.match(b.run('--stop'),/已关闭后台/)
  assert.equal(existsSync(b.plist),false)
  const start=b.run('--online')
  assert.doesNotMatch(start,/stub-npm ci|doctor/)
  assert.match(start,/CLI --online/)
})

test('a delayed stop times out without deleting the job definition or claiming success',t=>{
  const b=fixture(t)
  const result=spawnSync('/bin/bash',[b.file,'--stop'],{env:{...b.env,DELAY:'999'},encoding:'utf8'})
  assert.equal(result.status,1)
  assert.match(result.stdout,/仍在退出/)
  assert.equal(existsSync(b.plist),true)
})

test('online and relink work without Ollama, cloud preflight, model download or package reinstall',t=>{
  const b=fixture(t)
  rmSync(join(b.root,'scripts','ollama'))
  assert.match(b.run('--online'),/CLI --online/)
  writeFileSync(join(b.root,'remaining'),'0\n')
  for(const action of ['--online','--relink']){
    const start=b.run(action)
    assert.doesNotMatch(start,/stub-npm ci|doctor|Ollama|--handoff/)
    assert.ok(start.includes('CLI '+action))
  }
})

test('dependency repair is restricted to a stopped agent and never stops a live bot',t=>{
  const b=fixture(t)
  writeFileSync(join(b.root,'missing'),'yes')
  const r=spawnSync('/bin/bash',[b.file,'--online'],{env:b.env,encoding:'utf8'})
  assert.equal(r.status,1)
  assert.match(r.stdout,/保留原后台/)
  assert.doesNotMatch(r.stdout,/stub-npm ci/)
  assert.ok(existsSync(b.plist))
  writeFileSync(join(b.root,'remaining'),'0\n')
  assert.match(b.run('--online'),/stub-npm ci[\s\S]*CLI --online/)
})

test('retired commands cannot copy QQ credentials, arm the relay or shut down the agent',t=>{
  const b=fixture(t)
  for(const action of ['--handoff-prepare','--handoff-url','--handoff-config','--standby-config','--handoff-prime','--handoff-on','--handoff-off']){
    const r=spawnSync('/bin/bash',[b.file,action],{env:b.env,encoding:'utf8'})
    assert.equal(r.status,2)
    assert.match(r.stdout,/固定由 Mac 直连/)
    assert.doesNotMatch(r.stdout,/CLI /)
  }
  assert.match(b.run('--standby-status'),/CLI --status/)
  assert.ok(existsSync(b.plist))
})

function upgrade(t:TestContext){
  const {root,env}=fixture(t)
  for(const name of ['mac-v46','mac-v41','mac-always'])
    writeFileSync(join(root,'scripts',name+'.sh'),readFileSync(new URL('../scripts/'+name+'.sh',import.meta.url)))
  writeFileSync(join(root,'scripts','mac-qq.sh'),`
    echo "$1" >>"$HOME/calls"
    case "$1" in
      --status)
        if [[ "$MODE" == down ]]; then echo '后台未运行。'
        else echo '后台已加载 · QQ 已连接'; fi
        echo 'Cloudflare 加密备份 · 开启' ;;
      --cloud-album) [[ "$MODE" != failed && -f "$2" ]] ;;
      --cloud-verify) [[ "$MODE" != failed ]] ;;
      --stop|--online|--cloud-drill) exit 0 ;;
      *) exit 3 ;;
    esac
  `)
  const album=join(root,'file with spaces.jsonl')
  writeFileSync(album,'stub')
  function run(name:string,MODE:string,...args:string[]){
    writeFileSync(join(root,'calls'),'')
    const r=spawnSync('/bin/bash',[join(root,'scripts',name+'.sh'),...args],{env:{...env,MODE},input:'',encoding:'utf8'})
    return {status:r.status,log:readFileSync(join(root,'calls'),'utf8').trim().split('\n').filter(Boolean)}
  }
  return {run,album}
}

test('old wrappers no longer provision the relay or require a running Mac to come online',t=>{
  const {run}=upgrade(t)
  for(const mode of ['down','up']){
    const expected={status:0,log:['--online']}
    assert.deepEqual(run('mac-always',mode),expected)
    assert.deepEqual(run('mac-v41',mode,'--resume'),expected)
    for(const name of ['mac-v41','mac-v46']){
      for(const action of ['--test-offline','--handoff'])
        assert.deepEqual(run(name,mode,action),{status:2,log:[]})
    }
  }
})

test('backup diagnosis is read only, upgrade starts local QQ before any remote check',t=>{
  const {run}=upgrade(t)
  const log=['--status','--cloud-verify','--cloud-drill']
  assert.deepEqual(run('mac-v46','up','--check'),{status:0,log})
  for(const mode of ['down','failed'])
    assert.deepEqual(run('mac-v46',mode,'--check'),{status:1,log})
  assert.deepEqual(run('mac-v46','failed','--upgrade'),{status:1,log:['--online',...log]})
})

test('explicit album imports restore direct QQ on success and cloud failure',t=>{
  const {run,album}=upgrade(t)
  const log=['--status','--stop','--cloud-album','--online']
  assert.deepEqual(run('mac-always','up',album),{status:0,log})
  assert.deepEqual(run('mac-always','failed',album),{status:1,log})
  assert.deepEqual(run('mac-always','down',album+'missing'),{status:1,log:['--online']})
})

test('online boots a stopped launch agent, replaces a legacy heartbeat and leaves a healthy worker alone',t=>{
  const {root}=fixture(t)
  // Run the actual CLI and SQLite in isolated subprocesses. Simulate only
  // the Mac boundaries and READY event. No network, real login or QQ sends.
  const preload=join(root,'mac-fixture.mjs')
  writeFileSync(preload,`
    import child from 'node:child_process'
    import {registerHooks,syncBuiltinESMExports} from 'node:module'
    import {appendFileSync,writeFileSync} from 'node:fs'
    const home=process.env.HOME
    Object.defineProperty(process,'platform',{value:'darwin'})
    globalThis.fetch=async()=>{throw Error('unexpected network')}
    registerHooks({
      resolve(specifier,context,next){
        if(specifier==='@napi-rs/keyring')return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(
          'export class Entry {getPassword(){return JSON.stringify({appId:"demo",appSecret:"test"})}}')}
        return next(specifier,context)
      }
    })
    child.execFileSync=(cmd,args)=>{
      if(cmd==='/usr/bin/plutil')return
      if(cmd!=='/bin/launchctl')throw Error('unexpected binary')
      if(args[0]==='print'){
        if(process.env.MODE==='down')throw Error('stopped')
        return
      }
      appendFileSync(home+'/calls',args[0]+'\\n')
      writeFileSync(home+'/Library/Application Support/YaziQQ/status.json',
        JSON.stringify({at:Date.now(),transport:'websocket',release:process.env.RELEASE,state:'online',modelReady:false}))
    }
    syncBuiltinESMExports()
  `)
  const storage=join(root,'Library','Application Support','YaziQQ')
  mkdirSync(storage,{recursive:true})
  const RELEASE=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version
  for(const MODE of ['down','legacy','previous','direct']){
    if(MODE==='previous')writeFileSync(join(storage,'status.json'),JSON.stringify({at:Date.now(),state:'online',transport:'websocket',release:'4.6.3'}))
    if(MODE==='legacy')writeFileSync(join(storage,'status.json'),JSON.stringify({at:Date.now(),state:'online'}))
    writeFileSync(join(root,'calls'),'')
    const r=spawnSync(process.execPath,['--import',preload,'src/qq-online.ts','--online'],{
      env:{HOME:root,MODE,RELEASE,PATH:process.env.PATH},encoding:'utf8',timeout:15000})
    assert.equal(r.status,0,r.stderr+r.stdout)
    assert.match(r.stdout,/后台已加载 · QQ 已连接/)
    assert.match(r.stdout,/本地模型暂未就绪/)
    assert.equal(readFileSync(join(root,'calls'),'utf8'),MODE==='down'?'bootstrap\n':MODE!=='direct'?'kickstart\n':'')
  }
})

test('memory upgrade checks the source before stopping and requires an active worker to confirm success',t=>{
  const {root,env}=fixture(t)
  const script=join(root,'scripts','mac-memories.sh')
  writeFileSync(script,readFileSync(new URL('../scripts/mac-memories.sh',import.meta.url)))
  writeFileSync(join(root,'scripts','mac-qq.sh'),`
    echo "$1" >>"$HOME/calls"
    if [[ "$1" == "$FAIL" ]]; then exit 1; fi
  `)
  const commands=['--check-album','--stop','--cloud-memories','--online','--confirm-memories']
  for(const FAIL of [...commands,'']){
    writeFileSync(join(root,'calls'),'')
    const run=spawnSync('/bin/bash',[script],{env:{...env,FAIL},encoding:'utf8'})
    const log=readFileSync(join(root,'calls'),'utf8').trim().split('\n')
    assert.deepEqual(log,FAIL?commands.slice(0,FAIL==='--cloud-memories'?4:commands.indexOf(FAIL)+1):commands)
    assert.equal(run.status===0,FAIL==='')
  }
})

test('new friend upgrade enables the verified circle before online, independent of any album file',t=>{
  const {root,env}=fixture(t)
  const script=join(root,'scripts','mac-friends.sh')
  writeFileSync(script,readFileSync(new URL('../scripts/mac-friends.sh',import.meta.url)))
  const run=spawnSync('/bin/bash',[script],{env,encoding:'utf8'})
  assert.equal(run.status,0,run.stderr+run.stdout)
  assert.match(run.stdout,/CLI --circle-on[\s\S]*CLI --online/)
  assert.doesNotMatch(run.stdout,/--stop|--cloud|--check-album|--relink/)
})

test('selected album path is passed intact on both checks and never on restart',t=>{
  const {root,env}=fixture(t)
  const script=join(root,'scripts','mac-memories.sh')
  writeFileSync(script,readFileSync(new URL('../scripts/mac-memories.sh',import.meta.url)))
  writeFileSync(join(root,'scripts','mac-qq.sh'),'echo "$# $1 $2" >>"$HOME/calls"\n')
  const run=spawnSync('/bin/bash',[script,'data files/album (1).jsonl'],{cwd:root,env,encoding:'utf8'})
  assert.equal(run.status,0,run.stderr)
  const file=join(root,'data files','album (1).jsonl')
  assert.equal(readFileSync(join(root,'calls'),'utf8'),
    '2 --check-album '+file+'\n1 --stop \n2 --cloud-memories '+file+'\n1 --online \n1 --confirm-memories \n')
})

test('room recall upgrade brings up current QQ before permission changes and accepts revocation while running',t=>{
  const {root,env,run}=fixture(t)
  const script=join(root,'scripts','mac-recall.sh')
  writeFileSync(script,readFileSync(new URL('../scripts/mac-recall.sh',import.meta.url)))
  const start=spawnSync('/bin/bash',[script,'V1','V2'],{env,encoding:'utf8'})
  assert.equal(start.status,0,start.stderr+start.stdout)
  assert.match(start.stdout,/CLI --online[\s\S]*CLI --room-memories[\s\S]*CLI --confirm-memories/)
  assert.doesNotMatch(start.stdout,/--stop|--relink|--cloud-/)
  assert.match(run('--room-memories-off'),/CLI --room-memories-off/)
})
