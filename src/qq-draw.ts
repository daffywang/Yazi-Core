import type { Sheets } from './character-sheets.ts'
import type { DirectEvent } from './core.ts'
import type { Directory } from './qq-access.ts'
import { artPrompt, characters, namedScene, type Drawing, type DrawImage, type Picture } from './draw.ts'
import { ArtFailure } from './openclaw-draw.ts'
import { PhotoError, type ImageBytes } from './qq-image.ts'

type Target=Readonly<{scope:'group'|'c2c',targetId:string,msgId:string}>
export type SendPicture=(target:Target,image:Picture,valid:()=>boolean)=>Promise<void>
export class UploadError extends Error {}
type Dependencies={
  clock:()=>number,sheets?:Sheets,generate?:DrawImage,deliver?:SendPicture,
  send:(target:Target,line:string)=>Promise<unknown>,fetchImage:(url:string)=>Promise<ImageBytes>
}
type Job={
  access:Directory,allowed:()=>boolean,grant:number,event:DirectEvent,target:Target,stamp:number,
  request:Drawing,quoted:boolean,revision?:number,policy:ReturnType<Directory['policy']>
}

export function canDraw(policy:Job['policy'],group:boolean,id:number){
  return !!policy&&!!policy.drawing&&(group?policy.drawing===2&&policy.groupId===id:policy.id===id)
}

type Recent={version:number,revision?:number,brief:string,at:number}
// Keep image work inside a bounded passive-reply window. Text routing and
// the 2-minute repeat window are independent of this deadline.
const replyWindow=255000
const uploadBudget=25000
const key=(grant:number,sender:string)=>JSON.stringify([grant,sender])

// Dispatch independently of the text queue. No unsolicited delivery, network
// downloads by URL, detached agent sessions, access to notes or automatic retries.
export class DrawReplies{
  private deps:Dependencies
  private recent=new Map<string,Recent>()
  private active=new Map<string,AbortController>()
  private closed=false
  constructor(deps:Dependencies){this.deps=deps}
  close(){
    this.closed=true
    for(const job of this.active.values()) job.abort()
    this.recent.clear()
  }
  forget(grant:number,sender:string){
    const who=key(grant,sender)
    this.recent.delete(who)
    this.active.get(who)?.abort()
  }
  private previous(grant:number,sender:string,version:number,revision?:number){
    const now=this.deps.clock()
    for(const [k,r] of this.recent) if(now<r.at||now-r.at>=120000||r.version!==version) this.recent.delete(k)
    const last=this.recent.get(key(grant,sender))
    return last?.revision===revision?last:undefined
  }
  hasContext(grant:number,sender:string,version:number,revision?:number){
    return !!this.previous(grant,sender,version,revision)
  }
  async reply({access,allowed,grant,event,target,stamp,request,quoted,revision,policy}:Job):Promise<'sent'|'unknown'|'ignored'|'duplicate'>{
    const {clock,generate,deliver,fetchImage,send}=this.deps
    const group=target.scope==='group'
    const who=key(grant,event.sender)
    const controller=new AbortController()
    const valid=()=>!this.closed&&(!policy||target.scope!=='c2c'||policy.id!==grant||access.policyFor(grant)?.id===grant)&&!controller.signal.aborted&&clock()-stamp<replyWindow&&allowed()&&
      access.policy(clock())?.version===policy?.version
    const notice=async(line:string)=>{
      if(!valid()) return 'ignored' as const
      try{await send(target,line);return 'sent' as const}catch{return 'unknown' as const}
    }
    if(!valid()) return 'ignored'
    if(!policy||!canDraw(policy,group,grant)||!generate||!deliver||stamp<Math.floor(policy.since/1000)*1000)
      return notice('这个窗口还没开启生图。请在 Mac 上检查鸭仔的生图授权。')
    if(quoted) return notice('请直接发画面描述，别引用其他消息或带上其他人的 @。')
    if('notice' in request) return notice(request.notice)
    if(event.photo&&'error' in event.photo) return notice(event.photo.error)
    if(event.photo&&!policy.vision) return notice('这个窗口未开启图片识别，没有读取原图。可以只发文字描述来画。')
    let brief=request.brief
    if(this.deps.sheets){
      const friend=access.friend(grant,event.sender,group)
      if(group||friend.verifiedRole()) brief=namedScene(brief,access.roster().list(),friend.name())
    }
    if(request.repeat){
      const last=this.previous(grant,event.sender,policy.version,revision)
      if(!last||event.photo) return notice('请重新描述要画的内容。需要改图时，记得把原图和要求一起发来。')
      const change=brief.replace(/^(?:再画一张|再来一张|再生成一张|重新画一张|重画一张|再画一幅)[，,：:\s。！!]*/,'')
      brief=change?last.brief+'\n这一版的改动：'+change:last.brief
      if(brief.length>1000) return notice('改动画得有点多啦，请重新给我一条完整的画面描述。')
    }
    if(this.active.has(who)||this.active.size>=3) return notice('正在画图，等这张完成后再试吧。')
    // Leave time to upload before the normal reply deadline. Never switch to a push.
    const remaining=replyWindow-uploadBudget-(clock()-stamp)
    if(remaining<45000) return notice('消息已过期，请重新发送画图要求。')
    const message='draw:'+grant+':'+event.id
    if(access.alreadyDrawn(message)) return 'duplicate'
    this.active.set(who,controller)
    let expired=false
    const timer=setTimeout(()=>{expired=true;controller.abort()},remaining)
    try{
      const roles=characters(brief)
      let sheets:ImageBytes[]
      try{
        sheets=this.deps.sheets?.(roles)??[]
        if(sheets.length&&sheets.length!==roles.length) throw Error('partial')
      }catch{return notice('三视图没有通过校验，已暂停这张图。请在 Mac 上重新安装角色包。')}
      let image:ImageBytes|undefined
      if(event.photo){
        try{image=await fetchImage(event.photo.url)}
        catch(err){return notice(err instanceof PhotoError?err.message:'没能读取原图，请重新发一次。')}
      }
      if(!valid()) return 'ignored'
      if(!access.reserveGPT(grant,policy.version,message,clock())) return notice('本次没有生成图片，请检查授权和可用次数。')
      let picture:Picture
      try{
        picture=await generate(artPrompt(brief,!!image,sheets.length?roles:[]),image,controller.signal,sheets)
      }catch(err){
        if(expired&&!this.closed&&allowed()&&clock()-stamp<replyWindow&&access.policy(clock())?.version===policy.version){
          try{await send(target,'画图超时了，请稍后再试。');return 'sent'}catch{return 'unknown'}
        }
        return notice(err instanceof ArtFailure?err.message:'画图暂时不可用，请稍后再试。')
      }
      clearTimeout(timer)
      if(!valid()) return 'ignored'
      try{await deliver(target,picture,valid)}
      catch(error){
        if(!valid()) return 'ignored'
        if(error instanceof UploadError) return notice('图画好了，但没有上传到 QQ，请稍后再试。')
        // A send whose outcome is unknown must not trigger a second response.
        return 'unknown'
      }
      this.recent.delete(who)
      if(!image&&valid()){
        if(this.recent.size>=64) this.recent.delete(this.recent.keys().next().value!)
        this.recent.set(who,{version:policy.version,revision,brief,at:clock()})
      }
      return 'sent'
    }finally{
      clearTimeout(timer)
      this.active.delete(who)
    }
  }
}
