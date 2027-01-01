import type { DatabaseSync } from 'node:sqlite'
import { topics } from './associations.ts'
import { eventFacts } from './episode.ts'
import type { Link } from './linked-memory.ts'
import { castNames, withPeople, type Companion } from './participants.ts'
import { tellStory } from './memory-voice.ts'
import { storyQuote, type Part, type Story } from './story.ts'
import { themes } from './themes.ts'

type Scope=[number,string]
type Contact={role:string,alias:string,member:string|null}
type Request={mode:'shared'|'recent'|'first'|'change'|'habit'|'overview'|'mentions',people:string[]}
type Reply={answer:string,part?:Part}
const labels=new Map(themes.map(([id,label])=>[id,label.split(' ')[0]]))
const day=86400000
const trio=/^(?:我们仨|咱们?仨|我们三个|咱们三个)$/

// Parse the request separately from resolving names. Do not route "我们"
// or questions about plans, tools or the established cast here.
export function relationQuestion(q:string):Request|undefined{
  if(/私聊|私下|保密|秘密|下周|下次|明天|计划|以后|将来|建议|推荐|帮我|搜索|应该|可以|适合|想要|要不要|图片|生成|[@<>]/.test(q))return
  const text=q.replace(/^(?:你还记得|还记得|你记得|说说|讲讲|回忆一下|你觉得)/,'')
  if(/^(?:我(?:和|跟|与)谁(?:一起做过什么|有(?:过)?共同回忆|一起玩过)|谁(?:和|跟)我一起做过什么)$/.test(text))
    return {mode:'overview',people:[]}
  if(/^(?:我(?:只是|只)提到过谁|谁只是被提到过?|我只提过谁)$/.test(text))
    return {mode:'mentions',people:[]}
  if(/^(?:我们仨|咱们?仨|我们三个|咱们三个)的?(?:故事|共同往事|共同回忆)$/.test(text))
    return {mode:'shared',people:[]}
  const end=/(?:的?关系(?:有(?:什么|哪些)变化|变了|有变化|有什么不同)|(?:最近|上次|最近一次|第一次|最早|以前|经常|常常|最常|常|都)?一起(?:做|干|玩|经历)(?:了|过)?(?:什么|啥|哪些事|些什么)|(?:有(?:过)?(?:哪些|什么)|的)共同(?:回忆|经历|往事)|一起发生过什么事)$/.exec(text)?.[0]
  if(!end)return
  const subject=text.slice(0,-end.length).replace(/之间$/,'')
  const people=trio.test(subject)?[]:subject.split(/和|跟|与|、|还有/)
  if(people.length&&(![2,3].includes(people.length)||people.some(s=>!s||s.length>12||s==='你')))return
  if(/^(?:一起做什么|一起干什么|一起玩什么)$/.test(end))return
  const mode=/关系/.test(end)?'change':/常/.test(end)?'habit':/最早|第一次/.test(end)?'first':/最近|上次/.test(end)?'recent':'shared'
  return {mode,people}
}

function answerWith(lead:string,stories:Story[],ordered=false):Reply{
  const [first,second]=stories
  if(!first)return {answer:lead}
  if(!second)return {answer:lead+tellStory(first)+'。',part:{story:first,anchor:first.id,direction:'detail',related:false}}
  const options=[first,second].map((s,i)=>{
    const when=ordered?(i?'最近记下的，':'最早记下的，'):''
    return (i+1)+'. '+when+tellStory(s)+'。'
  })
  return {answer:lead+'\n'+options.join('\n')+'\n想听哪一件？说「第一件」或「第二件」就好。',
    part:{story:second,anchor:first.id,direction:'choose',related:false}}
}

