import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, lstatSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const label='com.daffywang.yazi.qq'
export const storage=join(homedir(),'Library','Application Support','YaziQQ')
const agents=join(homedir(),'Library','LaunchAgents')
const plist=join(agents,label+'.plist')
const heartbeat=join(storage,'status.json')

export function prepare(){
  mkdirSync(storage,{recursive:true,mode:0o700})
  const dir=lstatSync(storage)
  if(!dir.isDirectory()||dir.uid!==process.getuid!()) throw Error('storage')
  chmodSync(storage,0o700)
}

type Credentials={appId:string,appSecret:string}
type Store={getPassword:()=>string|null,setPassword:(value:string)=>void}
function validate(data:Credentials):Credentials{
  if(typeof data?.appId!=='string'||!data.appId.trim()||
    typeof data.appSecret!=='string'||!data.appSecret.trim()) throw Error('credentials')
  return {appId:data.appId,appSecret:data.appSecret}
}

// Only an interactive install can supply a scan callback. No plaintext fallback.
export async function credentials(store:Store,scan?:()=>Promise<Credentials[]>,replace=false){
  const saved=store.getPassword()
  const current=saved===null?null:validate(JSON.parse(saved))
  if(current&&!replace) return {creds:current,first:false}
  if(!scan) throw Error('unlinked')
  const selection=await scan()
  if(selection.length!==1) throw Error('selection')
  const creds=validate(selection[0])
  if(current&&current.appId!==creds.appId) throw Error('wrong bot')
  store.setPassword(JSON.stringify(creds))
  const check=store.getPassword()
  if(!check||check!==JSON.stringify(creds)) throw Error('keychain')
  return {creds,first:!current}
}

const xml=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
export function agentPlist(node:string,root:string,model:string){
  const args=[node,join(root,'src','qq-online.ts'),'--worker']
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map(s=>'<string>'+xml(s)+'</string>').join('')}</array>
<key>WorkingDirectory</key><string>${xml(root)}</string>
<key>EnvironmentVariables</key><dict><key>YAZI_QQ_MODEL</key><string>${xml(model)}</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>30</integer>
</dict></plist>\n`
}

function atomic(path:string,text:string){
  const tmp=path+'.'+process.pid+'.tmp'
  writeFileSync(tmp,text,{mode:0o600,flag:'wx'})
  try{renameSync(tmp,path)}finally{rmSync(tmp,{force:true})}
}
function domain(){return 'gui/'+process.getuid!()}
export function loaded(){
  try{
    execFileSync('/bin/launchctl',['print',domain()+'/'+label],{stdio:'ignore'})
    return true
  }catch{return false}
}
export function install(root:string,model:string){
  if(loaded()) throw Error('running')
  mkdirSync(agents,{recursive:true,mode:0o700})
  rmSync(heartbeat,{force:true})
  atomic(plist,agentPlist(process.execPath,root,model))
  try{
    execFileSync('/usr/bin/plutil',['-lint',plist],{stdio:'ignore'})
    execFileSync('/bin/launchctl',['bootstrap',domain(),plist],{stdio:'ignore'})
  }catch{
    if(!loaded()) rmSync(plist,{force:true})
    throw Error('install')
  }
}

export const states={
  policy:'本机与云端授权不一致，请重新配置接管',starting:'正在启动',connecting:'QQ 连接中或正在重连',online:'QQ 已连接',
  model:'本地 Ollama 或模型未就绪',keychain:'无法读取钥匙串中的 QQ 授权',
  offline:'QQ 未连接，请检查网络和机器人授权',error:'后台启动失败，请检查本地存储和运行环境',
  stale:'尚未收到近期状态，请稍后再查'
}
export const agentRelease='4.6.5'
type State=keyof typeof states
type Details={modelReady?:boolean,album?:'resident'|'full',albumChecked?:boolean}
type Health=Details&{state:State,direct:boolean}
export function report(state:State,details:Details={}){
  atomic(heartbeat,JSON.stringify({state,at:Date.now(),transport:'websocket',release:agentRelease,...details}))
}
export function readHealth(path=heartbeat,now=Date.now()):Health{
  try{
    const {state,at,transport,release,modelReady,album,albumChecked}=JSON.parse(readFileSync(path,'utf8'))
    if(typeof at==='number'&&now>=at&&now-at<60000&&typeof state==='string'&&Object.hasOwn(states,state))
      return {state:state as State,direct:transport==='websocket'&&release===agentRelease,...(albumChecked===true?{albumChecked:true}:{}),
        modelReady:typeof modelReady==='boolean'?modelReady:undefined,
        album:album==='resident'||album==='full'?album:undefined}
  }catch{}
  return {state:'stale',direct:false}
}
export function readState(path=heartbeat,now=Date.now()):State{
  return readHealth(path,now).state
}
export function needsRestart(health:Health){
  return !health.direct||['offline','keychain','error'].includes(health.state)
}

// Reuse the registered agent when migrating an old running process.
// Keep the plist registered even if launchd refuses the restart.
export function restart(){
  rmSync(heartbeat,{force:true})
  try{execFileSync('/bin/launchctl',['kickstart','-k',domain()+'/'+label],{stdio:'ignore',timeout:15000})}
  catch{throw Error('install')}
}
