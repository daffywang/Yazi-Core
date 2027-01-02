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
  assert.match(start,/stub-npm ci/)
  assert.match(start,/CLI --online/)
})

test('a delayed stop times out without deleting the job definition or claiming success',t=>{
  const b=fixture(t)
  const result=spawnSync('/bin/bash',[b.file,'--stop'],{env:{...b.env,DELAY:'999'},encoding:'utf8'})
  assert.equal(result.status,1)
  assert.match(result.stdout,/仍在退出/)
  assert.equal(existsSync(b.plist),true)
})

test('online rechecks the job after runtime selection without reinstalling over a running agent',t=>{
  const b=fixture(t)
  assert.doesNotMatch(b.run('--online'),/stub-npm ci/)
  writeFileSync(join(b.root,'remaining'),'1\n')
  assert.match(b.run('--online'),/stub-npm ci/)
})

test('offline drill refuses unready configurations and restores the agent on success, failure or EOF',t=>{
  const {root,env}=fixture(t)
  const script=join(root,'scripts','mac-v41.sh')
  const testScript=readFileSync(new URL('../scripts/mac-v41.sh',import.meta.url),'utf8')
    .replace('! -t 0','1 == 0').replaceAll(' </dev/tty','')
  writeFileSync(script,testScript)
  writeFileSync(join(root,'scripts','mac-qq.sh'),`
    echo "$1 \${YAZI_DRILL:-}" >>"$HOME/calls"
    case "$1" in
      --status) echo '后台已加载 · QQ 自动接管 · 单一回调入口' ;;
      --standby-status)
        case "$YAZI_DRILL" in
          preflight) [[ "$MODE" != "unready" ]] ;;
          baseline) echo 'YAZI_START=1798779298898' ;;
          rejoin) exit 0 ;;
          1798779298898) [[ "$MODE" == "success" ]] ;;
          *) exit 3 ;;
        esac ;;
      --stop|--online|--cloud-sync|--cloud-verify) exit 0 ;;
      *) exit 3 ;;
    esac
  `)
  for(const MODE of ['success','failure','unready','cancel']){
    writeFileSync(join(root,'calls'),'')
    const done=spawnSync('/bin/bash',[script,'--test-offline'],{env:{...env,MODE},encoding:'utf8',input:MODE==='cancel'?'\n':'\n\n'})
    assert.equal(done.status===0,MODE==='success',done.stderr+done.stdout)
    const log=readFileSync(join(root,'calls'),'utf8')
    if(MODE==='unready')assert.doesNotMatch(log,/--stop|--online/)
    else{
      assert.match(log,/--stop [\s\S]*--standby-status baseline[\s\S]*--online \n/)
      if(MODE==='success')assert.match(log,/--online \n--standby-status rejoin\n--cloud-sync \n--cloud-verify \n$/)
      else assert.doesNotMatch(log,/rejoin|--cloud-sync/)
      assert.equal(log.match(/--online/g)?.length,1)
    }
  }
})

test('4.6 upgrade verifies both backups without installing any files or switching channels',t=>{
  const {root,env}=fixture(t)
  const script=join(root,'scripts','mac-v46.sh')
  writeFileSync(script,readFileSync(new URL('../scripts/mac-v46.sh',import.meta.url)))
  writeFileSync(join(root,'scripts','mac-always.sh'),readFileSync(new URL('../scripts/mac-always.sh',import.meta.url),'utf8')
    .replace('! -t 0','1 == 0').replace('/usr/bin/open','echo'))
  writeFileSync(join(root,'scripts','mac-qq.sh'),`
    echo "$1" >>"$HOME/calls"
    case "$1" in
      --status) echo '后台已加载 · Cloudflare 加密备份 · 开启' ;;
      --standby-status) echo '尚未启用自动接管' ;;
      --cloud-verify) [[ "$MODE" != "failed" ]] ;;
      --stop|--online|--cloud-drill|--cloud-sync) exit 0 ;;
      *) exit 3 ;;
    esac
  `)
  for(const [command,MODE] of [['--check','good'],['--upgrade','good'],['--check','failed'],['--handoff','cancel']]){
    writeFileSync(join(root,'calls'),'')
    const run=spawnSync('/bin/bash',[script,command],{env:{...env,MODE},input:'',encoding:'utf8'})
    const log=readFileSync(join(root,'calls'),'utf8')
    assert.equal(run.status===0,MODE==='good',run.stdout+run.stderr)
    assert.doesNotMatch(log,/life-install|handoff-on|circle-on/)
    if(command==='--check')assert.doesNotMatch(log,/--stop|--online|--cloud-sync/)
    if(command==='--upgrade')assert.match(log,/--stop\n--online\n--status\n--cloud-verify\n--cloud-drill\n--standby-status/)
    if(command==='--handoff'){
      assert.match(run.stdout,/跳过文件导入/)
      assert.doesNotMatch(log,/--stop/)
    }
  }
})

test('always-on setup waits for verified Cloudflare takeover and restores the relay on import failure',t=>{
  const {root,env}=fixture(t)
  const path=join(root,'scripts','mac-always.sh')
  writeFileSync(path,readFileSync(new URL('../scripts/mac-always.sh',import.meta.url),'utf8')
    .replace('! -t 0','1 == 0').replace('/usr/bin/open','echo'))
  const album=join(root,'example file.jsonl')
  writeFileSync(album,'stub')
  writeFileSync(join(root,'scripts','mac-qq.sh'),`
    echo "$1" >> "$HOME/calls"
    case "$1" in
      --status) if [[ "$MODE" != 'down' ]]; then echo '后台已加载 · QQ 本机直连'; fi ;;
      --standby-status)
        if [[ -e "$HOME/primed" ]]; then echo '跨渠道记忆 · 可用 · 待写回 0 条'; fi
        if [[ -e "$HOME/primed" && "$MODE" != 'unverified' ]]; then echo '自动接管 · 已收到平台回调验证请求'; fi ;;
      --handoff-prime) touch "$HOME/primed" ;;
      --cloud-album) [[ "$MODE" != 'failure' && -f "$2" ]] ;;
      --handoff-on|--online|--stop|--handoff-prepare) exit 0 ;;
      *) exit 3 ;;
    esac
  `)
  for(const MODE of ['unverified','interrupted','failure','success','down']){
    rmSync(join(root,'primed'),{force:true})
    writeFileSync(join(root,'calls'),'')
    const output=spawnSync('/bin/bash',[path,album],{env:{...env,MODE},encoding:'utf8',
      input:MODE==='interrupted'?'':MODE==='down'?'1\n\n':'\n'})
    const trace=readFileSync(join(root,'calls'),'utf8')
    assert.equal(output.status===0,MODE==='success'||MODE==='down',trace+output.stderr+output.stdout)
    if(MODE==='down')assert.match(trace,/--online\n--handoff-prepare/)
    if(MODE==='unverified'||MODE==='interrupted')assert.doesNotMatch(trace,/--stop|--cloud-album|--handoff-on/)
    else assert.match(trace,/--handoff-prime\n--standby-status\n--stop\n--cloud-album\n--handoff-on/)
  }
})
