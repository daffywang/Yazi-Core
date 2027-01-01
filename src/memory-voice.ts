import { topics } from './associations.ts'
import { eventFacts } from './episode.ts'
import type { Story } from './story.ts'

// Change perspective only for a short, unambiguous subject. "我们", "你"
// and unnamed groups are never evidence that the duck was present.
function subject(who:string){
  if(who==='我')return '你'
  if(/^(?:我们?|咱们?|咱俩|咱们俩)(?:仨|俩|三个人|两个人|两个|三个)?$/.test(who))return ''
  const names=who.split(/还有|和|跟|与|、/)
  if(!names.includes('我')||names.length<2||new Set(names).size!==names.length||
    names.some(n=>!['我','鸭仔','蛤蟆子','师傅猫'].includes(n)))return
  if(names.length===2&&names.includes('鸭仔'))return '咱俩'
  const others=names.filter(n=>n!=='我').map(n=>n==='鸭仔'?'我':n)
  return others.length===1?'你和'+others[0]:'你、'+others.join('和')
}

// Use the speaker's words for places and actions. Relative dates belong to
// the original message. Keep them for the explicit time/source questions.
function clause(story:Story,cue?:string){
  const facts=eventFacts(story.body)
  if(!facts)return
  const {what,where,next}=facts
  const actor=subject(facts.who)
  if(actor===undefined||!what||/我|你|咱|昨天|今天|刚才|上周|上个月|明天/.test(what+(where??'')+next))return
  // Do not lose a qualifier, direction of travel or change of subject.
  if(!/^(?:吃|喝|拍|玩|看|开|跑|练|去了|到了|过了|打卡|合照|合影|自拍|做|坐|逛|堆|学|爬|骑|买|修|滑|烤|拿|唱|赢|打|见到)/.test(what))return
  if(story.body.includes('从')||/未能|没能|没有|不曾|不是|据说/.test(story.body))return
  const place=where&&!what.includes(where)?'在'+where:''
  // Keep a later activity if that is what prompted the memory.
  const topic=cue&&next?topics(cue):[]
  const later=next&&topic.length&&topics(next).some(t=>topic.includes(t))
  const rest=next&&(!cue||later||/^(?:去了|到了)/.test(what))?'，'+next:''
  return {actor,action:place+what+rest}
}

export function tellStory(story:Story,cue?:string,turn?:number){
  const fact=clause(story,cue)
  const start=turn===undefined?'':['我还记得，','这让我想起那一回，','说到这个，'][turn%3]
  if(!fact)return start+(story.fromRoom?'你在群里说过':'你说过')+'「'+story.body+'」'
  const {actor,action}=fact
  if(!actor)return start+(story.fromRoom?'群里你':'你')+'提过一起'+action+'的那回'
  const room=turn===undefined?'群里你聊过那次，':['我记得你在群里讲过，','想起你在群里聊的那回了，','你在群里提过，'][turn%3]
  return (story.fromRoom?room:start)+actor+action
}

export function reminisce(story:Story,role:string|undefined,turn:number,cue:string,ending?:string){
  const name=turn%3===0&&(role==='蛤蟆子'||role==='师傅猫')?role+'，':''
  const last=ending??['那次最让你惦记的是什么？','光听你提起来，我就有点心动了。','这回想换个玩法，还是照旧？'][turn%3]
  return name+tellStory(story,cue,turn)+'。'+last
}
