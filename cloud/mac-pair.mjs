import { createCipheriv,createDecipheriv,createHash,createPublicKey,randomBytes,verify } from 'node:crypto'
import { Buffer } from 'node:buffer'

// The operator pins the one approved device's public key and an independent
// wrapping key in a Worker secret. No access to the backup Worker or its D1.
const domain='yazi-qq-standby/device-enrollment/v1'
function keys(env){
  const {pub,key}=JSON.parse(env.YAZI_MAC_PAIR)
  const wrap=Buffer.from(key,'base64')
  if(!/^[a-zA-Z0-9_-]{43}$/.test(pub)||wrap.length!==32)throw Error('pairing configuration')
  const device=createPublicKey({type:'spki',format:'der',key:Buffer.concat([
    Buffer.from('302a300506032b6570032100','hex'),Buffer.from(pub,'base64url')])})
  return {device,wrap,aad:Buffer.from(domain+'/'+pub)}
}
export const managed=env=>!!env.YAZI_MAC_PAIR&&!env.QQ_APP_SECRET&&!env.YAZI_ROOMS
const response=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}})
export async function enroll(req,env,validate){
  if(!managed(env)||req.method!=='POST'||new URL(req.url).search)return response(404)
  const ts=req.headers.get('x-yazi-time')??'',sig=req.headers.get('x-yazi-signature')??''
  if(!/^\d{13}$/.test(ts)||Math.abs(Date.now()-Number(ts))>90000||!/^[\w-]{86}$/.test(sig))return response(401)
  const size=Number(req.headers.get('content-length'))
  if(!Number.isInteger(size)||size<1||size>8192)return response(413)
  const data=Buffer.from(await req.arrayBuffer())
  if(data.length!==size)return response(400)
  const {device,wrap,aad}=keys(env)
  const message=Buffer.from([domain,ts,createHash('sha256').update(data).digest('hex')].join('\n'))
  if(!verify(null,message,device,Buffer.from(sig,'base64url')))return response(401)
  let record
  try{record=JSON.parse(data.toString())}catch{return response(400)}
  const p=validate(record)
  if(!p?.auto||!p.memory||!p.role||!p.group?.members?.some(m=>m.role===p.role)||
    Object.keys(record).sort().join(',')!=='QQ_APP_SECRET,YAZI_ROOMS')return response(400)
  const iv=randomBytes(12),box=createCipheriv('aes-256-gcm',wrap,iv)
  box.setAAD(aad)
  const packet=Buffer.concat([iv,box.update(data),box.final(),box.getAuthTag()]).toString('base64')
  // Never overwrite an active pairing, even with a valid new signature.
  const applied=await env.RECEIPTS.prepare(`INSERT INTO mac_qq_enrollment(id,stamp,packet) VALUES(1,?,?)
    ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp,packet=excluded.packet
    WHERE mac_qq_enrollment.packet IS NULL AND excluded.stamp>mac_qq_enrollment.stamp`)
    .bind(Number(ts),packet).run()
  return response(applied.meta.changes===1?204:409)
}
export async function resolved(env){
  if(!managed(env))return env
  const row=await env.RECEIPTS.prepare('SELECT stamp,packet FROM mac_qq_enrollment WHERE id=1').first()
  if(!row?.packet)return env
  const {wrap,aad}=keys(env),buf=Buffer.from(row.packet,'base64')
  const open=createDecipheriv('aes-256-gcm',wrap,buf.subarray(0,12))
  open.setAAD(aad)
  open.setAuthTag(buf.subarray(-16))
  const {QQ_APP_SECRET,YAZI_ROOMS}=JSON.parse(Buffer.concat([open.update(buf.subarray(12,-16)),open.final()]).toString())
  // Never mutate the per-isolate env. Instances from a retired route must not
  // acquire the credentials or conversation state of its replacement.
  return {...env,QQ_APP_SECRET,YAZI_ROOMS,pairStamp:row.stamp}
}
export async function forgetPair(env){
  if(!env.pairStamp)return
  await env.RECEIPTS.prepare('UPDATE mac_qq_enrollment SET packet=NULL,stamp=max(stamp,?) WHERE id=1 AND stamp=?')
    .bind(Date.now(),env.pairStamp).run()
}
