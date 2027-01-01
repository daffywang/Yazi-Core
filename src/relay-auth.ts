// Short-lived proof for the outbound Mac connection. No bot secret in the URL.
import {createHmac,createHash,randomBytes,timingSafeEqual} from 'node:crypto'
import {Buffer} from 'node:buffer'

type Policy={appId:string,dm:string,role?:unknown,group?:{peer?:unknown,origin?:unknown,byName:boolean,members:{role:string,member:unknown}[]}}
export function policyDigest(p:Policy){
  const g=p.group
  return createHash('sha256').update(JSON.stringify([p.appId,p.dm,p.role??null,
    g?[g.peer,g.origin,g.byName,g.members.map(m=>[m.role,m.member]).sort()]:null])).digest('hex')
}
function mac(secret:string,message:string){
  return createHmac('sha256',secret).update('yazi-qq-v22\n'+message).digest('hex')
}
export function proof(secret:string,p:Policy,now=Date.now()){
  const payload=now+'.'+randomBytes(16).toString('hex')+'.'+policyDigest(p)
  return payload+'.'+mac(secret,payload)
}
export function authenticate(secret:string,p:Policy,token:string,now=Date.now()){
  if(!/^\d{13}\.[a-f0-9]{32}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(token)) return false
  const [time,,policy,signature]=token.split('.')
  if(Math.abs(now-Number(time))>60000||policy!==policyDigest(p)) return false
  return timingSafeEqual(Buffer.from(mac(secret,token.slice(0,-65))),Buffer.from(signature))
}

// A revocation proof cannot open a relay. It remains usable after a local
// pairing is removed and contains neither the former peer nor its nickname.
export const retirement=(digest:string)=>({appId:'revoke-v22',dm:digest})

// Signed exchange covers the exact bytes and is not a relay or inspection ticket.
export const continuity=(digest:string,body:string)=>({appId:'memory-v41',dm:digest+'/'+createHash('sha256').update(body).digest('hex')})

// Domain-separated, read-only proof. It cannot claim or retire a connection.
export const inspection=(digest:string)=>({appId:'inspect-v23',dm:digest})
