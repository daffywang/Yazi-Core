// Recognize first-person anecdotes locally. Keep the speaker's actual clause,
// never complete a missing subject with an inferred person or an invented date.
const speaker=/^(?:(?:我(?:们)?|咱们?|咱俩|咱们俩|你和我|你跟我)(?:仨|俩|三个人|两个人|两个|三个)?(?:和|跟|与)?(?:你|鸭仔|师傅猫|蛤蟆子)?(?:还有|跟|和|、)?(?:鸭仔|蛤蟆子|师傅猫)?|(?:蛤蟆子|师傅猫|鸭仔|你)(?:(?:和|跟|、|与)(?:蛤蟆子|师傅猫|鸭仔))?(?:和|跟|、|与)我)(?=.{2})/u
const when=/^(?:(?:1[0-2]|0?[1-9])月(?:3[01]|[12]\d|0?[1-9])[日号]|这周[一二三四五六日天]|那年(?:冬天|夏天|圣诞节)?|去年(?:冬天|夏天|圣诞节)?|上个?月|上个?周末|周末|上周[一二三四五六日天]?|前阵子|前几天|那天|那次|那晚|上次|昨天|昨晚|前晚|前天|今天|刚刚|刚才|上回|之前|以前|这次|第一次|前两天|那时候)(?:早上|晚上|下午|中午)?[，, ]*/
const aside=/^(?:哈{2,5}|嘿嘿|说起来|对了|我跟你说|跟你说个事|告诉你个好消息|我还记得|我记得|还记得|刚想起来|突然想起(?:来)?了?)[，,！! ]*/
const mood=/[，,！! ]+(?:真(?:的)?|可|好|特别|太|超级|还挺|很|简直)?(?:好吃|好喝|开心|好玩|漂亮|好看|有意思|难忘|过瘾|好笑|幸福|快乐|好香|好棒|有趣|累|值|满足|棒|香|美|爽)(?:极了|死了|爆了|得很|了|呀|啊|呢|吧)?$/
const adverb=/^(?:一起|还|又|终于|刚|也|第一次|偷偷|刚刚|特地|顺便|居然|已经|总算|刚从|当时|后来|就|还一起|都|曾经|又一起|偷偷地|约好一起|一块儿?)/
const action=/^(?:吃|喝|看|拍|合影|合照|自拍|坐|跑|玩|转|练|开|做|逛|试|学|去了|买|拿|捡|赢|刷|送|修|烤|过|骑|爬|滑|打|去|到|回|见|参观|遇到|打卡|尝|堆|收获|完成|收到|找到|挑战|尝试|庆祝|破|刷新|通过|搭|吹|散步|弄坏|藏|穿|聚餐|旅行|发现|迷路|出发|赶上|错过|学会|第一次)/

export const uncertain=/没(?:有|能|吃|法|时间|想过|看见|听|见到|带|见|买|做|去|看|玩|拿|开|拍|跑|成|来|过|喝|赶上|约|说|参加|发生)|不(?:是|曾|一定|算|记得|确定|知道|要保存|要记录|要留下)|无意中听|差点|好像|似乎|应该|估计|大概|说不定|据说|梦见|梦到|做梦|编个|编了|编的|虚构|瞎说|开玩笑|假装|听.{0,5}说|(?:他|她|鸭仔|师傅猫|蛤蟆子|朋友|同事|别人|有人)说|转述|改天|明年|下个?月|下个?星期|下个?周|想(?:再|要|去|吃|喝|看|玩|跑|拍)|原定|预计|安排|会去|明晚|后天|改日|还没|根本没|希望|盼着|要不要|别存|别记录|不许记|不要存|不必记|不想记|能不能|是否|记不记得|你还记得|对不对|对吧|好不好|行不行|哪一|多少钱|何时|为啥|[?？]|(?:呢|嘛|吧)$/

export const trimReaction=(text:string)=>text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D\p{Emoji_Modifier}！!。~～ ]+$/gu,'')

const frontPlace=/^在([\p{Script=Han}A-Za-z0-9 ]{2,15})[，, ]+(?=我|咱|蛤蟆子和我|师傅猫和我)/u
const place=/^(?:在|去到|到了|从)([\p{Script=Han}A-Za-z0-9 ]{1,16}?)(?=一起|一块|吃|喝|拍|玩|看|跑|开|过|合影|合照|自拍|打卡|练|逛|坐|回来|给|骑|爬|堆|尝|刷|完成|庆祝|滑|遇到|买|迷路)/u

