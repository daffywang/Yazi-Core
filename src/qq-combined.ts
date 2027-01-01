import { timings, measure, elapsed } from './reply-timing.ts'
import { archiveCommand } from './memory-archive.ts'
import { linkToken, linkMessage } from './linked-memory.ts'
import { clean } from './friend-signals.ts'
import type { Sheets } from './character-sheets.ts'
import { drawingRequest, type DrawImage } from './draw.ts'
import { DrawReplies, canDraw, type SendPicture } from './qq-draw.ts'
import { GroupSocial } from './group-social.ts'
import { GroupAttention } from './group-attention.ts'
import { evaluate, type forecast } from './watch.ts'
import { downloadQQImage, PhotoError, type ImageBytes } from './qq-image.ts'
import { Core, type Model } from './core.ts'
import { directEvent, qqEvent } from './qq.ts'
import type { Lookup } from './online-search.ts'
import type { Cloud } from './gpt-route.ts'
import type { AskGPT } from './openclaw-gpt.ts'
import type { Session } from './qq-session.ts'
import { Directory, deliveryLabels, type Delivery, type Kind } from './qq-access.ts'

type Options=Pick<Session,'app'|'model'|'path'|'send'|'clock'> & {sheets?:Sheets,generate?:DrawImage,deliver?:SendPicture,access?:Directory,pause?:()=>Promise<void>,weather?:typeof forecast,gpt?:AskGPT,lookup?:Lookup,fetchImage?:(url:string)=>Promise<ImageBytes>}

// A single small Mac runs one generation at a time. Each chat keeps its own
// message ordering, identity checks, context, rate limits and reply handles.
function sharedModel(model:Model,clock:()=>number):Model{
  let tail=Promise.resolve()
  let pending=0
  return async input=>{
    if(input.social&&pending) throw Error('skip optional turn')
    if(pending>=10) throw Error('model busy')
    const queued=clock(),start=performance.now()
    pending++
    const job=tail.then(()=>{
      elapsed('queue',start)
      if(clock()-queued>25000) throw Error('queue timeout')
      return measure('local',()=>model(input))
    })
    tail=job.then(()=>{},()=>{})
    try{return await job}finally{pending--}
  }
}

