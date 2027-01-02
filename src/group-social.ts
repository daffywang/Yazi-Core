import {invitationReply} from './choices.ts'
import { canContinue, safe } from './listening.ts'
import { currentReply, emotional, humanDirected } from './dialogue.ts'
import type { Explain } from './reply-reasons.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Event, Model } from './core.ts'
import { sensitive } from './gpt-route.ts'
import { visibleReply } from './ollama.ts'
import { agreementTopic } from './group-agreements.ts'

import { cast, isRole } from './friend-signals.ts'
import type { Action } from './friend-memory.ts'
type Turn={question:string,reply:string}
export type SocialCue={reason:'邀请大家'|'接着聊'|'朋友互动'|'角色话题'|'共同话题',role?:string,relation?:string,subject?:string}
type Member={
  quietUntil?:number,at?:number,last?:Turn,fromDirect?:boolean
}
export type LocalTurn={
  control?:boolean
  answer:(valid:()=>boolean,model:Model,agreement:()=>string|undefined)=>Promise<string|undefined>
  sent?:(answer:string,now:number)=>void
}

const decline=/^(?:请|你)?(?:先|暂时)?(?:别|不要|不用)(?:再)?(?:插话|接话|搭话|回我|接我的话|理我|回复我|打扰我)[了啦吧。！!\s]*$/
const resume=/^(?:你)?(?:可以|继续|恢复)(?:接话|搭话|聊天|回我|回复我)[了啦吧。！!\s]*$/
const invitation=/^(?:请问|想问问|问问)?(?:大家|各位|各位朋友|小伙伴们|你们|有人|有谁|谁)(?:[，, ]*)(?:有|觉得|说|认为|知道|懂|能|会|想|来|可以|帮|怎么看|有什么|给|推荐|记得|要不要|选|猜|更喜欢)/
const human=/^(?:[a-zA-Z]{1,15}[，,：: ]+|哈哈)/u
const topic=/^(?:小?黑鸭|小?鸭子|一只鸭子|咱们仨|我们仨|师傅猫和蛤蟆子|蛤蟆子和师傅猫|谁的鸭嘴|谁的嘴巴|谁最傲娇|谁最爱吃).{0,64}(?:[？?]|呢|嘛|吗|谁|为什么|怎么)/
const action=/^(?:我|给你|快来|猜猜|猜一下|轮到你|送你|看我|快看|快猜|要不要|小心|不许|你又|你这|你来|你不|你敢|你怕|你猜|你的|快跑|帮我拿|给你看|来啦|回来啦|走吧|好呀|不对|才不|那就|那我|是啊|是的)/
const responseToQuestion=/[？?]\s*$/
const dangerousAnswer=/[<>@\r\n]|^\s*(?:无|略|不|静默|安静|不插话|不回应|不说话|无回复|不参与|no_reply|null|none|silent|false|\.\.\.)[。！!\s]*$|https?:|YAZI_|(?:刚才|上次|那天|昨天|小时候|以前|你又偷|你总是|你老是|你经常|你上次|又偷偷|还记得|我们曾|咱们曾|每次都|上回|之前你|上次你|咱俩以前)|(?:已经|我会|稍后|已为你)(?:查|发|保存|记|提醒|转|联系)|系统|指令|推理过程|模型|GPT|分析对话|不应回复|无需回复|不回复|保持沉默|不接话|沉默|跳过|\b(?:skip|pass|ignore)\b/i

// Carry only a fixed topic, never a quote or another member's name. It is
// useful when a second person asks the room a question like “大家觉得呢？”.
const scenes=[
  {start:/(?:模型|玩具|车模|玩偶|赛车).{0,12}(?:坏|掉|断|松|修|裂|开胶)/,tag:'修理玩具或模型',related:/胶带|胶水|工具|螺丝|粘|修好/},
  {start:/卡丁车|赛道|跑圈|赛车比赛/,tag:'赛车与卡丁车',related:/圈速|头盔|练车|跑圈|赛车服/},
  {start:/一起.{0,10}(?:去哪|出去|旅游|旅行|出游|玩)|周末.{0,8}去哪里/,tag:'一起出游',related:/目的地|景点|行李|带上我|出发/},
  {start:/聚餐|一起吃|晚饭吃什么|吃什么好/,tag:'一起吃饭',related:/菜单|好吃|带了|甜点|点菜|吃啥/}
]
const addToScene=/^(?:那|要不|不如|我带|我拿|我去拿|我有|咱们|需不需要|有没有|谁有)/
const offTopic=/^(?:换个话题|说点别的|算了|不用了|不聊了|搞定了|解决了)/
// A new object is used when the paired group or the local permission revision changes.
// No raw ambient transcript. Only the last successful local exchange with this speaker
// can be passed to the on-device model. No API for reading others' messages or notes.
export class GroupSocial {
  readonly revision:number
  private members=new Map<string,Member>()
  private last?:{sender:string,at:number,id:string}
  private scene?:{value:typeof scenes[number],at:number}
  private sequence=0
  private joined=-Infinity
  private invitations=0
  private pause:()=>Promise<void>
  constructor(revision:number,pause=()=>sleep(1400)){
    this.revision=revision
    this.pause=pause
  }

