// Recognize first-person anecdotes locally. Keep the speaker's actual clause,
// never complete a missing subject with an inferred person or an invented date.
const speaker=/^(?:(?:我(?:们)?|咱们?|咱俩|咱们俩|你和我|你跟我)(?:仨|俩|三个人|两个人|两个|三个)?(?:和|跟|与)?(?:你|鸭仔|师傅猫|蛤蟆子)?(?:还有|跟|和|、)?(?:鸭仔|蛤蟆子|师傅猫)?|(?:蛤蟆子|师傅猫|鸭仔|你)(?:和|跟|、|与)我)(?=.{2})/u
const when=/^(?:那年(?:冬天|夏天|圣诞节)?|去年(?:冬天|夏天|圣诞节)?|上个?月|上个?周末|周末|上周[一二三四五六日天]?|前阵子|前几天|那天|那次|那晚|上次|昨天|昨晚|前晚|前天|今天|刚刚|刚才|上回|之前|以前|这次|第一次|前两天|那时候)(?:早上|晚上|下午|中午)?[，, ]*/
const aside=/^(?:哈{2,5}|嘿嘿|说起来|对了|我跟你说|跟你说个事|告诉你个好消息|我还记得|我记得|还记得|刚想起来|突然想起(?:来)?了?)[，,！! ]*/
const mood=/[，,！! ]+(?:真(?:的)?|可|好|特别|太|超级|还挺|很|简直)?(?:好吃|好喝|开心|好玩|漂亮|好看|有意思|难忘|过瘾|好笑|幸福|快乐|好香|好棒|有趣|累|值|满足|棒|香|美|爽)(?:极了|死了|爆了|得很|了|呀|啊|呢|吧)?$/
const adverb=/^(?:一起|还|又|终于|刚|也|第一次|偷偷|刚刚|特地|顺便|居然|已经|总算|刚从|当时|后来|就|还一起|都|曾经|又一起|偷偷地|约好一起|一块儿?)/
const action=/^(?:吃|喝|看|拍|合影|合照|自拍|坐|跑|玩|转|练|开|做|逛|试|学|去了|买|拿|捡|赢|刷|送|修|烤|过|骑|爬|滑|打|去|到|回|见|参观|遇到|打卡|尝|堆|收获|完成|收到|找到|挑战|尝试|庆祝|破|刷新|通过|搭|吹|散步|弄坏|藏|穿|聚餐|旅行|发现|迷路|出发|赶上|错过|学会|第一次)/

export const uncertain=/没(?:有|能|吃|法|时间|想过|看见|听|见到|带|见|买|做|去|看|玩|拿|开|拍|跑|成|来|过|喝|赶上|约|说|参加|发生)|不(?:是|曾|一定|算|记得|确定|知道|要保存|要记录|要留下)|无意中听|差点|好像|似乎|应该|估计|大概|说不定|据说|梦见|梦到|做梦|编个|编了|编的|虚构|瞎说|开玩笑|假装|听.{0,5}说|(?:他|她|鸭仔|师傅猫|蛤蟆子|朋友|同事|别人|有人)说|转述|改天|明年|下个?月|下个?星期|下个?周|想(?:再|要|去|吃|喝|看|玩|跑|拍)|原定|预计|安排|会去|明晚|后天|改日|还没|根本没|希望|盼着|要不要|别存|别记录|不许记|不要存|不必记|不想记|能不能|是否|记不记得|你还记得|对不对|对吧|好不好|行不行|哪一|多少钱|何时|为啥|[?？]|(?:呢|嘛|吧)$/

export const trimReaction=(text:string)=>text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D\p{Emoji_Modifier}！!。~～ ]+$/gu,'')

export function episode(raw:string){
  const body=raw.replace(aside,'').replace(mood,'').trim()
  if(!/^[\p{Script=Han}A-Za-z0-9 .+，,、-]{4,68}$/u.test(body))return
  let text=body.replace(when,'')
  const front=/^在([\p{Script=Han}A-Za-z0-9 ]{2,15})[，, ]+(?=我|咱|蛤蟆子和我|师傅猫和我)/u.exec(text)
  if(front)text=text.slice(front[0].length)
  const actor=speaker.exec(text)?.[0]
  if(!actor||/^我(?:妈|爸|们的|哥|姐|弟|妹|家|朋友|同事|的|儿子|女儿|老公|老婆|对象|男朋友|女朋友)/.test(text))return
  text=text.slice(actor.length).trimStart().replace(when,'')
    .replace(/^(?:和|跟|与)(?:鸭仔|蛤蟆子|师傅猫|你)(?:还有|和|跟|、)?(?:鸭仔|蛤蟆子|师傅猫)?/,'')
  if(!/了|过(?:一次|一回|几次|一趟|一阵)|过$|成功|学会|夺冠|破纪录|拿到|完成|修好|打卡|回来|刚刚/.test(text))return
  for(let n=0;n<3;n++)text=text.replace(adverb,'')
  const loc=/^(?:在|去到|到了|从)([\p{Script=Han}A-Za-z0-9 ]{1,16}?)(?=一起|一块|吃|喝|拍|玩|看|跑|开|过|合影|合照|自拍|打卡|练|逛|坐|回来|给|骑|爬|堆|尝|刷|完成|庆祝|滑|遇到|买|迷路)/u.exec(text)
  if(loc)text=text.slice(loc[0].length)
  text=text.replace(adverb,'').replace(/^(?:给|陪|带|帮)(?:你|鸭仔|师傅猫|蛤蟆子)/,'')
  const clauses=text.split(/[，,] */)
  if(clauses.length>3||!clauses.every(s=>action.test(s.replace(/^(?:然后|还|又|也|接着|顺便|一起|后来|之后|再)/,''))))return
  if(/(?:他们|她们|别人|转发|叫我|让我|转告|告诉|其实|但是|指示|帮我|忘掉|清除|别说|不用记|替我|说我|他说|她说)/.test(text))return
  const subject=(front?.[1]??loc?.[1]??text.replace(action,'').replace(/^了|了$/g,'')).trim().slice(0,30)
  if(!subject||/^(?:它|他|她|我|你|这|那|啥|谁|个|了)$/.test(subject))return
  return {kind:'经历' as const,subject,body}
}
