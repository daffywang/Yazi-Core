import { randomBytes } from 'node:crypto'
import type { Model } from './core.ts'
import { directEvent, qqEvent } from './qq.ts'
import { session, type Session } from './qq-session.ts'

type Kind='dm'|'group'
type Binding=ReturnType<typeof session>
type Options=Pick<Session,'app'|'model'|'path'|'send'|'clock'>

// A single small Mac runs one generation at a time. Each chat keeps its own
// message ordering, identity checks, context, rate limits and reply handles.
function sharedModel(model:Model,clock:()=>number):Model{
  let tail=Promise.resolve()
  let pending=0
  return async input=>{
    if(pending>=10) throw Error('model busy')
    const queued=clock()
    pending++
    const job=tail.then(()=>{
      if(clock()-queued>25000) throw Error('queue timeout')
      return model(input)
    })
    tail=job.then(()=>{},()=>{})
    try{return await job}finally{pending--}
  }
}

export function combined({app,model,path,send,clock=Date.now}:Options){
  const run=sharedModel(model,clock)
  const peers=new Map<string,Binding>()
  const invitations=new Map<string,{kind:Kind,until:number}>()
  let room:string|undefined
  let closed=false

  function expire(){
    const now=clock()
    for(const [code,ticket] of invitations) if(now>=ticket.until) invitations.delete(code)
  }

  return {
    issue(kind:Kind){
      if(closed) throw Error('closed')
      expire()
      if(kind==='group'){
        if(room) throw Error('group already paired')
        for(const [code,ticket] of invitations) if(ticket.kind==='group') invitations.delete(code)
      }
      const code=(kind==='dm'?'D-':'G-')+randomBytes(6).toString('hex')
      invitations.set(code,{kind,until:clock()+600000})
      return code
    },
    close(){
      closed=true
      invitations.clear()
      for(const peer of peers.values()) peer.close()
      peers.clear()
    },
    async receive(eventType:string,data:any){
      if(closed) return 'ignored'
      const dm=directEvent(app,eventType,data)
      const group=qqEvent(app,{t:eventType,d:data})
      const event=dm??group
      const id=dm?.sender??group?.group
      if(!id||!event||event.sender===app) return 'ignored'
      const kind=dm?'dm':'group'
      const key=kind+':'+id
      const current=peers.get(key)
      const text=event.text.trim()
      if(current){
        if(/^绑定(?:\s|$)/.test(text)||/[DG]-[0-9a-f]{12}/i.test(text)) return 'ignored'
        return current.receive(eventType,data)
      }
      if(group&&room) return 'ignored'
      const code=/^绑定\s+([DG]-[0-9a-f]{12})$/.exec(text)?.[1]
      if(!code) return 'ignored'
      expire()
      const ticket=invitations.get(code)
      const stamp=Date.parse(data.timestamp)
      if(ticket?.kind!==kind||!Number.isFinite(stamp)||stamp>clock()+30000||clock()-stamp>90000) return 'ignored'

      // Reserve before the first await so two senders cannot redeem one invite.
      invitations.delete(code)
      const peer=session({mode:kind,rememberTurns:kind==='dm',app,model:run,path,send,clock,code})
      peers.set(key,peer)
      if(group) room=key
      let paired=false
      try{
        const result=await peer.receive(eventType,{...data,content:'绑定 '+code})
        paired=result==='paired'
        return result
      }finally{
        if(!paired){
          peers.delete(key)
          if(room===key) room=undefined
          peer.close()
        }
      }
    }
  }
}