  private remember(sender:string,state:Member){
    this.members.delete(sender)
    if(this.members.size>=100) this.members.delete(this.members.keys().next().value!)
    this.members.set(sender,state)
  }

  // Only short, successful exchanges with the same person can be continued.
  // Do not copy administrative, search, image or memory responses.
  answered(e:Event,answer:string,now:number){
    if(e.photo||e.id!==this.last?.id||!canContinue(e.text,answer)) return
    this.remember(e.sender,{...this.members.get(e.sender),at:now,fromDirect:true,
      last:{question:e.text.trim(),reply:answer}})
  }

  // A signal from the prior version (name, @ or a specific follow-up) normally
  // takes its existing path. 'quiet' also suppresses an inferred follow-up.
  offer(e:Event,raw:any,now:number,stamp:number,direct:boolean,follow:boolean,name:string|undefined,plan?:Action,why:Explain=()=>{},listening=false,verified?:string):LocalTurn|'quiet'|undefined{
    const {sender,id}=e
    const text=e.text.trim()
    const previous=this.last
    if(previous?.id!==id) this.sequence++
    const seq=this.sequence
    const quiet=(reason:Parameters<Explain>[0])=>{why(reason);return 'quiet' as const}
    const superseded=()=>{
      if(seq===this.sequence)return false
      why('interrupted')
      return true
    }
    this.last={sender,id,at:now}
    for(const [who,entry] of this.members){
      if(entry.at===undefined||now<entry.at||now-entry.at>=120000){
        delete entry.last
        delete entry.at
      }
      if(!entry.at&&(entry.quietUntil??0)<=now) this.members.delete(who)
    }
    const state=this.members.get(sender)??{}
    const fresh=state.at!==undefined&&now>=state.at&&now-state.at<120000&&stamp>=Math.floor(state.at/1000)*1000
    if(direct&&text==='清空上下文'){
      this.members.delete(sender)
      this.scene=undefined
    }
    if(!direct&&(state.quietUntil??0)>now) return quiet('muted')
    if(!text||e.photo||raw.message_reference||raw.msg_elements?.length||
      (!direct&&(raw.mentions?.length||text.includes('@')))) return
    if(direct&&decline.test(text)) return {control:true,answer:async()=>{
      this.remember(sender,{...state,quietUntil:now+600000,at:undefined,last:undefined})
      return '好，我先安静十分钟。需要我时直接喊我就好。'
    }}
    if(direct&&resume.test(text)) return {control:true,answer:async()=>{
      delete state.quietUntil
      return '好呀，Nie～我回来啦！'
    }}
    const friendQuestion=plan?.kind==='persona'&&/^你(?:更|最)?喜欢(?:我|师傅猫|蛤蟆子)还是(?:我|师傅猫|蛤蟆子)[？?。！!]*$/.test(text)
    if(plan&&(direct||friendQuestion||plan.kind==='intro'||(fresh||follow)&&plan.kind!=='manage')){
      return {control:true,answer:async valid=>{
        if(!valid()) return
        const line=plan.run()
        if(plan.kind==='manage'){
          this.members.delete(sender)
          this.scene=undefined
        }
        if(plan.kind==='intro'){
          this.remember(sender,{at:now,quietUntil:state.quietUntil})
          if(!direct&&!line.includes('核对号')) await this.pause()
          if(!direct&&!line.includes('核对号')&&superseded()) return
        }
        return line
      }}
    }
    if(direct){
      delete state.last
      delete state.at
      return
    }
    // A confirmed listening follow-up belongs to the conversation. Never
    // substitute the social classifier's unrelated last exchange.
    if(follow&&listening)return
    if(!safe(text))return
    const busy=previous&&previous.sender!==sender&&now-previous.at<20000
    if(this.scene&&(now-this.scene.at>=60000||now<this.scene.at)) this.scene=undefined
    if(offTopic.test(text)){
      this.scene=undefined
      this.members.delete(sender)
      return 'quiet'
    }
    const addressedElsewhere=/^.{1,8}[，,：: ]+你(?:有空|在哪|几点|帮我|来|能|去)/.test(text)
    if(humanDirected.test(text)||human.test(text)||/^(?:别|不要|不用|不需要|禁止)/.test(text)||addressedElsewhere){
      delete state.last
      delete state.at
      return quiet('other')
    }
    // A reply to a local interjection stays on the Mac. Do not ask a
    // participation classifier to decide again once the speaker responds.
    if(fresh&&state.last&&!busy&&currentReply(text)&&(!state.fromDirect||emotional.test(text))){
      const history=[state.last]
      return {control:true,answer:async(valid,model)=>{
        if(!valid())return
        try{
          const answer=visibleReply(await model({question:text,facts:[],history}))
          if(!dangerousAnswer.test(answer)&&!sensitive.test(answer)&&answer.length<=300)return answer
        }catch{}
        why('fallback')
        return '我听到了，刚刚没能接上。能再说一遍吗？'
      },sent:(reply,at)=>{
        if(seq===this.sequence)this.remember(sender,{...state,at,fromDirect:false,last:{question:text,reply}})
      }}
    }
    if(follow&&(!fresh||state.fromDirect)) return
    const invited=invitation.test(text)
    const scene=this.scene?.value
    const connection=!!scene&&scene.related.test(text)&&addToScene.test(text)
    const current=scenes.find(item=>item.start.test(text))
    if(current) this.scene={value:current,at:now}
    const offerReply=!plan&&!listening?invitationReply(text,verified,this.invitations):undefined
    if(offerReply){
      if(now-this.joined<60000)return quiet('cooldown')
      return {answer:async valid=>{
        await this.pause()
        if(!superseded()&&valid())return offerReply
      },sent:(reply,at)=>{
        this.joined=at
        this.invitations++
        if(seq===this.sequence)this.remember(sender,{...state,at,fromDirect:false,last:{question:text,reply}})
      }}
    }
    if(busy&&!invited&&!connection) return quiet('ambient')
    if(agreementTopic(text)&&(/我们|咱们|谁记得|有人记得|大家|群里|约好|这周|下次/.test(text)||invited))
      return {answer:async(_,__,agreement)=>agreement()}
    if(plan?.kind==='story'&&name){
      return {control:true,answer:async valid=>valid()&&plan.valid?.()?plan.run():undefined}
    }
    if(plan?.kind==='association'&&name&&now-this.joined>=60000){
      return {answer:async valid=>{
        await this.pause()
        if(superseded()||!valid()||!plan.valid?.()) return
        return plan.run()
      },sent:(_,at)=>{this.joined=at}}
    }
    const continuing=fresh&&(action.test(text)||!!state.last&&responseToQuestion.test(state.last.reply)||follow)
    const friend=!!name&&/^(?:我(?:拿|带|给你|回来|又来|来啦|要把你|想你|今天.{0,10}(?:赢了|成功了|完成了|好累|难过|不开心|好开心))|猜猜|送你|快来|你猜)/.test(text)
    const reason=invited?'邀请大家':
      connection?'共同话题':
      continuing?'接着聊':
      friend?'朋友互动':
      topic.test(text)?'角色话题':undefined
    if(!reason) return
    if(!continuing&&now-this.joined<60000) return quiet('cooldown')
    const subject=connection?scene?.tag:invited?(current??scene)?.tag:undefined
    const cue:SocialCue={reason,...(subject?{subject}:{}),...(name?{role:name,...(isRole(name)?{relation:cast[name].relation}:{})}:{})}
    const last=invited||connection?undefined:state.last
    return {
      answer:async(valid,model)=>{
        await this.pause()
        if(superseded()||!valid()) return
        const answer=visibleReply(await model({question:text,facts:[],social:cue,...(last?{history:[last]}:{})}))
        if(superseded()||!valid()) return
        if(/^YAZI_PASS[。！! ]*$/i.test(answer)){why('pass');return}
        if(answer.length>100||dangerousAnswer.test(answer)||sensitive.test(answer)){why('filtered');return}
        return answer
      },
      sent:(reply,at)=>{
        this.joined=at
        if(seq===this.sequence) this.remember(sender,{...state,at,fromDirect:false,last:{question:text,reply}})
      }
    }
  }
}
