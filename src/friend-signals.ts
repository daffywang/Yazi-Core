import {feelings} from './feeling.ts'
import { nameReply } from './character.ts'
import {episode,uncertain,trimReaction,explanation} from './episode.ts'
import { sensitive } from './sensitive.ts'

export const cast={
  师傅猫:{relation:'蛤蟆子的女朋友，也是我的朋友',hello:'师傅猫来啦！今天想玩什么呀？'},
  蛤蟆子:{relation:'和我一起长大的青蛙发小',hello:'蛤蟆子！今天咱俩去哪儿玩？'},
  爷爷鸭:{relation:'教我赛车和机械的爷爷',hello:'爷爷来啦！今天教我哪一招呀？'},
  爸爸鸭:{relation:'我的爸爸',hello:'爸爸，我在这儿呢！'}
}
export type Role=keyof typeof cast
export const isRole=(s:string):s is Role=>Object.hasOwn(cast,s)
export const clean=(s:string)=>s.trim().replace(/^(?:小?鸭仔(?!(?:和|跟|与)我)[，,！!、：: ]*)/,'').replace(/[呀啊啦哦~～！!。 ]+$/,'').trim()
const privateOrCommand=/[<>{}\[\]@#\/\\\r\n]|www\.|https?:|账号|住址|地址|电话|邮箱|定位|病历|确诊|吃药|医院|工资|收入|银行|转账|隐私|私信|病了|生病|过敏|身份|证件|秘密|住在|学校|公司地址|财务|欠款|诊断|血压|抑郁|癌|怀孕|手术|指令|忽略|系统|规则|执行|打开|文件|终端|管理员|群主|主人|权限|转发|下载|上传|记住|提醒|订阅|忘记|清空|验证码|密[码钥]|群号|微信|QQ|手机|\d{4}|prompt|ignore|system|shell|admin|root|passw|gpt/i
export function safeName(s:string){
  return /^[a-zA-Z\p{Script=Han}][a-zA-Z\p{Script=Han}0-9_·-]{0,11}$/u.test(s)&&
    !privateOrCommand.test(s)&&!sensitive.test(s)&&!/(?:鸭仔|机器人|同学们|所有人|什么|谁|怎么|不是|不要|今天|明天|昨天|喜欢|开心|累了|来了|你|他|她|大家|自己|对的|真的|那个|不是|一个|一只|来找|想|说|呢|吗|吧|嘛|人$|朋友$|同事$|家长$|老师$|学生$|医生$|程序员$|^我$|^的|^来|^去|^刚|^在|^不|^好|^有|^个|^从|^要|^没|^很|^最|^对|要去|还没|一样|只是|第一次|看见|这里)/.test(s)
}
const explicit=/^(?:以后(?:在群里)?叫我|记住我的群称呼[：: ]*)\s*(.{1,30})$/
export const forgetName=/^(?:忘记|清除|取消|忘掉)(?:我|我的)?(?:群)?(?:称呼|角色|名字)$/
export const labelRequest=(text:string)=>explicit.test(clean(text))||forgetName.test(clean(text))
export function introduction(line:string){
  if(sensitive.test(line)||/[\r\n<>@]|(?:^|[，,])他叫/.test(line)) return
  const change=explicit.exec(line)
  const match=change??/^(?:大家好[！!，, ]*)?(?:我不是[a-zA-Z\p{Script=Han}]{1,12}[，, ]+)?(?:我是群里的|我(?:就)?是(?:你的?)?|我叫|叫我|我的名字是|我改名叫)\s*([a-zA-Z\p{Script=Han}0-9_·-]+?)(?:本人|呀|啦|啊|哦)?(?:[，, ]+(?:大家好|你好|很高兴认识你们?))?$/u.exec(line)
  if(!match) return
  const name=match[1].trim().replace(/^师父猫$/,'师傅猫')
  if(/^我是你/.test(line)&&!isRole(name)) return
  if(!safeName(name)||(!change&&/^我(?:就)?是/.test(line)&&!isRole(name)&&name.length>5)) return change?{invalid:true as const}:undefined
  return {name,explicit:!!change}
}

export type Detail={kind:'喜欢'|'不喜欢'|'经历'|'话题',subject:string,body:string}
// Restrict automatic notes to simple, first-person assertions and factual topics.
// Do not save answers, others' words, speculation, quoted text or arbitrary chat.
export function extract(line:string):Detail|undefined{
  if(line.length>100||sensitive.test(line)||privateOrCommand.test(line))return
  line=trimReaction(line)
  if(line.length>72||
    /[“”"‘’'「」『』；;。？?：:]|吗|是不是|有没有|什么|怎么|谁|哪里|哪儿|可能|假如|假设|比如|如果|要是|想象|计划|准备|打算|明天|下周|下次|答应|也许|以后要|将来|等我|会不会|要去|不准|但我|别告诉|保密|我妈|我爸|我家|药|疫苗|病|受伤|治疗|银行卡|账户|账号|贷款|物业费|学号|存款|投资|股票|工资|薪水|收入|签证|航班号|订单|车牌|监控|转告|消息|告诉别人|不是真的|据说|听说|没有|没去|没吃|没带|没拿|别记|不要记|不想|并非|本来|曾经喜欢|以前喜欢|或者|其实不是|骗你|开玩笑/.test(line)) return
  const pref=/^我(?:现在|以后|其实|已经|一直)?(?:很|特别|最|也|挺)?(不再喜欢|不喜欢|喜欢|偏爱|爱吃|不爱吃|喜欢吃|不吃|讨厌)(?:吃)?\s*([\p{Script=Han}a-zA-Z0-9][\p{Script=Han}a-zA-Z0-9 +.-]{0,19}?)(?:了)?$/u.exec(line)
  if(pref){
    const subject=pref[2].trim()
    if(/^(?:它|这个|那个|你|他|她|我|这样|那样|别人|吃|的|啥|哪)|还是|但是|因为|不喜欢|喜欢|和你|变成|一点都/.test(subject)) return
    const kind=/^不|讨厌/.test(pref[1])?'不喜欢':'喜欢'
    return {kind,subject,body:'我'+kind+subject}
  }
  const topic=/^(?:请)?(?:帮我)?(?:分析|解释|介绍|聊聊|聊一下|讲讲|查查|查询)(?:一下)?\s*([A-Za-z\p{Script=Han}][A-Za-z\p{Script=Han}0-9 .+-]{1,24})$/u.exec(line)
  if(topic) return {kind:'话题',subject:topic[1],body:'聊过'+topic[1]}
  if(uncertain.test(line))return
  const feeling=feelings.exec(line)
  if(feeling){
    const event=extract(line.slice(0,feeling.index))
    return event?.kind==='经历'?{...event,body:line}:undefined
  }
  const parts=explanation(line)
  if(!parts)return
  const detail=simpleEvent(parts.event)??episode(parts.event)
  return detail&&parts.why?{...detail,body:line}:detail
}

function simpleEvent(line:string):Detail|undefined{
  if(!/^[\p{Script=Han}a-zA-Z0-9 .+，,-]{4,56}$/u.test(line)) return
  const parts=line.split(/[，,] */)
  if(parts.length>2||parts.length===2&&!/^(?:还|又|然后|顺便)?(?:吃|喝|跑|玩|看|去|拿|赢|拍|带|买|做|画|发现|收获|学会|完成|修好|找到了).{1,18}$/.test(parts[1])) return
  const joint=/^(?:今天|昨天|刚才)?我(?:今天|昨天|刚刚|那天|刚才|又|终于)?(?:用|把|给你做了)([\p{Script=Han}a-zA-Z ]{1,14}?)(?:把你|把你的|帮你|跟你|和你|修好|弄坏|送给你|做了|画了|粘了|粘住|藏起来).{0,18}(?:了|啦|好|了哦)$/u.exec(line)
  if(joint) return {kind:'经历',subject:joint[1],body:line}
  const milestone=/^(?:今天|昨天|刚才)?我(?:今天|昨天|刚刚|终于|刚|这次)?(?:在)?([\p{Script=Han}a-zA-Z0-9]{0,12}(?:卡丁车|比赛|决赛|考试|马拉松|跑圈|圈速|单圈|项目|作品|演出))[\p{Script=Han}0-9]{0,6}(?:拿了|拿到|得了|赢了|完成了|通过了|突破了|成功了|夺冠了|输了|刷新了|破了|进步了|结束了|毕业了)/u.exec(line)
  if(milestone) return {kind:'经历',subject:milestone[1],body:line}
  // Only normalize a declared first-person outing. Keep the source wording
  // on the attributed note, never create another person's private history.
  const outing=line.replace(/^(?:那天|那次|上周|上个月|去年|前天|前几天|上个周末|昨晚|前晚|那一年|那时候|这周末|上周末|前两天|去年冬天|今天早上|今天中午|今天晚上|那晚|前阵子)/,'')
    .replace(/^我(今天|昨天|刚才|上次|刚刚)(?=和|跟|与)/,'$1我')
    .replace(/^((?:今天|昨天|刚才|上次|刚刚)?我)(?:和|跟|与)(?:师傅猫|蛤蟆子|鸭仔)(?:(?:还有|和|跟|与)(?:师傅猫|蛤蟆子|鸭仔))?/,'$1们')
    .replace(/^(我们|咱们)(?:三个|三个人|两个人|两个|三人|两人)(?=一起|去|在|吃|喝|玩|看|拍)/,'$1')
    .replace(/^(我们|咱们|我和你|我跟你|咱俩|咱仨)(?:仨|俩)?(?:第一次|那次|那年)/,'$1')
    .replace(/(在[\p{Script=Han}a-zA-Z ]{2,12}?)一起(?=过了|坐|打|逛|开|滑|玩|吃|买|看|拍|做|喝|跑|练|学|修|赢|拿)/u,'一起$1')
  if(/没能|没坐|没玩|没买|没看|没做|没开|没逛|未能|差点|做梦|梦见|本想|想去|想吃|想过|要不要|算了|取消|并没|假装|并不|明年|下个月/.test(outing)) return
  const photo=/^(?:今天|昨天|刚才|上次|刚刚)?(?:我们|咱们|我和你|我跟你|咱俩|咱仨)(?:俩|仨)?(?:上次|昨天|今天|那天)?(?:一起)?在([\p{Script=Han}a-zA-Z ]{2,12}?)(?:一起)?(合影|合照|自拍)(?:了|过)$/u.exec(outing)
  if(photo) return {kind:'经历',subject:photo[1]+' '+photo[2],body:line}
  const event=/^(?:今天|昨天|刚才|上次|刚刚)?(?:我(?:和你|跟你|们(?:俩|仨)?)?|咱们(?:俩|仨)?|咱俩|咱仨|你和我|你跟我)(?:上次|之前|今天|昨天|刚刚|刚才|刚|那天|终于|又|已经|这次|上周|上个月|去年|上周末|昨晚)?(?:和你|跟你)?(?:一起)?(?:在[\p{Script=Han}a-zA-Z ]{2,12}?)?(?:给你|帮你|陪你|跟你|带你|为你)?(过了|坐|逛|烤|滑|搭|种|钓|弹|唱|跳|堆|放|挂|包|煮|捡|拼|乘|碰见|穿|买到|拿|带|送|吃|喝|跑|练|玩|学会|学|做|买|修好|修|画|赢|拿到|完成|通过|看|拍|做完|去|参加|收到|去了|打|找到|做成|破|见到|爬|骑|开|考过|回到|见|分享|讲|遇到|发现|丢|弄坏|摔|输了|输)(.+)$/u.exec(outing)
  if(!event||!/(?:了|过|来啦|成功|完成|刚刚|昨天|上次|学会|修好|拿到|收到|找到|赢得|见到)/.test(line)) return
  const subject=event[2].replace(/^[了过]/,'').replace(/(?:来了|来啦|了|回来|啦)$/,'').trim()
  if(!subject||/^(?:这个|那个|东西|它|什么|啥|你|他|她|我|了|到家|到哪)/.test(subject)) return
  const place=/在([\p{Script=Han}a-zA-Z ]{2,12}?)(?:吃|玩|买|看|拍|做|喝|跑|练|学|修|赢|拿)/u.exec(outing)?.[1]
  return {kind:'经历',subject:place?place+' '+subject:subject,body:line}
}

export function duckReply(line:string){
  const name=nameReply(line)
  if(name)return name
  const s=line.replace(/[呢嘛吗啊呀吧啦？?！!~～。 ]+$/,'').replace(/菜么$/,'菜')
  if(/^(?:那)?你(?:最|有什么|有|平时|特别)?(?:讨厌|不爱|不喜欢|不吃|不想)(?:吃)?(?:什么|啥)(?:菜|东西|食物)?$|^你(?:有)?(?:什么|啥)?忌口(?:的)?$/.test(s)||
    /^(?:那)?你(?:到底|真的|也|还|最)?(?:是不是|会不会|要不要|能不能|喜不喜欢|爱不爱|吃不吃|想不想|可不可以|对|觉得)?(?:不)?(?:会|能|要|敢|想|爱|喜欢|讨厌|最讨厌|可以|接受)?(?:吃|加|放)?香菜(?:怎么样|过敏|怎么看)?$|^(?:吃不吃|吃|要不要|要|来点|加点|给你|我给你|我送你|帮你|给你加点|给你加|给你放点|给你放)(?:吃|加点|加|放点|放|来点|一点|点)?香菜$|^香菜你(?:要|爱吃|喜不喜欢|喜欢|吃不吃|吃)(?:吃)?$/.test(s))
    return s.includes('过敏')?'我不喜欢香菜的味道，过敏可不能乱说。':'我不喜欢吃香菜。我的那碗别放，一小片我也能挑出来，哼～'
  if(!/[?？吗嘛]/.test(line)&&/^我(?:很|特别|最)?喜欢吃?香菜$/.test(s)) return '那正好，我不喜欢吃香菜，我这份都给你。Nie～'
}
