import {verifyWebhookSignature} from '@tencent-connect/qqbot-nodejs/protocol'
import {policyDigest,proof,retirement,inspection} from './relay-auth.ts'
import type {Directory} from './qq-access.ts'
import {Buffer} from 'node:buffer'

export const standbyURL='https://yazi-qq-standby.yazi-studio-6d7e87.workers.dev'
type Creds={appId:string,appSecret:string}
type Receiver=(type:string,data:unknown)=>Promise<unknown>
type State='online'|'connecting'|'offline'|'model'|'policy'
const supported=new Set(['GROUP_MESSAGE_CREATE','GROUP_AT_MESSAGE_CREATE','C2C_MESSAGE_CREATE'])

// Verify Tencent's original, unmodified callback on the Mac as well.
export function verifiedEvent(packet:any,secret:string,now=Date.now()){
  if(typeof packet?.body!=='string'||Buffer.byteLength(packet.body)>65536||
    typeof packet.time!=='string'||!/^\d{10,13}$/.test(packet.time)||
    Math.abs(now-Number(packet.time)*(packet.time.length===10?1000:1))>120000||
    !/^[a-f0-9]{128}$/i.test(packet.signature)||!secret)return
  const body=Buffer.from(packet.body)
  if(!verifyWebhookSignature({body,botSecret:secret,timestamp:packet.time,signature:packet.signature}))return
  const event=JSON.parse(packet.body)
  if(event?.op!==0||!supported.has(event.t)||!event.d?.id)return
  return event
}

export function policyChanged(access:Directory,appId:string){
  const digest=access.relayDigest()
  if(!digest)return false
  try{return digest!==policyDigest(access.standbyPolicy(appId))}catch{return true}
}
export async function retireRelay(creds:Creds,digest:string,request=fetch){
  try{
    const result=await request(standbyURL+'/retire',{method:'POST',redirect:'error',signal:AbortSignal.timeout(6500),
      headers:{Authorization:'Bearer '+proof(creds.appSecret,retirement(digest))}})
    return result.status===204
  }catch{return false}
}

export function openRelay(creds:Creds,access:Directory,receive:Receiver,update:(state:State)=>void,
  dial=(url:string,protocols:string[])=>new WebSocket(url,protocols),probe=false){
  const policy=access.standbyPolicy(creds.appId)
  const expected=policyDigest(policy)
  const socket=dial(standbyURL.replace('https:','wss:')+(probe?'/probe':'/relay'),['yazi22',proof(creds.appSecret,policy)])
  let approved=false,healthy=true,ended=false,last=Date.now()
  const offers=new Map<string,number>()
  let resolve!:(ok:boolean)=>void
  const done=new Promise<boolean>(r=>{resolve=r})
  const valid=()=>{
    try{return policyDigest(access.standbyPolicy(creds.appId))===expected}catch{return false}
  }
  function close(){
    if(ended)return
    ended=true
    clearInterval(timer)
    offers.clear()
    try{socket.close()}catch{}
    resolve(approved)
  }
  const timer=setInterval(()=>{
    if(!approved||last>Date.now()||Date.now()-last>45000){close();return}
    if(socket.readyState!==1){close();return}
    try{
      if(!valid()){update('policy');socket.send('revoke');return}
      socket.send('ping')
    }catch{close()}
    for(const [id,t] of offers)if(Date.now()-t>5000)offers.delete(id)
  },15000)
  socket.addEventListener('error',close)
  socket.addEventListener('close',close)
  socket.addEventListener('message',e=>{
    if(ended||typeof e.data!=='string')return
    last=Date.now()
    if(e.data==='connected'){
      approved=true
      if(probe)close()
      else update(healthy?'online':'model')
      return
    }
    if(!approved||e.data==='pong')return
    try{
      const packet=JSON.parse(e.data)
      if(typeof packet.id!=='string'||packet.id.length>64)return
      if(packet.type==='offer'){
        const action=!valid()?'deny':healthy?'ready':'skip'
        if(action==='ready')offers.set(packet.id,Date.now())
        socket.send(JSON.stringify({type:action,id:packet.id}))
        if(action==='deny')update('policy')
      }
      if(packet.type==='event'){
        const at=offers.get(packet.id)
        if(!offers.delete(packet.id)||at===undefined||Date.now()-at>5000||!valid())return
        const frame=verifiedEvent(packet,creds.appSecret)
        if(frame)void receive(frame.t,frame.d).catch(()=>{})
      }
    }catch{/* Ignore malformed or unauthenticated traffic. */}
  })
  return {done,close,health(ok:boolean){healthy=ok;if(approved&&!ended)update(!valid()?'policy':ok?'online':'model')}}
}

