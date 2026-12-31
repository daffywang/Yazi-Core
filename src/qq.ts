import type { Event } from './core.ts'

// Only feed authenticated platform events here. This function does not verify a webhook.
export function qqEvent(bot:string,frame:unknown):Event|null{
  const {t,d}=frame as {t?:string,d?:any} ?? {}
  if(t!=='GROUP_AT_MESSAGE_CREATE'||d?.author?.bot) return null
  const sender=d?.author?.member_openid
  if(![bot,d?.id,d?.group_openid,sender].every(x=>typeof x==='string'&&x.trim())) return null
  return {bot,group:d.group_openid,sender,id:d.id,mentioned:true,
    text:typeof d.content==='string'?d.content:''}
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
