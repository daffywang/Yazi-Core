import { reserved, deviceLine, credential } from './access-signals.ts'
import type { MacAction } from './mac-actions.ts'
import { noSave } from './episode-merge.ts'
import {characterFollowUp} from './story-followup.ts'
import { voiceDirection } from './character.ts'
import { listeningIntent, pendingFragment, inlineHandover, type ListeningThread, canContinue, RecentCharacters } from './listening.ts'
import { timings, measure, elapsed } from './reply-timing.ts'
import { archiveCommand } from './memory-archive.ts'
import { linkToken, linkMessage } from './linked-memory.ts'
import { commandText } from './personal.ts'
import { clean, introduction } from './friend-signals.ts'
import type { Sheets } from './character-sheets.ts'
import { drawingRequest, type DrawImage } from './draw.ts'
import { DrawReplies, canDraw, type SendPicture } from './qq-draw.ts'
import { GroupSocial } from './group-social.ts'
import type { Path, Reason } from './reply-reasons.ts'
import { GroupQueue, messageAgeMs } from './group-queue.ts'
import { sensitive } from './sensitive.ts'
import { GroupAttention, queuedQuestion } from './group-attention.ts'
import { evaluate, type forecast } from './watch.ts'
import { downloadQQImage, PhotoError, type ImageBytes } from './qq-image.ts'
import { Core, type Model } from './core.ts'
import { directEvent, qqEvent } from './qq.ts'
import type { Lookup } from './online-search.ts'
import type { Cloud } from './gpt-route.ts'
import type { AskGPT } from './openclaw-gpt.ts'
import type { Session } from './qq-session.ts'
import { Directory, deliveryLabels, type Delivery, type EntryState, type Kind } from './qq-access.ts'

type Options=Pick<Session,'app'|'model'|'path'|'send'|'clock'> & {mac?:MacAction,sheets?:Sheets,generate?:DrawImage,deliver?:SendPicture,access?:Directory,pause?:()=>Promise<void>,weather?:typeof forecast,gpt?:AskGPT,lookup?:Lookup,fetchImage?:(url:string)=>Promise<ImageBytes>}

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

