import { tellStory } from './memory-voice.ts'
import { trioCue, trioPartners, withPeople } from './participants.ts'
import type { DatabaseSync } from 'node:sqlite'
import { eventFacts } from './episode.ts'
import type { Link } from './linked-memory.ts'
import { latestPointer, storyFocus, type Part, type Story } from './story.ts'

type Field='source'|'correct'|'who'|'where'|'time'|'what'|'why'|'next'|'summary'
type Scope=[number,string]
type Request={field:Field,present?:string,trio?:boolean,choice?:1|2,person?:string,place?:string,activity?:string,verb?:string,order?:'first'|'last',room:boolean,implicit:boolean,shared:boolean,atPlace:boolean}
const questions:[Field,RegExp][]=[
  ['next',/(?:后来|接着|最后|之后)(?:又|还)?(?:做了什么|干了什么|去了哪里|怎么样了?|发生了什么)$|结果(?:是什么|怎么样了?)?$/],
  ['who',/(?:是)?谁(?:和|跟|陪)我(?:一起)?(?:去|来|吃|看|玩)?(?:的|了)?$|(?:是)?(?:和|跟|同|与)谁(?:一起|一块儿?)?(?:去|来|吃|玩|拍|看|做)?(?:的|了)?$|(?:还)?(?:都)?有谁(?:在场|一起|去了)?$|谁(?:在场|也去了|陪我去的)$/],
  ['time',/(?:是|在)?(?:什么时候|哪一天|哪天|几月几号|几月几日)(?:去|发生|拍|吃)?(?:的)?$/],
  ['where',/(?:是)?(?:在|去|去了|到|到了)(?:哪儿|哪里|哪|什么地方)(?:吃|拍|玩|发生)?(?:的|了)?$|地点是哪里$/],
  ['why',/(?:是)?(?:为什么|为啥)(?:会|要|才)?(?:去|去那儿|去那里|这么做|这样做|这么选|改去)?(?:的|了)?$|(?:什么原因|原因是什么)$/],
  ['what',/(?:做|干|发生|吃|喝|看|拍|玩)了?(?:什么|啥)$/]
]

