import { evaluate, type forecast } from './watch.ts'
import { downloadQQImage, PhotoError, type ImageBytes } from './qq-image.ts'
import { Core, type Model } from './core.ts'
import { directEvent, qqEvent } from './qq.ts'
import type { Lookup } from './online-search.ts'
import type { Cloud } from './gpt-route.ts'
import type { AskGPT } from './openclaw-gpt.ts'
import type { Session } from './qq-session.ts'
import { Directory, deliveryLabels, type Delivery, type Kind } from './qq-access.ts'

type Options=Pick<Session,'app'|'model'|'path'|'send'|'clock'> & {access?:Directory,notify?:()=>void,weather?:typeof forecast,gpt?:AskGPT,lookup?:Lookup,fetchImage?:(url:string)=>Promise<ImageBytes>}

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

export function combined({app,model,path,send,clock=Date.now,access,gpt,lookup,weather,notify,fetchImage=downloadQQImage}:Options){
  const directory=access??new Directory(':memory:',app)
  const run=sharedModel(model,clock)
  type Peer={core:Core,active:number,removed:boolean}
  const peers=new Map<number,Peer>()
  let closed=false
  // OpenClaw model run --local needs exclusive use of the shared profile.
  let gptTail=Promise.resolve()

  // One delayed response to the user's explicit subscription/check instruction.
  // Keep the reply handle only in memory, never synthesize an outbound target.
  type Ticket={grant:number,version:number,until:number,reply:(text:string)=>Promise<void>}
  const tickets=new Map<number,Ticket>()
  let checking=false
  async function check(){
    if(!access||!lookup||closed||checking) return
    checking=true
    try{
      const policy=access.policy(clock())
      for(const [id,t] of tickets) if(clock()>=t.until||t.version!==policy?.version) tickets.delete(id)
      if(!policy?.search) return
      const owner=policy.id
      for(const row of access.personal.due(owner,clock())){
        if(closed||access.policy(clock())?.version!==policy.version) break
        const run=access.personal.claim(owner,row,clock())
        if(!run) continue
        const {watch,progress,revision}=run
        const allowed=()=>!closed&&access.policy(clock())?.version===policy.version&&access.personal.current(owner,row.id,revision)
        const reserved=access.reserveGPT(owner,policy.version,'watch:'+row.id+':'+revision,clock(),'search')
        const result=reserved?
          await evaluate(watch,progress,clock(),lookup,allowed,weather).catch(()=>({status:'数据源暂不可用',progress,notice:undefined})):
          {status:'搜索未获准或额度已用完',progress,notice:undefined}
        if(!allowed()){
          if(!closed) access.personal.interrupt(owner,row.id,revision,clock())
          continue
        }
        const alert=access.personal.finish(owner,row.id,revision,clock(),result)
        if(!alert||!result.notice||!allowed()) continue
        const ticket=tickets.get(row.id)
        tickets.delete(row.id)
        if(ticket&&ticket.grant===owner&&ticket.version===policy.version&&clock()<ticket.until){
          try{
            await ticket.reply('Nie～订阅 #'+row.id+' 有更新\n'+result.notice)
            if(allowed()) access.personal.markRead(owner,alert,true)
            continue
          }catch{} // Unknown QQ delivery. Keep the alert, never retry the message.
        }
        if(allowed()) try{notify?.()}catch{}
      }
    }finally{checking=false}
  }

  function drop(id:number,peer:Peer){
    peers.delete(id)
    peer.removed=true
    if(!peer.active) peer.core.close()
  }
  function prune(){
    const valid=new Set(directory.list().map(g=>g.id))
    for(const [id,peer] of peers) if(!valid.has(id)) drop(id,peer)
  }

  return {
    check,
    issue(kind:Kind){
      if(closed) throw Error('closed')
      return directory.issue(kind,clock())
    },
    close(){
      closed=true
      tickets.clear()
      for(const [id,peer] of peers) drop(id,peer)
      if(!access) directory.close()
    },
    async receive(eventType:string,data:any){
      if(closed) return 'ignored'
      const dm=directEvent(app,eventType,data)
      const group=qqEvent(app,{t:eventType,d:data})
      const event=dm??group
      const id=dm?.sender??group?.group
      if(!id||!event||event.sender===app||id.length>256||event.id.length>256) return 'ignored'
      const kind=dm?'dm':'group'
      const text=event.text.trim()
      const stamp=Date.parse(data.timestamp)
      const now=clock()
      if(!Number.isFinite(stamp)||stamp>now+30000||now-stamp>90000) return 'ignored'
      if(access) prune()
      const grant=directory.lookup(kind,id)
      if(!grant){
        const code=/^绑定\s+([DG]-[0-9a-f]{12})$/.exec(text)?.[1]
        return code && directory.redeem(kind,id,code,now)?'paired':'ignored'
      }
      if(stamp<Math.floor(grant.created/1000)*1000||/^绑定(?:\s|$)/.test(text)||/[DG]-[0-9a-f]{12}/i.test(text)) return 'ignored'
      let peer=peers.get(grant.id)
      if(!peer){
        const core=new Core({bot:app,path,role:'yazi',peer:dm?.sender,grantId:dm?grant.id:undefined,groups:group?[id]:[],rememberTurns:!!dm,model:run})
        peer={core,active:0,removed:false}
        peers.set(grant.id,peer)
      }
      // Snapshot permission at receipt. A queued message cannot inherit a later grant.
      const policy=access&&gpt?access.policy(now):undefined
      let forwarded=false
      const reserve=(service:'gpt'|'search',step?:'summary')=>{
        if(!policy||closed||clock()-stamp>90000||directory.policy(clock())?.version!==policy.version)
          return '消息已过期或授权已变更，未调用 GPT。'
        const message=step?'summary:'+grant.id+':'+event.id:dm?event.id:'group:'+grant.id+':'+event.id
        if(!directory.reserveGPT(grant.id,policy.version,message,clock(),service))
          return '已达到使用上限或消息重复，未再次调用'+(service==='gpt'?' GPT。':'搜索。')
        forwarded=true
      }
      const cloud:Cloud|undefined=policy&&gpt&&(dm?policy.id:policy.groupId)===grant.id&&
        stamp>=Math.floor(policy.since/1000)*1000?{
          version:policy.version,mode:policy.mode,unlimited:!!policy.unlimited,vision:!!policy.vision,
          lookup:policy.search&&lookup?async input=>{
            const notice=reserve('search')
            return notice?{text:notice}:lookup(input,()=>!closed&&clock()-stamp<=90000&&
              directory.policy(clock())?.version===policy.version&&directory.lookup(kind,id)?.id===grant.id)
          }:undefined,
          ask:async(question,photo,step)=>{
            let image:ImageBytes|undefined
            if(photo!==undefined){
              if(!policy.vision||closed||clock()-stamp>90000||directory.policy(clock())?.version!==policy.version||
                directory.lookup(kind,id)?.id!==grant.id) return {notice:'消息已过期或授权已变更，未读取图片。'}
              try{image=await fetchImage(photo)}catch(error){
                return {notice:error instanceof PhotoError?error.message:'QQ 图片下载失败，请重新发送图片。'}
              }
            }
            const job=gptTail.then(async()=>{
              const notice=reserve('gpt',step)
              if(notice) return {notice}
              return {answer:await gpt(question,image)}
            })
            gptTail=job.then(()=>{},()=>{})
            return job
          }
        }:undefined
      let watch:number|undefined,ack:number|undefined
      const command=dm&&access?(line:string)=>{
        if(closed||directory.lookup(kind,id)?.id!==grant.id) return '配对已变更。'
        const canStart=!!cloud?.lookup&&access.policy(clock())?.version===policy?.version
        const action=access.personal.command(grant.id,line,event.id,clock(),canStart)
        if(action){watch=action.watch;ack=action.ack}
        return action?.answer
      }:undefined
      const reply=async (answer:string)=>{
        if(closed||clock()-stamp>150000||directory.lookup(kind,id)?.id!==grant.id)
          throw Error('expired reply')
        if(forwarded&&directory.policy(clock())?.version!==policy?.version)
          throw Error('GPT permission changed')
        const target={scope:dm?'c2c' as const:'group' as const,targetId:id,msgId:event.id}
        if(dm&&access&&!ack&&answer.length<1740&&access.personal.stats(grant.id).unread)
          answer+='\n有未读订阅提醒，发「我的提醒」查看。'
        await send(target,answer)
        if(closed||!dm||!access) return
        if(ack) access.personal.markRead(grant.id,ack)
        if(watch&&policy) tickets.set(watch,{grant:grant.id,version:policy.version,until:stamp+55*60000,
          reply:async content=>{await send(target,content)}})
      }
      let seq=0
      try{seq=access?.receiving(grant.id,now)??0}catch{}
      let state:Delivery='failed'
      peer.active++
      try{
        const result=await (dm?peer.core.direct(dm,reply,cloud,command):peer.core.handle(group!,reply,cloud))
        if(Object.hasOwn(deliveryLabels,result)) state=result as Delivery
        return result
      }finally{
        if(seq&&!closed) try{access?.delivered(grant.id,seq,state)}catch{}
        peer.active--
        if(peer.removed&&!peer.active) peer.core.close()
      }
    }
  }
}
