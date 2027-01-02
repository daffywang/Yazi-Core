import {eventClauses,eventFacts} from './episode.ts'
import {feelings} from './feeling.ts'
import {themes} from './themes.ts'
import type {Companion} from './participants.ts'
import {isScene,type Life} from './lifetime.ts'

// Derived only from eligible facts. One sparse vector per episode, with
// weighted concepts and literal bigrams for names outside the vocabulary.
const vocabulary=themes.map(([id,t])=>[id,t.split(' ')] as const)
const concepts=[
  ['aquarium',/水族馆|海洋馆|海底隧道|海底世界|看鱼|海洋生物/],
  ['height',/通天阁|观景台|登塔|高塔|塔顶|俯瞰/],
  ['shrimp',/炸虾串|炸虾|串炸|炸串|裹粉的虾/],
  ['lap',/圈速|个人最好成绩|破纪录|刷圈|最快圈|跑圈|跑出新成绩/],
  ['portrait',/合照|合影|自拍|拍立得|同框|一起拍照/],
  ['repair',/修好|修复|缝好|手术台|补好|修理/],
  ['farewell',/送机|告别|道别|分离|离别|分别/],
  ['reunion',/重逢|团聚|重聚|再次见面|又见面/],
  ['milestone',/第一次|头一回|首次|初次/],
  ['holiday',/圣诞|平安夜|christmas|花环/],
  ['lost',/输了|落败|失利|没赢/],
  ['win',/冠军|夺冠|第一名|赢了|获胜/]
] as const
export const mood=(s:string)=>feelings.exec(s)?.[1]??''
const normalize=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[，,。！!？?～~\s]/g,'')
export function vector(text:string){
  const s=normalize(text)
  const v:Record<string,number>={}
  for(const [k,words] of vocabulary)if(words.some(w=>s.includes(w)))v['t:'+k]=5
  for(const [k,pattern] of concepts)if(pattern.test(s))v['c:'+k]=7
  const literal=s.replace(/师傅猫|蛤蟆子|鸭仔|咱们|我们|一起|那次|这次|昨天|今天|前天|刚才|之前|去了|吃了|玩了|看了|当时|还记得|想起|第一次|记得|类似|经历|以前|什么|回忆|那天|那件事|想去|想吃|想再/g,' ')
  for(const w of literal.match(/[\p{Script=Han}a-z0-9]+/gu)??[])
    for(let i=1;i<w.length;i++)v['w:'+w.slice(i-1,i+1)]=1
  return v
}
export const length=(v:Record<string,number>)=>Math.sqrt(Object.values(v).reduce((s,w)=>s+w*w,0))||1
const calendar=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Los_Angeles'})
export const recordDay=(at:number)=>calendar.format(at)
// Imported rows never enter the ordinary note tables. Apply this only to
// pre-authorized rows and keep scene labels (story versus lived event).
export function nearestScene(rows:Life[],q:string,roles:readonly Companion[]){
  const v=vector(q)
  let best=0,hit:Life|undefined
  for(const r of rows){
    if(!isScene(r)||!roles.every(name=>r.people.includes(name)))continue
    const doc=vector([r.title,r.location,r.event,...r.terms,...(r.cues??[])].join('，'))
    let sum=0
    for(const [word,w] of Object.entries(v))sum+=w*(doc[word]??0)
    const score=sum/length(doc)
    if(sum>=Math.min(2,Object.keys(v).length)&&score>best){hit=r;best=score}
  }
  return hit
}
export const dayQuery=/^(?:帮我|给我|鸭仔)?(?:回顾一下|回顾|看看|总结一下|总结|查看|我的)?(今天|昨天|前天|\d{4}-\d\d-\d\d)?(?:的)?(?:记忆日报|每日回忆|记忆小结|回忆小结|记忆摘要|回忆日记|今天记住了什么|你记下了什么|你记住了什么|我们聊了什么)$/
export const graph=/^(?:看看|查看|说说)?(?:我的|我们的|咱们的)?(?:关系图谱?|人物关系图谱?|同行图谱?|关系变化|同行记录)$/
export const emotional=/^(?:我|你还记得我|还记得我)?(?:哪次|什么时候|哪一次|上次|最近|那次|以前)(?:觉得|感到|最|特别|很|有点)?(开心|不开心|快乐|遗憾|失落|难过|伤心|紧张|害怕|感动|兴奋|舍不得|幸福|自豪|骄傲|委屈|沮丧|满足|失望|生气|高兴)(?:的事|的经历|的事情是什么|的事是什么|是什么时候)?$/
export const most=/^(?:你|我们|我)?(?:记得的|印象中|觉得)?(?:最难忘|印象最深|最重要|最值得记住)的?(?:是)?(?:哪件事|哪次经历|哪次|什么|经历|回忆|一件事)$/
export const similar=/^(?:找一找|找找|查找|找|说说|搜一下|回想一下|回想)?(?:和|跟|与)?(.{1,48}?)(?:相似|类似|有关|相关)的?(?:回忆|事情|往事|记忆|经历|故事)$|^(?:相似经历|联想回忆|查相似回忆|找相似经历|类似的经历)[：:]?(.{2,50})$|^(.{2,40})(?:让你|会让你|你会)想起(?:什么|哪次|哪件事|哪些事|哪段回忆)$/

export function reviewDate(day:string|undefined,now:number){
  const today=recordDay(now)
  return day?.includes('-')?day:recordDay(Date.parse(today+'T12:00:00-08:00')-
      (day==='昨天'?1:day==='前天'?2:0)*86400000)
}
export function importance(body:string,shared:boolean){
  return 1+(mood(body)?2:0)+(/第一次|终于|难忘|纪念日|生日|夺冠|刷新|破纪录|毕业/.test(body)?3:0)+(shared?2:0)
}

// Preserve numbers, word boundaries, names, and intervening punctuation.
export const retelling=(body:string)=>body.normalize('NFKC').trim().replace(/[。!?~]+$/,'').replace(/\s+/g,' ')

// Only summarize the visible highlights. Named places and feelings must
// belong to qualifying first-person episodes, not inferred from the topic.
export function daySummary(rows:{body:string}[]){
  const places=new Set<string>(),feel=new Set<string>()
  for(const {body} of rows){
    for(const part of eventClauses(body)){
      const where=eventFacts(part)?.where
      if(where)places.add(where)
    }
    const value=mood(body)
    if(value)feel.add(value)
  }
  const labels=[]
  if(places.size)labels.push('聊到的地方有'+[...places].slice(0,3).join('、'))
  if(feel.size)labels.push('你提到的感受有'+[...feel].join('、'))
  return labels.length?labels.join('，')+'。\n':''
}