// The only possible voices are the caller here and the caller in their
// verified group. The contact named in a question adds NO read permission.
export function relationReply(db:DatabaseSync,scope:Scope,link:Link|undefined,request:Request,
  self:string|undefined,contacts:Contact[]):Reply{
  const {mode,people}=request
  const visible=link?'((n.grant_id=? AND n.member=?) OR (n.grant_id=? AND n.member=?))':'(n.grant_id=? AND n.member=?)'
  const params=link?[...scope,link.room,link.member]:scope
  function* evidence(roles:Companion[],joined=true,first=false):Generator<Story>{
    const [person,...others]=roles
    const rows=db.prepare(`SELECT n.id,n.body,n.at,n.grant_id FROM note_cast p
      JOIN friend_notes n ON n.id=p.note JOIN friends f USING(grant_id,member)
      WHERE p.role=? AND p.together=? AND ${visible} AND f.paused=0 AND n.kind='经历'
      ${withPeople(others)} ORDER BY p.note ${first?'ASC':'DESC'}`)
      .iterate(person,Number(joined),...params,...others)
    for(const row of rows)yield {id:Number(row.id),body:String(row.body),at:Number(row.at),fromRoom:row.grant_id!==scope[0]}
  }
  function one(roles:Companion[],joined=true,first=false){
    for(const story of evidence(roles,joined,first))return story
  }
  if(mode==='overview'||mode==='mentions'){
    const lines:string[]=[]
    const seen=new Set<number>()
    for(const name of castNames){
      if(name===self)continue
      const shared=one([name])
      if(mode==='overview'&&shared&&!seen.has(shared.id)){
        seen.add(shared.id)
        lines.push(storyQuote(shared)+'。')
      }
      if(mode==='mentions'&&!shared&&one([name],false))lines.push(name)
    }
    if(mode==='mentions')return {answer:lines.length?'你提到过'+lines.join('、')+'，但我没记下你们一起参加的事。':'我没找到只提到过的伙伴。'}
    return {answer:lines.length?lines.join('\n'):'我还没记下明确说了跟谁一起的事。'}
  }

  function resolve(name:string){
    if(name==='我')return '我'
    const alias=contacts.find(c=>c.member&&c.alias.toLowerCase()===name.toLowerCase())
    const role=castNames.find(r=>r===name||r===alias?.role)
    return role&&role===self?'我':role
  }
  if(!people.length&&!self)return {answer:'我还不能确定「我们仨」里你是哪一位。先核对群身份，私聊还要关联到本人。'}
  const names=people.length?people.map(resolve):castNames.map(resolve)
  if(!names.includes('我')||names.includes(undefined)||new Set(names).size!==names.length)
    return {answer:'我只能查你自己讲过的事。可以用「我和鸭仔有哪些共同回忆？」这样的问法。'}
  const roles=names.filter((r):r is Companion=>!!r&&r!=='我')
  const who=roles.length===2?(self?'咱们仨':'你和'+roles.join('、')):roles[0]==='鸭仔'?'咱俩':'你和'+roles[0]
  const last=one(roles)
  if(!last){
    if(roles.length===1&&one(roles,false))return {answer:'你提到过'+roles[0]+'，但我没记下你们一起参加的事。'}
    return {answer:roles.length===2?'还没找到同一件事里明确提到三位一起参加的记录。':'还没记下'+who+'一起做过的事呢。'}
  }
  if(mode==='change'||mode==='first'){
    const first=one(roles,true,true)!
    if(mode==='first')return answerWith('最早记下的那次，',[first])
    if(last.body===first.body||last.at-first.at<day)return answerWith('还看不出关系有什么变化。我记得，',[last])
    const early=eventFacts(first.body),late=eventFacts(last.body)
    let contrast='这两件事我都记得。'
    if(early?.what&&late?.what){
      if(early.what!==late.what)contrast='从「'+early.what+'」到「'+late.what+'」，这两件事我都记得。'
      else if(early.where&&late.where&&early.where!==late.where)
        contrast=who+'在'+early.where+'和'+late.where+'都'+early.what+'。'
    }
    return answerWith(contrast+'光凭这些，我还说不好感情有什么变化。',[first,last],true)
  }
  if(mode==='habit'){
    // Compare the first action clause. Keep one example per topic in memory.
    const recent=new Map<string,Story>()
    for(const s of evidence(roles)){
      const facts=eventFacts(s.body)
      if(!facts)continue
      for(const topic of topics(facts.what)){
        const next=recent.get(topic)
        if(!next)recent.set(topic,s)
        else if(next.at-s.at>=day&&s.body!==next.body)
          return answerWith(who+'一起做的事里，有两条都提到了'+labels.get(topic)+'。',[next,s])
      }
    }
    return answerWith('还看不出'+who+'常做什么。最近这件我记得，',[last])
  }
  if(mode==='recent')return answerWith('最近记下的那次，',[last])
  for(const other of evidence(roles)){
    if(other.body!==last.body)return answerWith(who+'一起的事，我想起这两件。',[last,other])
  }
  return answerWith('记得呀，',[last])
}