type Diagnostic={at:number,outcome:string,ms:number}
const routes:Record<string,string>={mac:'已交给 Mac',sent:'云端回复已获 QQ 接受',denied:'已拒绝',ignored:'未接话',
  token_error:'获取 QQ 授权失败',send_error:'QQ 未接受回复',unknown:'未确认结果'}
export async function inspectRelay(creds:Creds,access:Directory,request=fetch){
  const digest=policyDigest(access.standbyPolicy(creds.appId))
  const result=await request(standbyURL+'/inspect',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{Authorization:'Bearer '+proof(creds.appSecret,inspection(digest))}})
  if(result.status===401)throw Error('handoff-identity')
  if(!result.ok)throw Error('standby-status')
  return result.json()
}
export async function diagnose(creds:Creds,access:Directory,request=fetch){
  const start=performance.now()
  const state=await inspectRelay(creds,access,request)
  const format=(last:Diagnostic|null)=>last?
    new Date(last.at).toLocaleString()+' · '+(Object.hasOwn(routes,last.outcome)?routes[last.outcome]:routes.unknown)+
    ' · '+(last.outcome==='mac'?'交接':'处理')+'耗时 '+Number(last.ms)+' ms':'过去 24 小时未见已处理的授权消息'
  return [
    '自动接管 · '+(state.revoked?'旧配置已停用':state.callback?'已收到平台回调验证请求':'尚未收到平台回调验证请求'),
    'Mac 通道 · '+(state.connected&&!state.revoked?'已连接':'未连接')+' · 本次诊断往返 '+Math.round(performance.now()-start)+' ms',
    '私聊 · '+format(state.dm),'群聊 · '+format(state.group),
    ...(state.memory?['跨渠道记忆 · '+(state.memory.ready?'可用':'待首次同步')+' · 待写回 '+state.memory.waiting+' 条']:[]),
    '交给 Mac 后的实际回复结果和生成耗时请看 --status。'
  ]
}

type DrillState={
  checkedAt?:number,revoked:boolean,callback:boolean,connected:boolean,
  memory?:{ready:boolean,waiting?:number},dm?:Diagnostic|null,group?:Diagnostic|null
}
// Both the cutoff and receipt times come from the Worker. A past success,
// a handoff to a live Mac or only one working channel cannot pass this test.
export async function drill(phase:string,read:()=>Promise<DrillState>,
  pause:()=>Promise<void>=()=>new Promise(r=>setTimeout(r,1500))){
  const fail=(line:string)=>({ok:false,line})
  const cutoff=Number(phase)
  if(!['preflight','baseline','rejoin'].includes(phase)&&!/^\d{13}$/.test(phase))
    return fail('测试起点无效，请重新运行离线测试。')
  let line='尚未确认 Mac 已离线。'
  for(let i=0;i<6;i++){
    if(i)await pause()
    const s=await read()
    if(typeof s.checkedAt!=='number'||!Number.isSafeInteger(s.checkedAt)||!s.callback||s.revoked||!s.memory?.ready)
      return fail('回调或记忆尚未就绪，请先完成接管配置和首次同步。')
    if(phase==='rejoin'){
      if(s.connected&&s.memory.waiting===0)return {ok:true,line:'Mac 已重连，云端待写回已归零。'}
      line=s.connected?'Mac 已连接，仍有记忆待写回。':'尚未确认 Mac 重新连接。'
      continue
    }
    if(phase==='preflight'&&s.memory.waiting)return fail('还有云端记忆待写回，请等同步完成。')
    if(phase==='preflight')return s.connected?{ok:true,line:'回调、记忆和 Mac 连接已就绪。'}:
      fail('请在原 Mac 后台已连接时开始测试。')
    if(phase==='baseline'){
      if(!s.connected)return {ok:true,line:'YAZI_START='+s.checkedAt}
      continue
    }
    if(s.connected)return fail('Mac 已重新连上，本轮无法证明离线接管。')
    const now=s.checkedAt
    if(cutoff>=now||now-cutoff>900000)return fail('测试已过期，请重新运行。')
    const sent=(d?:Diagnostic|null)=>d?.outcome==='sent'&&d.at>cutoff&&d.at<=now
    const dm=sent(s.dm),group=sent(s.group)
    const describe=(d?:Diagnostic|null)=>!d||d.at<=cutoff?'未见新回执':routes[d.outcome]??'结果待确认'
    line='私聊 · '+describe(s.dm)+'\n群聊 · '+describe(s.group)
    if(dm&&group)return {ok:true,line:line+'\n离线测试通过 · 两路新回复均获 QQ 接受。'}
  }
  if(phase==='rejoin')return fail(line+' 请用 --standby-status 复查。')
  return fail(line+'\n未通过离线测试，请核对事件订阅、授权成员和两路回执。')
}
