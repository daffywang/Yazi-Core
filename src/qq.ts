import { attachment } from './qq-image.ts'
import type { Event, DirectEvent } from './core.ts'

// Only feed authenticated platform events here. This function does not verify a webhook.
export function qqEvent(bot:string,frame:unknown,includeOrdinary=false):Event|null{
  const {t,d}=frame as {t?:string,d?:any} ?? {}
  if((t!=='GROUP_AT_MESSAGE_CREATE'&&(!includeOrdinary||t!=='GROUP_MESSAGE_CREATE'))||d?.author?.bot||d?.author?.is_bot) return null
  const sender=d?.author?.member_openid
  if(![bot,d?.id,d?.group_openid,sender].every(x=>typeof x==='string'&&x.trim())) return null
  let text:string=typeof d.content==='string'?d.content:''
  const mentions:any[]=Array.isArray(d.mentions)?d.mentions:[]
  const ours=mentions.filter(m=>m?.is_you===true)
  const ids=new Set([bot,...ours.flatMap(m=>[m.id,m.user_openid,m.member_openid]).filter(id=>typeof id==='string'&&id)])
  // QQ may render a bot OpenID instead of the application ID. Strip only
  // authenticated self-mentions. Never guess between multiple recipients.
  const markup=/<@!?([a-zA-Z0-9_-]{1,256})>/g
  const tags=[...text.matchAll(markup)]
  const known=tags.some(m=>ids.has(m[1]))
  const mentioned=t==='GROUP_AT_MESSAGE_CREATE'||ours.length>0||known
  if(mentioned){
    const alone=tags.length===1&&mentions.length===ours.length&&!known&&!/@鸭仔/.test(text)
    text=text.replace(markup,(whole,id)=>ids.has(id)||alone?'':whole).trim()
    if(!tags.length&&mentions.length===ours.length)
      text=text.replace(/(^|[\s，,。！？!]|(?<=\p{Script=Han}))@鸭仔(?=$|[\s，,。！？!])/gu,'$1').trim()
  }
  return {bot,group:d.group_openid,sender,id:d.id,mentioned,text,...attachment(d.attachments)}
}

import type { Core } from './core.ts'
type Destination = Readonly<{group:string,message:string,bot:string}>
type Send = (to:Destination,text:string)=>Promise<void>

// The trusted plugin owns authentication and transport. Do not expose as an HTTP handler.
export async function dispatch(core:Core,bot:string,frame:unknown,send:Send){
  const event=qqEvent(bot,frame)
  if(!event) return 'ignored'
  const to=Object.freeze({group:event.group,message:event.id,bot:event.bot})
  return core.handle(event,text=>send(to,text))
}

// Accept a QQ friend message only. Channel direct messages use a different identity.
export function directEvent(bot:string,t:string,d:any):DirectEvent|null{
  if(t!=='C2C_MESSAGE_CREATE'||d?.author?.bot||d?.author?.is_bot||d?.group_openid||d?.author?.member_openid) return null
  const sender=d?.author?.user_openid
  if(![bot,d?.id,sender].every(x=>typeof x==='string'&&x.trim()&&x.length<=256)) return null
  return {bot,id:d.id,sender,text:typeof d.content==='string'?d.content:'',...attachment(d.attachments)}
}