// Narrow intent: do not turn ordinary questions about people, plans or
// locations into lookups. Require an episode cue or a live conversation.
export function eventQuestion(q:string):Request|undefined{
  if(q.length>64||/私下|私聊|保密|别人|他们|你们|听说|转述|秘密|下次|明天|计划|帮我查|搜索|图片|生成|推荐|价格|[@<>]/.test(q))return
  const source=/^(?:我(?:当时|那时|那天|那次|原来)(?:是?怎么说的|说了什么)|我(?:当时|那次)?的原话(?:是什么)?|(?:这段回忆|这条记忆|那次|当时)的?原话(?:是什么)?|(?:给我)?看(?:看)?原话|原话|这件事你是?怎么知道的|这段回忆从哪来的|这条记忆的来源|哪条记忆)$/.test(q)
  const correct=/^(?:(?:这件事|这条|这段回忆|这条记忆)你?记错了|你记错了|怎么更正这条记忆|这件事记得不对)$/.test(q)
  const general=/^你是?怎么(?:知道|记得)的?$/.test(q)
  if(source||correct||general)return {field:correct?'correct':'source',room:false,implicit:general||q==='你记错了',shared:false,atPlace:false}
  const attendance=/^(?:那次|那天|当时|那回)[，,]?(师傅猫|蛤蟆子|鸭仔|你)(?:也|有|有没有)?(?:在场|在|一起去|参加|参与|同行|一起参加|一起)(?:了|过)?$/.exec(q)
  if(attendance)return {field:'who',present:attendance[1]==='你'?'鸭仔':attendance[1],room:false,implicit:false,shared:false,atPlace:false}
  const choice=/^(?:我说的是|说的是|就|是)?第([一二12])(?:件|个|段|次)(?:事|那个|那件|那次)?$/.exec(q)
  if(choice)return {field:'summary',choice:/[一1]/.test(choice[1])?1:2,room:false,implicit:true,shared:false,atPlace:false}
  const memory=/^(?:你还记得|你记得|还记得|记得|回忆一下|讲讲|说说)/
  let rest=q.replace(memory,'').replace(/[，,]/g,'')
  const match=questions.find(([,end])=>end.test(rest))
  const field=match?.[0]??'summary'
  if(!match&&(!memory.test(q)||!/(?:那次|那回|那天|上次)(?:的事|的经历)?$/.test(rest)))return
  const implicit=!(memory.test(q)&&/(?:在|一起|我和|我跟)/.test(rest))&&!/那次|那天|那回|那时|当时|上次|第一次|最早|最近一次|^那是|^后来|^最后/.test(rest)
  if(match){
    const end=match[1].exec(rest)![0]
    rest=rest.slice(0,-end.length)
  }
  const order=/最早|第一次/.test(rest)?'first':/上次|最近一次/.test(rest)?'last':undefined
  const room=/群里|群聊/.test(rest)
  const shared=/我们|咱|一起/.test(rest)
  const trio=trioCue.test(rest)
  if(trio)rest=rest.replace(trioCue,'')
  const atPlace=/在|去了|去过/.test(rest)
  rest=rest.replace(/群里|群聊|那次|那天|那回|那时候|那时|当时|上次|第一次|最早|最近一次|一起/g,'')
    .replace(/的事$|的经历$/,'').replace(/^那$/,'')
  const person=/(?:我|咱们?)(?:和|跟|与)(师傅猫|蛤蟆子|鸭仔)|(师傅猫|蛤蟆子|鸭仔)(?:陪|和|跟|与)我/.exec(rest)
  if(person)rest=rest.replace(person[0],'')
  rest=rest.replace(/^(?:我们仨|我们俩|我们|我|咱们|咱俩|咱仨)/,'').replace(/^(?:在|去过|去了|去)/,'')
  if(implicit&&(rest||person||room))return
  if(rest&&!/^[\p{Script=Han}A-Za-z0-9]{2,30}$/u.test(rest))return
  const action=/^(.{0,16}?)(吃|喝|拍|玩|看|逛|跑|过|做)(?:了|过)?(.+)$/.exec(rest)
  const verb=field==='what'?/(吃|喝|看|拍|玩)了?(?:什么|啥)$/.exec(q)?.[1]:action?.[2]
  return {field,trio,person:person?.[1]??person?.[2],place:action?action[1]:rest,activity:action?.[3],verb,order,room,implicit,shared,atPlace}
}

function select(db:DatabaseSync,scope:Scope,link:Link|undefined,q:Request,self?:string){
  const others=q.trio?trioPartners(self):[]
  if(q.trio&&!others.length)return []
  const keys=[q.place,q.person,q.activity].filter((s):s is string=>!!s)
  const term=keys.find(s=>s.length>=2)?.toLowerCase().slice(0,2)
  const sources:Scope[]=q.room?[]:[scope]
  if(link)sources.push([link.room,link.member])
  const selected:Story[]=[]
  const first=q.order==='first'
  for(const [grant,member] of sources){
    // Start with an indexed pair, then verify *every* clue on the same
    // authorized row. Stream candidates so older matches remain reachable.
    const rows=db.prepare(`SELECT n.id,n.at,n.body FROM friend_notes n
      JOIN friends f USING(grant_id,member)
      ${term?'JOIN recall_terms t ON t.note_id=n.id AND t.grant_id=n.grant_id AND t.term=?':''}
      WHERE n.grant_id=? AND n.member=? AND f.paused=0 AND n.kind='经历'${withPeople(others)}
      ORDER BY n.id ${first?'ASC':'DESC'}`).iterate(...(term?[term]:[]),grant,member,...others)
    let count=0
    for(const row of rows){
      const body=String(row.body)
      if(!keys.every(s=>body.toLowerCase().includes(s.toLowerCase())))continue
      const facts=eventFacts(body)
      if(!facts||q.person&&!facts.who.includes(q.person))continue
      if(q.shared&&facts.who==='我'&&!body.includes('一起'))continue
      const actions=facts.what+facts.next
      if(q.verb&&!actions.includes(q.verb)||q.activity&&!actions.includes(q.activity))continue
      if(q.place&&(q.activity||q.atPlace)&&!facts.where?.toLowerCase().includes(q.place.toLowerCase()))continue
      selected.push({id:Number(row.id),at:Number(row.at),body,fromRoom:grant!==scope[0]})
      if(++count===(q.order?1:2))break
    }
  }
  return selected.sort((a,b)=>first?a.id-b.id:b.id-a.id)
}