export function combined({app,model,path,send,clock=Date.now,access,pause,gpt,lookup,weather,sheets,generate,deliver,fetchImage=downloadQQImage}:Options){
  const directory=access??new Directory(':memory:',app)
  const art=new DrawReplies({sheets,generate,deliver,clock,send,fetchImage})
  const run=sharedModel(model,clock)
  type Peer={core:Core,attention:GroupAttention,active:number,removed:boolean}
  const peers=new Map<number,Peer>()
  let closed=false
  // Directory permits one paired room. A new grant always gets a new revision.
  let social:GroupSocial|undefined
  // Two independent, stateless cloud calls may overlap. Hand a released
  // slot directly to its next waiter. Local Ollama remains single-file.
  const waiters:Array<()=>void>=[]
  let slots=2
  async function withGPT<T>(run:()=>Promise<T>){
    const start=performance.now()
    if(slots) slots--
    else await new Promise<void>(resolve=>waiters.push(resolve))
    elapsed('queue',start)
    try{return await run()}
    finally{
      const next=waiters.shift()
      if(next) next()
      else slots++
    }
  }

  // Background checks have no reply target. Results are only read on request.
  let checking=false
  async function check(){
    if(!access||!lookup||closed||checking) return
    checking=true
    try{
      const policy=access.policy(clock())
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
        access.personal.finish(owner,row.id,revision,clock(),result)
      }
    }finally{checking=false}
  }

  function drop(id:number,peer:Peer){
    peers.delete(id)
    peer.removed=true
    if(!peer.active) peer.core.close()
  }
  function prune(){
    const grants=directory.list()
    if(!grants.some(g=>g.kind==='group')) social=undefined
    const valid=new Set(grants.map(g=>g.id))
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
      art.close()
      social=undefined
      for(const [id,peer] of peers) drop(id,peer)
      if(!access) directory.close()
    },
    async receive(eventType:string,data:any){
      if(closed) return 'ignored'
      const dm=directEvent(app,eventType,data)
      const group=qqEvent(app,{t:eventType,d:data},!!access)
      const event=dm??group
      const id=dm?.sender??group?.group
      if(!id||!event||event.sender===app||event.sender.length>256||id.length>256||event.id.length>256) return 'ignored'
      const kind=dm?'dm':'group'
      const text=event.text.trim()
      // Recovery keys never enter routing, context, models, drawings or archives.
      if(/YZ2-[a-zA-Z0-9_-]{40,}/i.test(text)) return 'ignored'
      const stamp=Date.parse(data.timestamp)
      const now=clock()
      if(!Number.isFinite(stamp)||stamp>now+30000||now-stamp>90000) return 'ignored'
      if(access) prune()
      const grant=directory.lookup(kind,id)
      if(!grant){
        if(group&&eventType!=='GROUP_AT_MESSAGE_CREATE'&&
          !(Array.isArray(data.mentions)&&data.mentions.some((m:any)=>m?.is_you===true))) return 'ignored'
        const code=/^绑定\s+([DG]-[0-9a-f]{12})$/.exec(text)?.[1]
        return code && directory.redeem(kind,id,code,now)?'paired':'ignored'
      }
      if(stamp<Math.floor(grant.created/1000)*1000||/^绑定(?:\s|$)/.test(text)||/[DG]-[0-9a-f]{12}/i.test(text)) return 'ignored'
      const rule=group&&access?access.groupRule(grant.id):undefined
      if(group&&!group.mentioned){
        if(!rule?.enabled||stamp<Math.floor(rule.since/1000)*1000) return 'ignored'
        if(!rule.observed||now-rule.observed>10000) access?.observedGroup(grant.id,now)
      }
      let peer=peers.get(grant.id)
      const attention=peer?.attention??new GroupAttention()
      const reason=group&&!group.mentioned&&rule?attention.select(group,data,now,stamp,rule.id):undefined
      if(group){
        if(rule?.enabled!==2) social=undefined
        else if(social?.revision!==rule.id) social=new GroupSocial(rule.id,pause)
      }
      const direct=group?.mentioned||reason==='name'
      const archive=archiveCommand.test(clean(event.text))
      const drawing=access&&!archive?drawingRequest(event.text,!!event.photo):undefined
      const artFollow=group&&!direct&&drawing&&'repeat' in drawing&&drawing.repeat&&
        art.hasContext(grant.id,event.sender,access!.policy(now)?.version??-1,rule?.id)
      if(group&&drawing&&!direct&&!artFollow) return 'ignored'
      if(!event.photo&&/^(?:清空上下文|确认清空自动记忆|暂停自动记忆|忘记自动记忆|忘掉刚才那件事|先别接我的话)/.test(event.text.trim())&&(dm||direct))
        art.forget(grant.id,event.sender)
      const friend=access?.friend(grant.id,event.sender,!!group)
      const plain=!!friend&&!event.photo&&!data.message_reference&&!data.msg_elements?.length&&!data.attachments?.length&&
        (!data.mentions?.length||Array.isArray(data.mentions)&&data.mentions.every((m:any)=>m?.is_you===true))
      // Link codes and commands never enter a model, search, image or social prompt.
      if(linkToken.test(text)&&!(plain&&group&&direct&&/^确认关联\s+L-[a-f0-9]{16}$/i.test(clean(event.text)))) return 'ignored'
      if((archive||linkMessage.test(clean(event.text)))&&(!plain||group&&!direct||text.length>120||/[\r\n]/.test(text))) return 'ignored'
      let revision=friend?.revision()
      let verified=friend?.verifiedRole()
      let plan=plain&&group?friend!.plan(event.text,event.id,now):undefined
      const localTurn=drawing?undefined:group&&social&&rule?social.offer(group,data,now,stamp,
        !!direct,reason==='followup',friend?.name(),plan):
        group&&plan&&(direct||reason==='followup'&&plan.kind!=='manage')?
          {control:true,answer:async()=>plan!.run(),sent:undefined}:undefined
      if(localTurn==='quiet'||(group&&!group.mentioned&&!reason&&!localTurn&&!artFollow)) return 'ignored'
      const selected=()=>!(reason||localTurn||artFollow)||(!closed&&directory.groupRule(grant.id)?.id===rule?.id&&
        (!localTurn||clock()-stamp<=30000))
      if(!peer){
        const core=new Core({bot:app,path,role:'yazi',peer:dm?.sender,grantId:dm?grant.id:undefined,groups:group?[id]:[],rememberTurns:!!dm,model:run,
          localContext:access?(sender,q)=>access.friend(grant.id,sender,kind==='group').hints(q):undefined})
        peer={core,attention,active:0,removed:false}
        peers.set(grant.id,peer)
      }
      // Snapshot permission at receipt. A queued message cannot inherit a later grant.
      const policy=!localTurn&&access&&(gpt||drawing)?access.policy(now):undefined
      const media=drawing&&access?()=>{
        attention.forget(event.sender)
        peer!.core.clearContext(event.sender,id)
        return art.reply({access,grant:grant.id,event,stamp,request:drawing,revision:rule?.id,policy,
          target:Object.freeze({scope:dm?'c2c':'group',targetId:id,msgId:event.id}),
          quoted:!!(data.message_reference||data.msg_elements?.length||data.mentions?.length&&
            (!Array.isArray(data.mentions)||data.mentions.some((m:any)=>m?.is_you!==true))),
          allowed:()=>!closed&&selected()&&verified===friend?.verifiedRole()&&directory.lookup(kind,id)?.id===grant.id&&
            (!group||directory.groupRule(grant.id)?.id===rule?.id)})
      }:undefined
      let forwarded=false
      const reserve=(service:'gpt'|'search',step?:'summary')=>{
        if(!policy||closed||!selected()||verified!==friend?.verifiedRole()||clock()-stamp>90000||directory.policy(clock())?.version!==policy.version)
          return '消息已过期或授权已变更，未调用 GPT。'
        const message=step?'summary:'+grant.id+':'+event.id:dm?event.id:'group:'+grant.id+':'+event.id
        if(!directory.reserveGPT(grant.id,policy.version,message,clock(),service))
          return '已达到使用上限或消息重复，未再次调用'+(service==='gpt'?' GPT。':'搜索。')
        forwarded=true
      }
      const cloud:Cloud|undefined=policy&&gpt&&(dm?policy.id:policy.groupId)===grant.id&&
        stamp>=Math.floor(policy.since/1000)*1000?{
          drawing:!!generate&&!!deliver&&canDraw(policy,!!group,grant.id),
          version:policy.version,mode:policy.mode,unlimited:!!policy.unlimited,vision:!!policy.vision,
          lookup:policy.search&&lookup?async input=>{
            const notice=reserve('search')
            return notice?{text:notice}:lookup(input,()=>!closed&&selected()&&clock()-stamp<=90000&&
              directory.policy(clock())?.version===policy.version&&directory.lookup(kind,id)?.id===grant.id)
          }:undefined,
          ask:async(question,photo,step)=>{
            let image:ImageBytes|undefined
            if(photo!==undefined){
              if(!policy.vision||closed||!selected()||clock()-stamp>90000||directory.policy(clock())?.version!==policy.version||
                directory.lookup(kind,id)?.id!==grant.id) return {notice:'消息已过期或授权已变更，未读取图片。'}
              try{image=await fetchImage(photo)}catch(error){
                return {notice:error instanceof PhotoError?error.message:'QQ 图片下载失败，请重新发送图片。'}
              }
            }
            return withGPT(async()=>{
              const notice=reserve('gpt',step)
              if(notice) return {notice}
              const prompt=verified?'当前发言者的已核对角色是'+verified+'。不要虚构以前的对话或引语。\n'+question:question
              return {answer:await measure('gpt',()=>gpt(prompt,image))}
            })
          }
        }:undefined
      let ack:number|undefined
      const command=dm&&access?(line:string)=>{
        if(closed||directory.lookup(kind,id)?.id!==grant.id) return '配对已变更。'
        // Read after any earlier DM interaction queued on this peer.
        if(plain){
          revision=friend!.revision()
          verified=friend!.verifiedRole()
          plan=friend!.plan(line,event.id,now)
        }
        if(plan&&plan.kind!=='unresolved'){
          if(plan.kind==='manage'||plan.kind==='intro') peer!.core.clearContext(event.sender,id)
          return plan.run()
        }
        const canStart=!!cloud?.lookup&&access.policy(clock())?.version===policy?.version
        const action=access.personal.command(grant.id,line,event.id,clock(),canStart)
        ack=action?.ack
        return action?.answer??plan?.run()
      }:undefined
      const reply=async (answer:string)=>{
        if(closed||!selected()||clock()-stamp>150000||directory.lookup(kind,id)?.id!==grant.id)
          throw Error('expired reply')
        if(forwarded&&(directory.policy(clock())?.version!==policy?.version||verified!==friend?.verifiedRole()))
          throw Error('GPT permission changed')
        if(localTurn) seq=access?.receiving(grant.id,clock())??0
        if(localTurn?.control&&plan&&(plan.kind==='manage'||plan.kind==='intro')) peer!.core.clearContext(event.sender,id)
        const observe=plain&&(!plan&&!localTurn?.control||plan?.kind==='persona')&&!/超时|不可用|稍后|已过期|授权已|未发往|没能生成|请求较多|未获准|使用上限/.test(answer)
        if(observe&&group&&friend?.revision()!==revision) throw Error('friend context changed')
        if(plan?.valid&&!plan.valid()) throw Error('memory changed')
        await send({scope:dm?'c2c':'group',targetId:id,msgId:event.id},answer)
        if(!closed) try{
          if(plan?.sent) plan.sent()
          else friend?.endStory()
        }catch{}
        if(observe&&!closed&&selected()&&directory.lookup(kind,id)?.id===grant.id){
          // A note write failure cannot turn a successful QQ delivery into a retry.
          try{friend!.observe(event.text,event.id,now,revision!)}catch{console.warn('本机自动记忆未能保存。')}
        }
        if(group&&rule?.enabled&&!closed&&selected()){
          if(localTurn){
            attention.forget(group.sender)
            localTurn.sent?.(answer,clock())
          }else{
            attention.answered(group.sender,clock(),rule.id,group.text,answer)
            if(social?.revision===rule.id) social.answered(group,answer,clock())
          }
        }
        if(ack&&!closed&&dm&&access) access.personal.markRead(grant.id,ack)
      }
      let seq=0
      if(!localTurn) try{seq=access?.receiving(grant.id,now)??0}catch{}
      let state:Delivery='failed'
      const started=performance.now()
      const timing={total:0,queue:0,local:0,gpt:0}
      peer.active++
      try{
        const result=await timings.run(timing,async()=>dm?peer!.core.direct(dm,reply,cloud,command,media):
          peer!.core.handle(group!,reply,cloud,reason||localTurn||artFollow?selected:undefined,localTurn,media))
        if(Object.hasOwn(deliveryLabels,result)) state=result as Delivery
        return result
      }finally{
        timing.total=Math.round(performance.now()-started)
        if(seq&&!closed) try{access?.delivered(grant.id,seq,state,timing,clock())}catch{}
        peer.active--
        if(peer.removed&&!peer.active) peer.core.close()
      }
    }
  }
}
