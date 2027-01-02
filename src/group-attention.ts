import {linkOnly} from './search-reply.ts'
import { currentReply, dialogStop, emotional, humanDirected, wantsMore } from './dialogue.ts'
import type { Event } from './core.ts'

type Reason='name'|'followup'|'quote'
const windowMs=120000
const leading=/^(?:(?:嘿|嗨|喂|你好|请问|那个|哈喽|在吗|hello|hi)[\s，,。！!？?]*)?(?:小?鸭仔|yazi\b)(?:呀|啊|同学)?[\s，,、。:：！!？?~～]*/iu
const trailing=/(?:[\s，,、。:：！!？?~～]+|(?<=在吗|你好|谢谢|怎么想|怎么看|早安|晚安))(?:小?鸭仔|yazi)(?:呀|啊)?[？?!！。~～\s]*$/iu
const middle=/(?:问问|问一下|请|麻烦|让|呼叫|叫一下)\s*(?:小?鸭仔|yazi\b)(?=$|[\s，,。:：！!？?]|来|你|给|帮|能|会|说|查|搜|看|分析|解释|回答|觉得)[，,:：\s]*/iu
const about=/^(?:的|是(?:我|个|一|只|他|她|它)|好可爱|好好笑|挺|真|太|刚才|刚刚|又在|不在|今天好|说过|说了|说得|说的|说要|说他|会不会又|在群里|在这里|和|跟|对我说)/
const address=/^(?:画|生图|生成|绘制|再画|再来一张|改图|把这张|我是|我叫|我今天|我刚|我和你|我喜欢|我不喜欢|以后叫我|以后在群里叫我|叫我|先别|别插|不要|忘记|你|咱|在吗|在不在|帮|给|来|请|查|搜|看|能|会|可|有空|觉得|说|讲|告诉|分析|总结|翻译|记住|打开|早|晚上好|晚安|好[呀啊!！]?\s*$)/
const asks=/[?？]|吗[呀啊呢。！! ]*$|什么|怎么|为何|为什么|如何|多少|哪[个些里种家天儿]|谁|几点|能否|有没有|是不是|好不好|行不行/
const request=/^(?:请|麻烦|帮我|给我|你能|你会|你觉得|推荐|总结|分析|解释|查一下|搜索|翻译|介绍一下|讲讲|说说)/

export function addressedByName(text:string){
  const line=text.trim()
  const head=leading.exec(line)
  if(head){
    const rest=line.slice(head[0].length)
    if(!rest) return ''
    if(/[\s，,、。:：！!？?~～]$/.test(head[0])||/^(?:刚才你|刚刚你|今天好累|今天好烦|今天好难过)/.test(rest))return rest
    if(!about.test(rest)&&(address.test(rest)||asks.test(rest)||emotional.test(rest))) return rest
  }
  if(trailing.test(line)&&(/你|帮我|请问|告诉我|在吗|你好|谢谢|早安|来一|查查/.test(line)||asks.test(line)))
    return line.replace(trailing,'').trim()
  if(middle.test(line)) return line.replace(middle,'').trim()
  if(/[，,、\s](?:小?鸭仔|yazi)[，,、\s]*(?:你|请|帮|来|能|查|说|解释|觉得)/iu.test(line))
    return line.replace(/([，,、\s])(?:小?鸭仔|yazi)[，,、\s]*/iu,'$1')
}

const continuation=/^(?:继续(?:说|讲|查|分析|解释|吧|呢|[！!？?。\s]|$)|再(?:说说|讲|解释|比较|详细|短|具体|查|搜|看|来|换)|详细(?:讲|说|点|一点)|具体(?:点|一点|说|讲)|换个(?:例子|说法)|举个例子|展开(?:讲|说|下|一下)|(?:为啥|为什么|怎么(?:做|办|操作|查)|如何(?:查询|操作))[呢？?。!！]*$|(?:打开|看看|读|查看|总结|对比|比较|分析|展开)?(?:第[一二三123]|前[两二三23]|这[两三23])(?:条|个|篇|份|家|项|点)|(?:读|打开|看看)(?:原文|链接)|what about\b|tell me more\b|why\??$)/iu
const elaboration=/^(?:你(?:觉得呢|怎么看|(?:觉得|认为|看好).{0,24}(?:谁|哪家|哪个|更有|更好|更强))|(?:能不能|能|可以|能否)?(?:再)?(?:详细|具体|简单|仔细)(?:一?点|讲|说|解释)|能举个例子|还有别的|能再说|能再解释|能不能再说)/
const reference=/^(?:那(?!我们|你们|咱们|我俩)|所以|如果|可是|然后|这样|还有|换成|它|这(?:个|家|些|张)|他们的|他的|图中|图里|照片里|刚才你|你刚才)/
const flightDetail=/^(?:[12]?\d月\d{1,2}[日号]?|20\d\d[-年/]\d{1,2}[-月/]\d{1,2}|[01]?\d\/\d{1,2}|单程|往返|来回|直飞|(?:有|有没有|只看|只查|只要)直飞|最便宜|有更便宜|转机|经济舱|商务舱|头等舱|返程|回程|去程|\d\s*(?:名|个|位)?(?:成人|人)|明天|后天|可以转机)/