function describe(story:Story,field:Exclude<Field,'source'|'correct'>){
  const f=eventFacts(story.body)
  const lead=story.fromRoom?'群里你说过':'你说过'
  if(field==='summary')return tellStory(story)+'。'
  if(!f)return '这件事我只记下了原话，'+lead+'「'+story.body+'」。'
  switch(field){
    case 'who':
      if(/师傅猫|蛤蟆子|鸭仔/.test(f.who)){
        const people=f.who.replace(/^我(?=和|跟|与|、)/,'你').replace(/([和跟与、])我$/,'$1你')
        return (story.fromRoom?'你在群里说，':'')+'那次是'+people+'一起的。'
      }
      return f.who==='我'?'只记下了你做的事，没记下还有谁一起。':lead+'「'+f.who+'」，没记下更具体的名字。'
    case 'where':return f.where?lead+'是在'+f.where+'。':'那次的地点我没记下来。'
    case 'time':return f.time&&!/^(?:那次|上次|这次|第一次|那天|上回|那时候)$/.test(f.time)?
      '你当时说的是「'+f.time+'」。':'你没提具体是哪天，我只记得这件事。'
    case 'why':return f.why?lead+'是因为'+f.why+'。':'那次我没记下原因，就不乱猜啦。'
    case 'next':return f.next?lead+'「'+f.next+'」。':'后来的事我还没记下来。'
    case 'what':return tellStory(story)+'。'
  }
}

export function recallEvent(db:DatabaseSync,scope:Scope,link:Link|undefined,q:Request,now:number,self?:string):
  {answer:string,part?:Part,follow:boolean}|undefined{
  const follow=!q.trio&&!q.place&&!q.activity&&!q.person&&!q.order&&!q.room
  let part:Part|undefined
  if(follow){
    part=storyFocus(db,scope,link,now,q.choice)
    if(part?.direction==='choose'){
      if(!q.choice)return {answer:'你指的是哪一件？可以说「第一件」或「第二件」。',part,follow}
      part=latestPointer(part.story)
    }
    if(!part&&q.implicit)return
    if(!part)return {answer:'你说的是哪一次呀？给我一个地点或一件事，我再找找。',follow:false}
  }else{
    const rows=select(db,scope,link,q,self)
    if(!rows.length)return {answer:'没找到符合这些线索的经历，我先不乱猜。',follow:false}
    if(!q.order&&rows.length>1){
      const options=rows.slice(0,2).map((r,i)=>(i+1)+'. '+describe(r,'summary')).join('\n')
      return {answer:'你指哪一次呀？可以说「第一件」「第二件」，或者再给我一个线索。\n'+options,
        part:{anchor:rows[0].id,story:rows[1],direction:'choose',related:false},follow:false}
    }
    part=latestPointer(rows[0])
  }
  if(q.field==='source'||q.field==='correct'){
    const story=part.story
    const where=story.fromRoom?'群里':'这里'
    const answer=q.field==='source'?'我在'+where+'记下的 #'+story.id+' 是「'+story.body+'」。':
      '我先不改。要更正这件事，请在'+where+'发「更正自动记忆 #'+story.id+'：正确的经历」。'
    return {answer,part,follow}
  }
  if(q.present){
    // storyFocus has verified the speaker, link, visibility and both choices.
    const edge=db.prepare('SELECT together FROM note_cast WHERE note=? AND role=?').get(part.story.id,q.present)
    const answer=self===q.present?q.present+'就是你呀，这件事是你讲的亲身经历。':
      edge?.together?(q.present==='鸭仔'?'你说过那次咱俩在一起呀，Nie～':'你当时说过，'+q.present+'也和你在一起。'):
      edge?'你提到了'+q.present+'，但我没记下是不是一起参加的。':
      '这段话里没提到'+q.present+'，我不能确定当时谁还在。'
    return {answer,part,follow}
  }
  if(q.verb&&!part.story.body.includes(q.verb))return {answer:'你说的这段经历里，我没记下这个细节。',part,follow}
  return {answer:describe(part.story,q.field),part,follow}
}
