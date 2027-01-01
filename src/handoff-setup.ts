import { execFileSync } from 'node:child_process'
import type { Directory } from './qq-access.ts'
import { standbyURL, inspectRelay } from './qq-relay.ts'
import { policyDigest } from './relay-auth.ts'

type Credentials={appId:string,appSecret:string}
const worker='yazi-qq-standby'
function input(label:string){
  return execFileSync('/usr/bin/osascript',['-e',
    'text returned of (display dialog "' +label+'" default answer "" with hidden answer)'],
    {encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()
}

// Pair only with the pinned Worker using the approved Mac. The legacy API
// flow checks the account subdomain before writing any credentials.
export async function provision(access:Directory,creds:Credentials,ask=input,request=fetch,
  sign?:(body:string)=>Record<string,string>){
  const policy={...access.standbyPolicy(creds.appId),auto:true,memory:true}
  if(!policy.group?.members.length||!policy.role)throw Error('handoff-link')
  const ready=await request(standbyURL+'/health',{redirect:'error',signal:AbortSignal.timeout(12000)})
  if(!ready.ok)throw Error('standby-status')
  const state=await ready.json()
  if(state.service!==worker||!['4.1','4.1.1','4.1.2'].includes(state.version))throw Error('standby-status')
  if(state.configured){
    const check=await inspectRelay(creds,access,request)
    if(!check.revoked&&check.memory&&check.callback)return
    if(!check.revoked&&check.memory&&state.devicePairing&&/^[0-9a-f]{32}$/.test(check.pairedRoute))
      return standbyURL+'/qq/'+check.pairedRoute
    if(!check.revoked)throw Error('handoff-exists')
  }
  if(state.devicePairing===true){
    if(!sign)throw Error('pair-key')
    const body=JSON.stringify({QQ_APP_SECRET:creds.appSecret,YAZI_ROOMS:JSON.stringify(policy)})
    const res=await request(standbyURL+'/pair-mac',{method:'POST',redirect:'error',body,
      signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json',...sign(body)}})
    if(res.status===401)throw Error('pair-key')
    if(res.status===409)throw Error('handoff-exists')
    if(res.status!==204)throw Error('pair-setup')
    const check=await inspectRelay(creds,access,request)
    if(check.pairedRoute!==policy.route||check.revoked||!check.memory)throw Error('pair-setup')
    return standbyURL+'/qq/'+policy.route
  }
  const account=ask('输入 Cloudflare 账户 ID（32 位），只在本机输入。')
  if(!/^[a-f0-9]{32}$/.test(account))throw Error('cf-setup')
  const token=ask('输入该账户的临时 Workers Scripts 编辑令牌。只用于本次设置，不会保存。')
  if(!/^[A-Za-z0-9_.-]{20,512}$/.test(token))throw Error('cf-setup')
  const call=async(path:string,body?:unknown)=>{
    const r=await request('https://api.cloudflare.com/client/v4/accounts/'+account+'/workers/'+path,{
      redirect:'error',method:body?'PATCH':'GET',signal:AbortSignal.timeout(25000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined})
    if(!r.ok)throw Error('cf-setup')
    const data=await r.json()
    if(!data.success)throw Error('cf-setup')
    return data.result
  }
  const sub=await call('subdomain')
  if('https://'+worker+'.'+sub.subdomain+'.workers.dev'!==standbyURL)throw Error('cf-setup')
  if(policyDigest(access.standbyPolicy(creds.appId))!==policyDigest(policy))throw Error('handoff-identity')
  const secret=(name:string,text:string)=>({name,type:'secret_text',text})
  await call('scripts/'+worker+'/secrets-bulk',{secrets:{
    QQ_APP_SECRET:secret('QQ_APP_SECRET',creds.appSecret),
    YAZI_ROOMS:secret('YAZI_ROOMS',JSON.stringify(policy))
  }})
  return standbyURL+'/qq/'+policy.route
}
