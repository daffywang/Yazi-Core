import {verifyWebhookSignature} from '@tencent-connect/qqbot-nodejs/protocol'
import {policyDigest,proof,retirement} from './relay-auth.ts'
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
