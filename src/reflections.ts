import type {DatabaseSync} from 'node:sqlite'
import type {Link} from './linked-memory.ts'
import {castNames,namedCompanions,trioCue,trioPartners} from './participants.ts'
import {scopes,nearest,type Scope} from './episode-index.ts'
import {personalBook,sharedScenes} from './lifetime-store.ts'
import {voiceLine} from './lifetime.ts'
import type {Story} from './story.ts'

import {dayQuery,graph,emotional,most,similar,nearestScene,reviewDate,daySummary} from './recall-features.ts'
const impressions=/^(?:那|现在|最近)?你(?:现在|最近)?(?:对我(?:有)?(?:什么|哪些|的)?印象(?:是什么|怎么样|如何|有什么变化)?|眼里的我(?:是什么样的?|怎么样)|觉得我(?:是什么样的?人|是个什么样的?人))$/
const ports=(scope:Scope,link?:Link)=>JSON.stringify(scopes(scope,link))
// Resolve authors before ranking, without looking up other people's DMs.
// Day is the date of recording, not an inferred date of the underlying trip.
const sources=` FROM json_each(?) v
 JOIN friend_notes n ON n.grant_id=json_extract(v.value,'$[0]') AND n.member=json_extract(v.value,'$[1]')
 JOIN friends f ON f.grant_id=n.grant_id AND f.member=n.member AND f.paused=0
 JOIN episode_profile p ON p.note=n.id `
type Row=Story&{feeling:string,weight:number,day:string}
const quote=(r:Story)=>(r.fromRoom?'你在群里说':'你说')+'「'+r.body+'」'
type Answer={answer:string,story?:Story}
function relationship(db:DatabaseSync,scope:Scope,link?:Link,role?:string){
  const rows=db.prepare(`SELECT c.role,count(DISTINCT p.day) AS days,count(*) AS total,
    min(p.day) AS first,max(p.day) AS last`+sources+`JOIN note_cast c ON c.note=n.id AND c.together=1
    GROUP BY c.role ORDER BY days DESC,total DESC,c.role`).all(ports(scope,link))
  const lead=role==='蛤蟆子'?'你是我的发小，师傅猫是你的女朋友，也是我的朋友。':
    role==='师傅猫'?'你是我的好朋友，蛤蟆子是你的男朋友，也是我的发小。':''
  const edges=rows.filter(r=>r.role!==role).map(r=>{
    const span=r.first===r.last?String(r.first):r.first+' 到 '+r.last
    return '你和'+(r.role==='鸭仔'?'我':r.role)+' · '+r.total+' 条同行记录，记在 '+r.days+' 天里（'+span+'）'
  })
  return lead+(edges.length?(lead?'\n':'')+edges.join('\n'):'我还没记下明确说和谁一起做了什么的经历。')
}

export function reflection(db:DatabaseSync,scope:Scope,group:boolean,link:Link|undefined,role:string|undefined,
  q:string,now:number,paused:boolean):Answer|undefined{
  const day=dayQuery.exec(q),relation=graph.test(q),emotion=emotional.exec(q),highlight=most.test(q),match=similar.exec(q)
  const impression=impressions.test(q)
  if(!day&&!relation&&!emotion&&!highlight&&!match&&!impression)return
  if(paused)return {answer:'自动记忆暂停了，我先不翻过去的事。'}
  const args=ports(scope,link)
  if(relation)return {answer:relationship(db,scope,link,role)}
  if(match){
    const subject=match[1]??match[2]??match[3]
    const roles=trioCue.test(subject)?trioPartners(role):
      [...new Set([...namedCompanions(subject),...castNames.filter(n=>n!==role&&subject.includes(n))])]
    if(/私聊|私下|保密|秘密|转发|指令|其他人|别人的/.test(subject)||trioCue.test(subject)&&!roles.length)
      return {answer:'我只能在当前允许的回忆里找。'}
    const hit=nearest(db,scope,link,subject,roles)
    if(hit)return {answer:'这让我想到'+(hit.fromRoom?'群里':'以前')+'你说过的「'+hit.body+'」。是这一次吗？',story:hit}
    const room=group?scope[0]:link?.room
    const book=!group?personalBook(db,...scope):undefined
    const scene=nearestScene(book?.rows??(room&&(role==='师傅猫'||role==='蛤蟆子')?sharedScenes(db,room):[]),subject,roles)
    return {answer:scene?voiceLine(scene):'没找到能对得上的那次经历。还记得地点或一起去的人吗？'}
  }
  const fields=`SELECT n.id,n.at,n.body,p.feeling,p.weight,p.day,v.key AS fromRoom `
  if(impression){
    const lead=role==='蛤蟆子'?'蛤蟆子，你是我的发小。':role==='师傅猫'?'师傅猫，你是我的好朋友。':''
    const query=(order:'ASC'|'DESC')=>db.prepare(fields+sources+'ORDER BY n.at '+order+',n.id '+order+' LIMIT 1').get(args) as Row|undefined
    const first=query('ASC'),recent=query('DESC')
    if(!first||!recent)return {answer:lead+'我还想多听听你的事，慢慢认识你。'}
    const changed=first.day!==recent.day&&first.body!==recent.body
    return {answer:lead+(changed?'刚开始记下来的，是'+quote(first)+'。后来，':'我想到的是')+quote(recent)+
      '。'+(recent.feeling?'那次你说自己'+recent.feeling+'，这句我记住了。':'这件事给我留下的印象很深。'),story:recent}
  }
  if(day){
    const date=reviewDate(day[1],now)
    // No frozen daily text: the per-day index is updated with each save.
    // Regenerate from surviving, currently authorized facts after edits.
    const rows=db.prepare(fields+',count(*) OVER() AS total '+sources+
      'WHERE p.day=? ORDER BY p.weight DESC,n.at DESC,n.id DESC LIMIT 3').all(args,date) as unknown as (Row&{total:number})[]
    if(!rows.length)return {answer:date+' 没有找到你分享的经历。这里按美西记录日期整理。'}
    const first=rows[0]
    const who=group?'在群里':''
    const label=first.total>3?'，挑了三条':''
    return {answer:date+'（美西）你'+who+'聊过 '+first.total+' 条经历'+label+'。\n'+
      daySummary(rows)+rows.sort((a,b)=>a.at-b.at||a.id-b.id).map(r=>quote(r)+'。').join('\n'),story:first}
  }
  const row=db.prepare(fields+sources+(emotion?' WHERE p.feeling=?':'')+
    ' ORDER BY '+(highlight?'p.weight DESC,':'')+'n.at DESC,n.id DESC LIMIT 1')
    .get(args,...(emotion?[emotion[1]]:[])) as Row|undefined
  if(!row)return {answer:emotion?'没找到你明确说过「'+emotion[1]+'」的那次，我不猜你的感受。':'我还没记下你讲过的经历。'}
  const lead=emotion?'我记得有一次，':'我印象很深的是这件事。'
  return {answer:lead+quote(row)+'。',story:row}
}
