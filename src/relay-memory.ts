import type { Delta } from './continuity.ts'
import type { Directory } from './qq-access.ts'
import { proof,continuity,policyDigest } from './relay-auth.ts'
import { inspectRelay,standbyURL } from './qq-relay.ts'
type Credentials={appId:string,appSecret:string}

// Prime the already enrolled, authenticated Worker before stopping the
// direct transport. Never acknowledge queued changes during this preflight.
export async function prime(creds:Credentials,access:Directory,request=fetch){
  const digest=policyDigest(access.standbyPolicy(creds.appId))
  const status=await inspectRelay(creds,access,request)
  if(status.revoked||!status.memory||status.connected||status.memory.waiting!==0||
    access.relayed()||digest!==policyDigest(access.standbyPolicy(creds.appId)))throw Error('standby-status')
  const body=JSON.stringify({snapshot:access.workingCopy(),ack:0})
  if(Buffer.byteLength(body)>8*1024*1024)throw Error('standby-data')
  const response=await request(standbyURL+'/continuity',{method:'POST',body,redirect:'error',
    signal:AbortSignal.timeout(12000),headers:{'Content-Type':'application/json',
      Authorization:'Bearer '+proof(creds.appSecret,continuity(digest,body))}})
  if(!response.ok||!(await response.json()).ready)throw Error('standby-status')
}

// Commit incoming events before acknowledging. A dropped HTTP response can
// replay the same batch without adding another local note.
export async function exchange(creds:Credentials,access:Directory,request=fetch,force=false){
  const digest=policyDigest(access.standbyPolicy(creds.appId))
  const check=()=>{
    if(access.relayDigest()!==digest||policyDigest(access.standbyPolicy(creds.appId))!==digest)
      throw Error('handoff-identity')
  }
  let refreshes=0,ack=0,changes:Delta[]=[],generation=access.relayGeneration()
  for(;;){
    check()
    const snapshot=ack||force?access.workingCopy(changes):undefined
    if(snapshot)generation=access.relayGeneration()
    const body=JSON.stringify({snapshot,ack})
    if(Buffer.byteLength(body)>8*1024*1024)throw Error('standby-data')
    const result=await request(standbyURL+'/continuity',{method:'POST',body,redirect:'error',
      signal:AbortSignal.timeout(12000),headers:{'Content-Type':'application/json',
        Authorization:'Bearer '+proof(creds.appSecret,continuity(digest,body))}})
    if(!result.ok)throw Error('standby-status')
    const data=await result.json()
    check()
    if(!Array.isArray(data.changes)||data.changes.length>50)throw Error('standby-data')
    if(!data.changes.length){
      if(!data.ready&&!snapshot){force=true;continue}
      if(!data.ready)throw Error('standby-data')
      // A local correction may have landed while the request was in flight.
      // Push the corrected projection before claiming the Mac is caught up.
      if(access.relayGeneration()!==generation){
        ack=0
        changes=[]
        force=true
        if(++refreshes>3)throw Error('standby-data')
        continue
      }
      access.markRelay()
      return generation
    }
    changes=data.changes
    for(const c of changes){
      if(!Number.isSafeInteger(c.seq)||c.seq<=ack)throw Error('standby-data')
      ack=c.seq
    }
  }
}
export function mirror(creds:Credentials,access:Directory){
  let version:unknown,last=0,retry=0,active:Promise<void>|undefined,ended=false
  const tick=()=>{
    if(ended||active||Date.now()<retry||!access.relayState())return active
    const changed=version!==access.relayGeneration()
    if(!changed&&Date.now()-last<60000)return
    active=exchange(creds,access,fetch,changed)
      .then(v=>{version=v;last=Date.now()})
      .catch(()=>{retry=Date.now()+30000;access.markRelay(true)})
      .finally(()=>{active=undefined})
    return active
  }
  const timer=setInterval(tick,5000)
  return {
    async connect(){version=undefined;await tick()},
    async close(){ended=true;clearInterval(timer);await active}
  }
}
