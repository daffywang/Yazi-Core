import type { DatabaseSync } from 'node:sqlite'
import { topics } from './associations.ts'
import { storyQuote, type Story } from './story.ts'
import { themes } from './themes.ts'
import type { Link } from './linked-memory.ts'

type Scope=[number,string]
const names=new Map(themes.map(([id,label])=>[id,label.split(' ')[0]]))
const day=86400000
export const bondQuestion=/^(?:你觉得|你看|你说)?(?:(?:咱们|我们俩?|咱俩|我跟你|你跟我|我和你|你和我)(?:是)?(?:怎么(?:慢慢|渐渐)?熟起来的|怎么变熟的|变熟了|越来越熟了|最近(?:常|总|经常|老)(?:在)?聊(?:些什么|什么|啥)|最近和以前有什么(?:变化|不同))|我(?:最近|现在)?(?:和|跟|比)以前(?:相比)?有什么(?:变化|不同|不一样))$/

// Use the bounded ends of the speaker's own archive, not a stored judgement.
// A topic must recur in distinct stories at least a day apart.
function recurring(stories:Story[]){
  const groups=new Map<string,Story[]>()
  for(const story of stories)for(const id of topics(story.body)){
    const group=groups.get(id)??[]
    if(!group.some(s=>s.body===story.body||Math.abs(s.at-story.at)<day))group.push(story)
    groups.set(id,group)
  }
  return [...groups].filter(([,group])=>group.length>=2).sort((a,b)=>b[1].length-a[1].length)
}
export function bondReply(db:DatabaseSync,scope:Scope,link:Link|undefined,q:string,role?:string){
  const voices:Scope[]=link?[scope,[link.room,link.member]]:[scope]
  const stories=new Map<number,Story>()
  for(const [grant,member] of voices)for(const order of ['ASC','DESC']){
    const rows=db.prepare(`SELECT n.id,n.body,n.at FROM friend_notes n JOIN friends f USING(grant_id,member)
      WHERE n.grant_id=? AND n.member=? AND n.kind='经历' AND f.paused=0
      ORDER BY n.id ${order} LIMIT 3`).all(grant,member)
    for(const r of rows)stories.set(Number(r.id),{id:Number(r.id),body:String(r.body),at:Number(r.at),fromRoom:grant!==scope[0]})
  }
  const all=[...stories.values()].sort((a,b)=>a.id-b.id)
  const first=all[0],last=all.at(-1)
  const intro=role==='蛤蟆子'?'蛤蟆子，你可是我的发小呀！':role==='师傅猫'?'师傅猫，你一直是我的好朋友呀！':''
  if(!first||!last)return intro+'我还没记下你跟我讲过的事，等你慢慢讲给我听吧。'
  const split=Math.floor(all.length/2)
  const recent=all.slice(-(/聊/.test(q)?3:Math.max(1,split))).reverse()
  const current=recurring(recent)[0]
  if(/聊/.test(q))return current?'最近你跟我聊了好几次'+names.get(current[0])+'。'+storyQuote(current[1][0])+'。':
    '最近一次，'+storyQuote(last)+'。还看不出咱俩常聊什么。'
  const before=recurring(all.slice(0,split)).find(([id])=>!recent.some(s=>topics(s.body).includes(id)))
  const shift=before&&current&&recent.every(s=>s.at>=before[1].at(-1)!.at)&&
    !all.slice(0,split).some(s=>topics(s.body).includes(current[0]))
  if(shift)return intro+'以前你常跟我聊'+names.get(before[0])+'，最近倒是几次都聊到了'+names.get(current[0])+'。'+
    storyQuote(before[1][0])+'，后来'+storyQuote(current[1][0])+'。你自己也有这种感觉吗？'
  if(first.body===last.body||last.at-first.at<day)
    return intro+'我记得'+storyQuote(first)+'。再多聊些日子，我才能看出有什么变化。'
  const example='最早记下的是'+storyQuote(first)+'。后来，'+storyQuote(last)+'。'
  return intro+example+(/熟/.test(q)?'就是这样，一次听你讲一点，慢慢就熟起来啦，Nie～':'光凭这些，我还说不好你变了多少。')
}

export function followThrough(line:string,body:string,turn=0){
  const mentions=(pattern:RegExp)=>pattern.test(line)&&pattern.test(body)
  if(mentions(/卡丁车|赛车|赛道|刷圈|圈速|跑圈|过弯|练车/))return turn%2?'光听你说我都想戴头盔了。这回打算冲圈速吗？':'这次想刷个新圈速，还是单纯去过过瘾？'
  if(mentions(/火锅|涮肉|涮锅|锅底|打边炉/))return turn%2?'我那碗留给我自己调，香菜归你管，哼～':'这回想涮点什么？我那碗可别放香菜呀，Nie～'
  if(mentions(/合影|合照|自拍|拍照|拍立得/))return turn%2?'这次拍照我可得把头顶那撮毛理好。':'这次想复刻上回的姿势，还是换个新花样？'
}