export function episode(raw:string){
  const body=raw.replace(aside,'').replace(mood,'').trim()
  if(!/^[\p{Script=Han}A-Za-z0-9 .+，,、-]{4,68}$/u.test(body))return
  let text=body.replace(when,'')
  const front=frontPlace.exec(text)
  if(front)text=text.slice(front[0].length)
  const actor=speaker.exec(text)?.[0]
  if(!actor||/^我(?:妈|爸|们的|哥|姐|弟|妹|家|朋友|同事|的|儿子|女儿|老公|老婆|对象|男朋友|女朋友)/.test(text))return
  text=text.slice(actor.length).trimStart().replace(when,'')
    .replace(/^(?:和|跟|与)(?:鸭仔|蛤蟆子|师傅猫|你)(?:还有|和|跟|、)?(?:鸭仔|蛤蟆子|师傅猫)?/,'')
  if(!/了|过(?:一次|一回|几次|一趟|一阵)|过$|成功|学会|夺冠|破纪录|拿到|完成|修好|打卡|回来|刚刚/.test(text))return
  for(let n=0;n<3;n++)text=text.replace(adverb,'')
  const loc=place.exec(text)
  if(loc)text=text.slice(loc[0].length)
  text=text.replace(adverb,'').replace(/^(?:给|陪|带|帮)(?:你|鸭仔|师傅猫|蛤蟆子)/,'')
  const clauses=text.split(/[，,] */)
  if(clauses.length>3||!clauses.every(s=>action.test(s.replace(/^(?:然后|还|又|也|接着|顺便|一起|后来|之后|最后|结果|再)/,''))))return
  if(/(?:他们|她们|别人|转发|叫我|让我|转告|告诉|其实|但是|指示|帮我|忘掉|清除|别说|不用记|替我|说我|他说|她说)/.test(text))return
  const subject=(front?.[1]??loc?.[1]??text.replace(action,'').replace(/^了|了$/g,'')).trim().slice(0,30)
  if(!subject||/^(?:它|他|她|我|你|这|那|啥|谁|个|了)$/.test(subject))return
  return {kind:'经历' as const,subject,body}
}

// Only explicit everyday explanations. Neither a guess nor the order of two
// actions is evidence that one caused the other.
const everyday=/^(?:下(?:了)?(?:大|小|暴)?(?:雨|雪)|天气(?:变|很|太)?(?:冷|热|好|差)|天(?:太|很)?(?:冷|热|晚)|太晚|太累|肚子饿|堵车|赶时间|放假|过节|店(?:里)?(?:打烊|关门)|排队太久|人太多|航班延误|错过末班车|比赛结束)(?:了)?$/
export function explanation(line:string){
  if(!/因为|所以/.test(line))return {event:line}
  const parts=line.split(/[，,] */)
  if(parts.length>4)return
  const at=parts[0].indexOf('因为')
  let event:string,reason:string
  if(at>=0){
    const lead=parts[0].slice(0,at)
    const cause=parts[0].slice(at+2).split('所以')
    if(cause.length>2)return
    reason=cause[0]
    const rest=cause.length===2?[cause[1],...parts.slice(1)]:parts.slice(1)
    event=lead+rest.join('，').replace(/^所以/,'')
  }else{
    const last=parts.pop()!
    if(!last.startsWith('因为'))return
    reason=last.slice(2)
    event=parts.join('，')
  }
  if(!everyday.test(reason)||!event)return
  if(/因为|所以/.test(event))return
  return {event,why:reason}
}

// Interpret the original note on demand. Never turn the storage timestamp
// into an event date or infer participants from the roster.
// A semicolon separates independently verified fragments. Do not assign a
// later companion to the first action or share one location across clauses.
export function eventClauses(body:string){
  return body.split('；').map((part,i)=>i?part.replace(/^(?:后来|然后|接着|之后|最后|紧接着|再后来)[，, ]*/,''):part)
}
export function eventFacts(body:string){
  const [first,...later]=body.split('；')
  const facts=singleFacts(first)
  if(!facts||!later.length)return facts
  return {...facts,next:[facts.next,...later].filter(Boolean).join('，')}
}
function singleFacts(body:string){
  const parts=explanation(body)
  if(!parts)return
  let rest=parts.event.replace(aside,'').replace(mood,'').trim()
  let time:string|undefined
  function takeTime(){
    const prefix=when.exec(rest)?.[0]
    if(!prefix)return
    time=prefix.replace(/[，, ]+$/,'')
    rest=rest.slice(prefix.length)
  }
  takeTime()
  const front=frontPlace.exec(rest)
  if(front)rest=rest.slice(front[0].length)
  let who=speaker.exec(rest)?.[0]
  if(!who)return
  rest=rest.slice(who.length).trimStart()
  takeTime()
  const companions=/^(?:和|跟|与)(?:鸭仔|蛤蟆子|师傅猫|你)(?:(?:还有|和|跟|、)(?:鸭仔|蛤蟆子|师傅猫))?/.exec(rest)?.[0]
  if(companions){
    who+=companions
    rest=rest.slice(companions.length)
  }
  for(let i=0;i<3;i++)rest=rest.replace(adverb,'')
  const at=place.exec(rest)
  let where=front?.[1]??(at&&!at[0].startsWith('从')?at[1]:undefined)
  if(at)rest=rest.slice(at[0].length)
  const [first,...more]=rest.split(/[，,] */)
  const stop=/^(?:去了?|到了?|去过|回到)([\p{Script=Han}A-Za-z0-9 ]{2,16}?)(?=吃|喝|玩|看|跑|打卡|拍|滑|逛|坐|爬|骑|练|合照|合影)/u.exec(first)
  if(!where&&stop&&!/了|过|然后|一起/.test(stop[1]))where=stop[1]
  const what=first.replace(/^一起/,'')
  const destination=/^(?:去了|到了|去过|到过|回到了)([\p{Script=Han}A-Za-z0-9 ]{2,16})$/u.exec(what)?.[1]
  if(!where&&destination&&!/了|然后|一起|的|吃|喝|拍|买|看|玩/.test(destination))where=destination
  return {who,time,where:where?.trim(),what,why:parts.why,
    next:more.filter(s=>/^(?:然后|后来|之后|接着|最后|结果|还|又)/.test(s)||action.test(s)).join('，')}
}