const withoutNumber=(text:string)=>text.replace(/^\d{1,2}[.、．]\s*(?!\d)/,'')

// Only ordinary short follow-ups may wait. GroupAttention checks again after
// delivery so that a failed or interrupted turn cannot open a conversation.
export function queuedQuestion(text:string){
  const line=withoutNumber(text)
  if(addressedByName(line)!==undefined||dialogStop.test(line)||humanDirected.test(line))return false
  return linkOnly(line)||currentReply(line)||wantsMore(line)||continuation.test(line)||elaboration.test(line)||
    /^(?:那它|那他|那她|那这|那你|然后呢|再说说)/.test(line)
}

// One instance per paired group. Only a delivered reply opens a window for its
// author. Never buffer other people's messages or download unaddressed photos.
export class GroupAttention {
  private recent=new Map<string,{at:number,revision:number,flight:boolean,called:boolean,replyId?:string}>()

  private latest?:string
  // A silently received paragraph renews only the listening conversation.
  // It never grants a general follow-up, a quote target or a flight lookup.
  private held?:{sender:string,at:number,revision:number}
  listeningLine(sender:string,at:number,revision:number){
    if(this.latest===sender)this.held={sender,at,revision}
  }
  // Use order of receipt, not completion of asynchronous replies.
  seen(sender:string){
    this.latest=sender
    this.held=undefined
  }

  select(event:Event,raw:any,now:number,stamp:number,revision:number,memberMode=false,listening=false):Reason|undefined{
    const text=event.text.trim()
    const adjacent=this.latest===event.sender
    const held=this.held
    this.seen(event.sender)
    if(text.length>2000||!text) return
    const others=Array.isArray(raw.mentions)&&raw.mentions.length>0
    if(others||/<@!?[^>]+>|(?:^|\s)@\S+/.test(text)) {
      this.recent.delete(event.sender)
      return
    }
    const question=addressedByName(text)
    if(question!==undefined){
      event.text=question||(event.photo?'':'你好鸭仔')
      return 'name'
    }
    const listeningTurn=memberMode&&listening&&!raw.message_reference&&!raw.attachments?.length
    if(listeningTurn&&adjacent&&held?.sender===event.sender&&held.revision===revision&&
      now>=held.at&&now-held.at<windowMs&&stamp>=Math.floor(held.at/1000)*1000&&
      !event.photo&&!raw.msg_elements?.length&&!humanDirected.test(text)){
      // Replays may be rejected by the durable claim after this check.
      // Preserve the old timestamp until a new line has actually been accepted.
      this.held=held
      return 'followup'
    }
    const last=this.recent.get(event.sender)
    if(!last||last.revision!==revision||now<last.at||now-last.at>=windowMs||
      stamp<Math.floor(last.at/1000)*1000||event.photo||(!listeningTurn&&text.length>120)) return
    if(raw.msg_elements?.length||/^(记住|忘记|订阅|清空|绑定|本地[：:])/.test(text)) return
    if(raw.message_reference)return memberMode&&last.replyId&&raw.message_reference.message_id===last.replyId?'quote':undefined
    const line=withoutNumber(text)
    if(humanDirected.test(line)||dialogStop.test(line)&&!listening){
      this.recent.delete(event.sender)
      return
    }
    if(memberMode&&listening){
      if(adjacent)return 'followup'
      this.recent.delete(event.sender)
      return
    }
    if(adjacent&&linkOnly(line))return 'followup'
    if(memberMode&&adjacent&&currentReply(line))return 'followup'
    if(continuation.test(line)||elaboration.test(line)||(reference.test(line)&&(asks.test(line)||/呢[。！! ]*$/.test(line)))||
      (last.called&&(request.test(line)||asks.test(line)))||(last.flight&&flightDetail.test(line))) return 'followup'
    this.recent.delete(event.sender)
  }

  forget(sender:string){
    this.recent.delete(sender)
    if(this.held?.sender===sender)this.held=undefined
  }

  answered(sender:string,at:number,revision:number,question:string,answer:string,receipt?:unknown){
    this.forget(sender)
    if(question==='清空上下文') return
    if(this.recent.size>=100) this.recent.delete(this.recent.keys().next().value!)
    const id=(receipt as {id?:unknown}|null)?.id
    const replyId=typeof id==='string'&&id.length<=256?id:undefined
    this.recent.set(sender,{at,revision,replyId,called:/^(?:你好鸭仔|你?在吗|在不在|你好)[？?！!。，～ ]*$/.test(question),flight:/机票|航班|票价|机场|→|单程|往返/.test(question+answer)})
  }
}