export function combined({app,mac,model,path,send,clock=Date.now,access,pause,gpt,lookup,weather,sheets,generate,deliver,fetchImage=downloadQQImage}:Options){
  const directory=access??new Directory(':memory:',app)
  const art=new DrawReplies({sheets,generate,deliver,clock,send,fetchImage})
  const run=sharedModel(model,clock)
  const characters=new RecentCharacters()
  // Fresh friend requests bypass the regular, authorized conversation queue.
  // Suppress redelivery of the same event, never a second distinct greeting.
  const arrivals=new Map<string,number>()
  type Peer={core:Core,attention:GroupAttention,active:number,removed:boolean}
  const peers=new Map<number,Peer>()
  let closed=false
  // Directory permits one paired room. A new grant always gets a new revision.
  let social:GroupSocial|undefined
  const queue=new GroupQueue(status=>access?.queueChanged(status))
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
      queue.cancel()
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
      const started=performance.now()
      const stamp=Date.parse(data.timestamp)
      const now=clock()
      if(access) prune()
      const grant=directory.lookup(kind,id)
      let pathTaken:Path=dm?'dm':group?.mentioned?'at':'ambient'
      let note:Reason|undefined
      const explain=(why:Reason)=>{note=why}
      const trace=(why:Reason)=>{
        if(grant&&!closed)try{access?.trace(grant.id,now,pathTaken,why,performance.now()-started)}catch{}
      }
      const skip=(why:Reason)=>{trace(why);return 'ignored' as const}
      if(!Number.isFinite(stamp)||stamp>now+30000||now-stamp>messageAgeMs)return skip('stale')
      const newcomer=!!(access&&dm&&!grant)
      const entry=(state:EntryState)=>{
        if(newcomer&&!closed)try{access!.markEntry(now,state)}catch{}
      }
      if(newcomer){
        const key=JSON.stringify([id,event.id])
        for(const [k,until] of arrivals)if(until<now)arrivals.delete(k)
        if(arrivals.has(key))return 'ignored'
        if(arrivals.size>=1024)arrivals.delete(arrivals.keys().next().value!)
        arrivals.set(key,stamp+messageAgeMs)
      }
      if(access&&(!grant||stamp>=Math.floor(grant.created/1000)*1000)&&!data.attachments?.length&&!data.message_reference&&!data.msg_elements?.length&&
          (!data.mentions?.length||Array.isArray(data.mentions)&&data.mentions.every((x:any)=>x?.is_you===true))&&!data.author?.is_bot){
        if(deviceLine.test(text)){
          if(!mac||!dm||!grant||data.mentions?.length||credential.test(text)||/[\r\n]/.test(text)||text.length>64)return 'ignored'
          const line=text.replace(/^(?:小?鸭仔[\s，,！!：:]*)?\/?mac[ \t：:]*/i,'')
          if(!access.claimMac(grant.id,event.id,stamp,now))return 'ignored'
          let result:string
          if(line==='停用控制'){
            access.disableMac()
            result='这台 Mac 的控制已停用。'
          }else{
            try{result=await mac(line)}catch{result='未能确认 Mac 操作结果，请在本机检查。'}
            if(closed||access.macState(clock())?.dm!==grant.id)return 'ignored'
          }
          try{await send({scope:'c2c',targetId:id,msgId:event.id},result);return 'sent'}
          catch{return 'unknown'}
        }
        let answer=access.identify(kind,id,event.sender,text,event.id,now)
        let stage:EntryState='retry'
        if(newcomer){
          if(answer){
            if(access.lookup('dm',id))stage='linked'
            else if(answer.includes('签发私聊令牌'))stage='request'
          }else if(text&&text.length<=120&&!reserved(text)&&!linkToken.test(text)&&!sensitive.test(text)&&
                   !/绑定|[DG]-[0-9a-f]{12}|[<>\r\n@]/i.test(text)){
            if(!access.circle())entry('off')
            else{
              const intro=/^(?:鸭仔[，, ]*)?(?:我是|我叫|关联群身份)/.test(text)
              stage=intro?'retry':'welcome'
              answer=intro?'这个称呼还没核对上。请用原群里的称呼再试，或请群主在 Mac 查看关联状态。':
                'Nie～我在呀！我还没认出这个私聊。请发「我是」加上你在群里的称呼，再用原群账号确认。'
            }
          }
        }
        if(answer){
          entry('pending')
          try{await send({scope:dm?'c2c':'group',targetId:id,msgId:event.id},answer)}
          catch{entry('unknown');return 'unknown'}
          entry(stage)
          return 'sent'
        }
      }else if(newcomer)entry('plain')
      if(reserved(text))return 'ignored'
      if(!grant){
        if(group&&eventType!=='GROUP_AT_MESSAGE_CREATE'&&
          !(Array.isArray(data.mentions)&&data.mentions.some((m:any)=>m?.is_you===true))) return 'ignored'
        const code=/^绑定\s+([DG]-[0-9a-f]{12})$/.exec(text)?.[1]
        return code && directory.redeem(kind,id,code,now)?'paired':'ignored'
      }
      if(stamp<Math.floor(grant.created/1000)*1000||/^绑定(?:\s|$)/.test(text)||/[DG]-[0-9a-f]{12}/i.test(text)) return 'ignored'
      if(group?.mentioned&&!text&&!event.photo&&!data.attachments?.length&&!data.message_reference&&!data.msg_elements?.length)
        group.text='你好鸭仔'
      const rule=group&&access?access.groupRule(grant.id):undefined
      if(group&&!group.mentioned){
        if(!rule?.enabled||stamp<Math.floor(rule.since/1000)*1000) return skip('mode')
        if(!rule.observed||now-rule.observed>10000) access?.observedGroup(grant.id,now)
      }
      const member=rule?.enabled===2
      if(group&&queue.duplicate(grant.id,event.id)){
        trace('duplicate')
        return 'duplicate'
      }
      const turn=group&&member?{id:event.id,grant:grant.id,rule:rule.id,sender:group.sender,at:now,stamp}:undefined
      const friend=access?.friend(grant.id,event.sender,!!group)
      const refKey=grant.id+':'+event.sender
      const initial=friend?.listeningSession(now)
      const characterCue=!!friend&&!!characterFollowUp(text)
      const laterCue=!!group&&/^(?:那[，, ]?)?(?:再后来|后来|再往后|然后|接下来)(?:呢|呀|吗|吧)?[？?！!。 ]*$/.test(text)
      const intent=(initial||/[她他]/.test(text))?listeningIntent(text):undefined
      const explicit=!!(dm||group?.mentioned)
      const ending=initial?.waiting?inlineHandover(text,explicit):undefined
      const fragment=initial?.waiting&&!ending?pendingFragment(text,explicit):undefined
      const listenCue=initial?noSave.test(clean(text))||!!intent||!!fragment||!!ending:!!friend&&intent==='person'&&
        !!characters.get(refKey,now,friend.revision(),rule?.id,friend.verifiedRole())
      let waited=0
      let queued=false
      let conversationStamp=stamp
      let success=false
      try{
        // Do not put a correction behind the very answer it invalidates.
        const editing=initial?.answering&&(fragment||ending||noSave.test(clean(text)))
        if(turn&&group&&!group.mentioned&&!editing&&queue.continues(turn)&&text.length<=120&&
          !group.photo&&!data.message_reference&&!data.msg_elements?.length&&!data.attachments?.length&&!data.mentions?.length&&
          !/[<>@\r\n]|https?:|绑定|清空|忘记|记住|本地[：:]|订阅|提醒/.test(text)&&!sensitive.test(text)&&(queuedQuestion(text)||listenCue||characterCue||laterCue)){
          pathTaken='followup'
          const version=directory.policy(now)?.version
          const result=await queue.wait(turn)
          if(result!=='ready')return skip(result)
          if(closed||!queue.current(turn))return skip('switched')
          queued=true
          waited=Math.round(performance.now()-started)
          conversationStamp=clock()
          // Recheck the timestamp even if a sleeping Mac has not run its timers.
          if(conversationStamp<now||conversationStamp-Math.min(stamp,now)>=messageAgeMs){
            return skip('waitExpired')
          }
          if(directory.lookup(kind,id)?.id!==grant.id||directory.groupRule(grant.id)?.id!==turn.rule||
            version!==directory.policy(conversationStamp)?.version){
            return skip('changed')
          }
        }else if(group)queue.cancel()
        let peer=peers.get(grant.id)
        const attention=peer?.attention??new GroupAttention()
        if(queued&&listenCue&&initial!==friend?.listeningSession(clock()))return skip('changed')
        if(group?.mentioned)attention.seen(group.sender)
        const handover=member&&(listenCue||characterCue||laterCue)
        const reason=group&&!group.mentioned&&rule?attention.select(group,data,clock(),conversationStamp,rule.id,member,handover):undefined
        if(queued&&reason!=='followup')return skip('guard')
        if(group&&!group.mentioned&&handover&&!reason)return skip('ambient')
        if(reason)pathTaken=reason
        const follow=reason==='followup'||reason==='quote'
        if(group){
          if(rule?.enabled!==2) social=undefined
          else if(social?.revision!==rule.id) social=new GroupSocial(rule.id,pause)
        }
        const direct=group?.mentioned||reason==='name'
        // A line break must not turn a credential into an ordinary cloud
        // question when it is rejected by the local paragraph classifier.
        const blocked=initial?.waiting&&/[\r\n]/.test(text)&&
          (sensitive.test(text)||sensitive.test(text.replace(/\s+/g,'')))
        if(blocked&&group&&!direct)return skip('guard')
        const archive=archiveCommand.test(clean(event.text))
        const drawing=access&&!archive&&!blocked?drawingRequest(event.text,!!event.photo):undefined
        const artFollow=group&&!direct&&drawing&&'repeat' in drawing&&drawing.repeat&&
          art.hasContext(grant.id,event.sender,access!.policy(now)?.version??-1,rule?.id)
        if(drawing)pathTaken='art'
        if(group&&drawing&&!direct&&!artFollow) return skip('guard')
        if(!event.photo&&/^(?:清空上下文|确认清空自动记忆|暂停自动记忆|忘记自动记忆|更正自动记忆|忘掉刚才那件事|先别接我的话)/.test(event.text.trim())&&(dm||direct))
          art.forget(grant.id,event.sender)
        const plain=!!friend&&!event.photo&&!data.message_reference&&!data.msg_elements?.length&&!data.attachments?.length&&
          (!data.mentions?.length||Array.isArray(data.mentions)&&data.mentions.every((m:any)=>m?.is_you===true))
        if(plain)event.allowListening=true
        // Link codes and commands never enter a model, search, image or social prompt.
        if(linkToken.test(text)) return 'ignored'
        if((archive||linkMessage.test(clean(event.text)))&&(!plain||group&&!direct||text.length>120||/[\r\n]/.test(text))) return skip('guard')
        let revision=friend?.revision()
        let verified=friend?.verifiedRole()
        let plan=plain&&group&&!blocked?friend!.plan(event.text,event.id,now,rule?.id):undefined
        if(group&&!direct&&(characterCue&&(!plain||plan?.kind==='unresolved')||laterCue&&!plan&&!listenCue))return skip('ambient')
        const localTurn=drawing||blocked?undefined:group&&social&&rule?social.offer(group,data,clock(),conversationStamp,
          !!direct,follow,friend?.name(),plan,explain,handover,verified):
          group&&plan&&(direct||follow&&plan.kind!=='manage')?
            {control:true,answer:async()=>plan!.run(),sent:undefined}:undefined
        if(localTurn==='quiet'||(group&&!group.mentioned&&!reason&&!localTurn&&!artFollow))
          return skip(note??(data.mentions?.length||data.message_reference||text.includes('@')?'other':
            event.photo||data.msg_elements?.length?'guard':'ambient'))
        const selected=()=>!(reason||localTurn||artFollow)||(!closed&&directory.groupRule(grant.id)?.id===rule?.id&&
          (!localTurn||clock()-stamp<=30000&&(!friend||friend.verifiedRole()===verified)))
        if(!peer){
          const core=new Core({bot:app,path,role:'yazi',peer:dm?.sender,grantId:dm?grant.id:undefined,groups:group?[id]:[],rememberTurns:!!dm,model:run,
            listeningHistory:access?(sender,person)=>{
              const author=access.friend(grant.id,sender,kind==='group')
              const session=author.listeningSession(clock())
              if(!session&&!person)return
              const ruleId=kind==='group'?access.groupRule(grant.id)?.id:undefined
              const verified=author.verifiedRole()
              const version=author.revision()
              if(session)return {history:session.read(version,ruleId),verified}
              const focus=characters.get(grant.id+':'+sender,clock(),version,ruleId,verified)
              if(focus)return {history:[],focus,verified}
            }:undefined,
            localContext:access?(sender,q)=>{
              const author=access.friend(grant.id,sender,kind==='group')
              const voice=author.currentVoice(clock())
              return {friend:voice?.listen?[]:author.hints(q),voice}
            }:undefined})
          peer={core,attention,active:0,removed:false}
          peers.set(grant.id,peer)
        }
        // Snapshot permission at receipt. A queued message cannot inherit a later grant.
        const policy=!localTurn&&access&&(gpt||drawing)?access.policyFor(grant.id,now):undefined
        // Held lines and inline handovers both need the durable event claim.
        // A held line alone never invokes a model or creates an automatic note.
        const accepting=initial?.waiting&&plain&&!blocked&&!plan&&!drawing&&!archive&&!localTurn&&
          (dm||direct||follow)&&!introduction(clean(event.text))&&!commandText(event.text)
        const inline=accepting?(reason==='name'?inlineHandover(event.text,true):ending):undefined
        const hold=accepting&&!inline?(reason==='name'?pendingFragment(event.text,true):fragment):undefined
        // Held fragments never become commands or GPT prompts. Evaluate
        // eligible events locally only after QQ accepts the final answer.
        if(inline)event.text=inline.cue
        const kindOfReply=initial&&plain&&!blocked&&!plan&&!drawing&&!localTurn&&listeningIntent(event.text)
        let claim:ReturnType<ListeningThread['claimFinish']>
        // Do not queue an opt-out behind an answer already in inference.
        // Apply it only to the original listener after claiming the QQ event.
        const optOut=initial?.waiting&&plain&&!blocked&&(dm||direct||follow)&&noSave.test(clean(event.text))
        if(optOut&&initial){
          event.claimListening=()=>{
            if(!selected()||initial!==friend?.listeningSession(clock())||
              directory.lookup(kind,id)?.id!==grant.id||friend.revision()!==revision)return false
            if(!plan)plan=friend.plan(event.text,event.id,now,rule?.id)
            if(plan?.kind!=='reported'||!initial.waiting)return false
            initial.temporaryOnly=true
            return true
          }
        }else if(initial&&(kindOfReply==='finish'||kindOfReply==='advice')){
          event.claimListening=()=>{
            if(!selected()||revision===undefined||initial!==friend?.listeningSession(clock())||
              friend.revision()!==revision||directory.lookup(kind,id)?.id!==grant.id){
              explain('changed')
              return false
            }
            if(inline)initial.apply(inline.fragment,revision,rule?.id)
            claim=initial.claimFinish(revision,rule?.id,kindOfReply)
            if(!claim){explain('duplicate');return false}
            if(group&&member&&initial.waiting)attention.listeningLine(event.sender,clock(),rule.id)
            try{seq=access?.receiving(grant.id,now)??0}catch{}
            return true
          }
        }
        const media=blocked?async():Promise<'sent'>=>{
          await reply('这段话可能含有敏感信息，未发往云端，也没有加入倾听。去掉敏感内容再说吧。')
          return 'sent'
        }:hold&&initial?async()=>{
          if(selected()&&initial===friend?.listeningSession(clock())&&revision!==undefined&&
            directory.lookup(kind,id)?.id===grant.id&&friend.revision()===revision){
            const changed=initial.apply(hold,revision,rule?.id)
            if(group&&member&&changed)attention.listeningLine(event.sender,clock(),rule.id)
            explain(changed?'listening':'duplicate')
          }else explain('changed')
          return 'ignored' as const
        }:drawing&&access?()=>{
          characters.clear(refKey)
          friend?.listeningSession(clock())?.clear()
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
          if(!policy||closed||!selected()||dm&&directory.policyFor(grant.id)?.id!==grant.id||verified!==friend?.verifiedRole()||clock()-stamp>messageAgeMs||directory.policy(clock())?.version!==policy.version)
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
              return notice?{text:notice}:lookup(input,()=>!closed&&selected()&&clock()-stamp<=messageAgeMs&&
                directory.policy(clock())?.version===policy.version&&directory.lookup(kind,id)?.id===grant.id)
            }:undefined,
            ask:async(question,photo,step)=>{
              let image:ImageBytes|undefined
              if(photo!==undefined){
                if(!policy.vision||closed||!selected()||clock()-stamp>messageAgeMs||directory.policy(clock())?.version!==policy.version||
                  directory.lookup(kind,id)?.id!==grant.id) return {notice:'消息已过期或授权已变更，未读取图片。'}
                try{image=await fetchImage(photo)}catch(error){
                  return {notice:error instanceof PhotoError?error.message:'QQ 图片下载失败，请重新发送图片。'}
                }
              }
              return withGPT(async()=>{
                const notice=reserve('gpt',step)
                if(notice) return {notice}
                // Style uses the current turn and trusted flags only. No local
                // notes, nicknames, histories or mood records leave with it.
                const direction=voiceDirection(photo||step?'':event.text,
                  photo||step?{verified}:friend?.currentVoice(clock()))
                const prompt=direction?direction+'\n'+question:question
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
            if(!optOut)plan=friend!.plan(line,event.id,now)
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
          if(closed||!selected()||clock()-stamp>150000||directory.lookup(kind,id)?.id!==grant.id){
            explain('expired')
            throw Error('expired reply')
          }
          if(initial&&(listenCue||claim)&&(initial!==friend?.listeningSession(clock())||
            (group&&directory.groupRule(grant.id)?.id!==rule?.id))){
            explain('changed')
            throw Error('listening session changed')
          }
          if(claim&&!claim.current()){
            explain('revised')
            throw Error('listening content changed')
          }
          if(forwarded&&(dm&&directory.policyFor(grant.id)?.id!==grant.id||directory.policy(clock())?.version!==policy?.version||verified!==friend?.verifiedRole())){
            explain('changed')
            throw Error('GPT permission changed')
          }
          if(localTurn) seq=access?.receiving(grant.id,clock())??0
          if(localTurn?.control&&plan&&(plan.kind==='manage'||plan.kind==='intro')) peer!.core.clearContext(event.sender,id)
          const observe=plain&&(!plan&&!localTurn?.control||plan?.kind==='persona')&&!/超时|不可用|稍后|已过期|授权已|未发往|没能生成|请求较多|未获准|使用上限/.test(answer)
          if((observe&&group&&friend?.revision()!==revision)||(plan?.valid&&!plan.valid())){
            explain('changed')
            throw Error('memory changed')
          }
          const session=friend?.listeningSession(clock())
          const receipt=await send({scope:dm?'c2c':'group',targetId:id,msgId:event.id},answer)
          if(/^(?:请求较多|前一条还在处理|这次没能生成|本地服务暂时不可用|消息已过期|已达到使用上限|GPT 暂时不可用|网页服务暂时限流|这次网页搜索没有成功|这次没有识别成功)/.test(answer))
            explain('fallback')
          // Capture only verified, accepted fragments before advice clears
          // the session. A changed or failed response never commits a story.
          let heard:ReturnType<ListeningThread['read']>|undefined
          let previous:{id:number,body:string}|undefined
          const skipNote=session?.waiting&&session.temporaryOnly
          if(observe&&!closed&&note!=='fallback')try{
            if(claim?.current()&&session?.waiting&&!skipNote&&
              session===friend?.listeningSession(clock())&&revision!==undefined)
              heard=session.read(revision,rule?.id)
            else if(!claim&&!plan&&!session?.waiting)previous=friend?.continuation(event.text,now)
          }catch{console.warn('本机未能读取这段经历。')}
          if(!closed) try{
            if(!blocked&&plan?.kind!=='reported'&&session&&session===friend?.listeningSession(clock())&&note!=='fallback'&&(!claim||claim.current())){
              const question=event.text.trim()
              const intent=plain&&!plan?listeningIntent(question):undefined
              if(intent==='story'&&observe&&revision!==undefined&&revision===friend.revision()&&canContinue(question,answer))
                session.append(question,answer,revision,rule?.id)
              else session.delivered(intent)
            }
            if(plan?.sent) plan.sent()
            else friend?.endStory()
            if(!session&&plain&&(dm||direct||follow)&&note!=='fallback'&&revision!==undefined&&
              revision===friend.revision()&&(!plan||plan.kind==='recall')&&canContinue(event.text,answer))
              characters.answered(refKey,event.text,clock(),revision,rule?.id,verified)
            else characters.clear(refKey)
          }catch{}
          if(observe&&!closed&&selected()&&directory.lookup(kind,id)?.id===grant.id){
            // A note write failure cannot turn a successful QQ delivery into a retry.
            try{
              if(heard?.length&&heard.every(t=>!t.reply&&!t.omitted))
                friend!.observeSequence(heard.map(t=>t.question),event.id,now,revision!)
              else if(!claim&&note!=='fallback'&&!skipNote)
                friend!.observe(event.text,event.id,now,revision!,previous)
            }catch{console.warn('本机自动记忆未能保存。')}
          }
          if(group&&rule?.enabled&&!closed&&selected()){
            const addressedLocal=member&&localTurn?.control&&plan&&plan.kind!=='manage'&&
              (direct||follow||plan.kind==='persona'||plan.kind==='intro')
            if((!localTurn||addressedLocal)&&note!=='fallback'){
              attention.answered(group.sender,clock(),rule.id,group.text,answer,receipt)
              if(!session&&!localTurn&&social?.revision===rule.id)social.answered(group,answer,clock())
            }else attention.forget(group.sender)
            localTurn?.sent?.(answer,clock())
          }
          if(ack&&!closed&&dm&&access) access.personal.markRead(grant.id,ack)
        }
        let seq=0
        if(!localTurn&&!hold&&!event.claimListening) try{seq=access?.receiving(grant.id,now)??0}catch{}
        let state:Delivery='failed'
        if(turn&&!queued&&(direct||follow)&&!media&&!localTurn&&!event.photo&&!archive)queue.begin(turn)
        const timing={total:0,queue:waited,local:0,gpt:0}
        peer.active++
        try{
          const result=await timings.run(timing,async()=>dm?peer!.core.direct(dm,reply,cloud,command,media):
            peer!.core.handle(group!,reply,cloud,reason||localTurn||artFollow?selected:undefined,localTurn,media,explain))
          if(Object.hasOwn(deliveryLabels,result)) state=result as Delivery
          if(result==='ignored'&&!note)explain(localTurn?'ambient':'guard')
          return result
        }finally{
          claim?.release()
          success=state==='sent'&&note!=='fallback'
          trace(state==='unknown'&&note==='fallback'?'unknown':note??state)
          timing.total=Math.round(performance.now()-started)
          if(seq&&!closed) try{access?.delivered(grant.id,seq,state,timing,clock())}catch{}
          peer.active--
          if(peer.removed&&!peer.active) peer.core.close()
        }
      }finally{
        if(turn)queue.finish(turn,success)
      }
    }
  }
}
