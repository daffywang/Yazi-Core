import {dayQuery,graph,emotional,most,similar,nearestScene,reviewDate,recordDay,importance,
  vector,length,mood,retelling,daySummary} from '../src/recall-features.ts'
import {castNames,trioPartners,trioCue} from '../src/participants.ts'
import {eventClauses,eventFacts} from '../src/episode.ts'
import {voiceLine} from '../src/lifetime.ts'

// Evaluate only on the authorized working copy, never send notes to Workers AI.
// The owner's encrypted archive is not accessible from this worker.
export function offlineReview(q,msg,all,self,rows,now){
  q=q.replace(/\s+/g,'').replace(/[呀吗呢啊？?！!。~～ ]+$/,'')
  const day=dayQuery.exec(q),emotion=emotional.exec(q),highlight=most.test(q),match=similar.exec(q),relations=graph.test(q)
  if(!day&&!emotion&&!highlight&&!match&&!relations)return
  const query=match&&(match[1]??match[2]??match[3])
  const roles=query?(trioCue.test(query)?trioPartners(msg.role):castNames.filter(n=>n!==msg.role&&query.includes(n))):[]
  if(query&&trioCue.test(query)&&!roles.length)return '我还不能确认这次同行的是谁。'
  const v=query?vector(query):undefined
  const date=day?reviewDate(day[1],now):undefined
  const pool=all.filter(s=>s===self||!msg.group&&s.slot===msg.role)
  const candidates=[],edges=new Map(),seen=new Set()
  for(const s of pool)for(const n of s.notes){
    if(n.kind!=='经历'||!Number.isSafeInteger(n.at))continue
    const recorded=recordDay(n.at)
    if(date&&date!==recorded||emotion&&mood(n.body)!==emotion[1])continue
    const key=JSON.stringify([s.slot,recorded,retelling(n.body)])
    if(seen.has(key))continue
    seen.add(key)
    const parts=eventClauses(n.body).map(eventFacts)
    const names=castNames.filter(name=>parts.some(f=>f?.who.includes(name)&&!/^的/.test(f.what)))
    if(relations){
      for(const name of names){
        if(name===msg.role)continue
        const edge=edges.get(name)??{days:new Set(),total:0}
        edge.days.add(recorded)
        edge.total++
        edges.set(name,edge)
      }
      continue
    }
    if(!roles.every(name=>names.includes(name)))continue
    let score=importance(n.body,names.length>0)
    if(v){
      const doc=vector(n.body)
      const sum=Object.entries(v).reduce((sum,[word,w])=>sum+w*(doc[word]??0),0)
      if(!sum||sum<Math.min(2,Object.keys(v).length))continue
      score=sum/length(doc)+0.015*score
    }
    candidates.push({body:n.body,at:n.at,score:emotion?0:score,text:(s===self?'你说':'你在群里说')+'「'+n.body+'」。'})
  }
  if(relations)return [...edges].map(([name,e])=>'你和'+(name==='鸭仔'?'我':name)+' · '+e.total+' 条同行记录，记在 '+e.days.size+' 天里').join('\n')||'我还没记下明确同行的经历。'
  candidates.sort((a,b)=>b.score-a.score||b.at-a.at)
  if(query&&!candidates.length){
    const scene=nearestScene(rows??[],query,roles)
    if(scene)return voiceLine(scene)
  }
  if(!candidates.length)return '云端可用的记忆里还没找到相符的经历。'
  if(date){
    const top=candidates.slice(0,3).sort((a,b)=>a.at-b.at)
    return date+'（美西）你聊过 '+candidates.length+' 条经历。\n'+daySummary(top)+top.map(r=>r.text).join('\n')
  }
  return (query?'这让我想到，':'我记得，')+candidates[0].text
}
