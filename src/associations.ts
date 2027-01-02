import {indexEpisode,initEpisodes,nearest} from './episode-index.ts'
import { initPeople, namedCompanions, tagPeople, trioCue, trioPartners, withPeople } from './participants.ts'
import { neighbors } from './topic-neighbors.ts'
import type { DatabaseSync } from 'node:sqlite'
import { themes, vocabulary } from './themes.ts'
import type { Link } from './linked-memory.ts'

type Scope=[number,string]
type Row={id:number,body:string,at:number,fromRoom:boolean,score:number}
type Graph=Record<string,[string,number][]>
const byId=new Map(themes.map(([id,label])=>[id,label.split(' ')]))
const families=[
  ['sweets','cake','frozen','boba','dessert','chocolate','baking'],['osaka','japan'],['racing','kart','circuit'],
  ['sport','running','ride','hike'],['xmas','festival','gifts'],['birthday','gifts'],
  ['travel','flying','stay'],['camera','sunset','memory'],['camp','hike','picnic'],
  ['festival','lantern','newyear','fireworks'],['newyear','dumpling'],['road','travel','train'],
  ['gifts','anniversary','birthday'],['sea','beach'],['ball','sport','gym','yoga'],
  ['music','musicplay'],['baking','bread'],['snow','ski'],['boba','tea'],['stay','flying']
]
const groupOf=(a:string,b:string)=>families.some(f=>f.includes(a)&&f.includes(b))
export function topics(text:string){
  const lower=text.toLowerCase()
  return [...byId].filter(([,words])=>words.some(w=>lower.includes(w))).map(([id])=>id)
}
export function saveGraph(db:DatabaseSync,raw:unknown){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)) return false
  const graph:Graph={}
  for(const id of byId.keys()){
    const neighbors=(raw as Graph)[id]
    if(!Array.isArray(neighbors)||neighbors.length>3||neighbors.some(pair=>!Array.isArray(pair)||pair.length!==2||
      !byId.has(pair[0])||!Number.isInteger(pair[1])||pair[1]<0||pair[1]>1000)) return false
    graph[id]=neighbors
  }
  db.prepare('INSERT OR REPLACE INTO topic_graph VALUES(?,?)').run(vocabulary,JSON.stringify(graph))
  return true
}

export function tagNote(db:DatabaseSync,id:number|bigint,body:string){
  tagPeople(db,id,body)
  indexEpisode(db,id,body)
  tagTopics(db,id,body)
}
function tagTopics(db:DatabaseSync,id:number|bigint,body:string){
  const tags=topics(body)
  if(tags.length) db.prepare('INSERT OR IGNORE INTO note_topics SELECT ?,value FROM json_each(?)').run(id,JSON.stringify(tags))
}
export function initTopics(db:DatabaseSync){
  initPeople(db)
  initEpisodes(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS note_topics(
      note INTEGER NOT NULL REFERENCES friend_notes(id) ON DELETE CASCADE,
      topic TEXT NOT NULL, PRIMARY KEY(note,topic)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS topic_lookup ON note_topics(topic,note);
    CREATE TABLE IF NOT EXISTS topic_graph(version TEXT PRIMARY KEY,graph TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS topic_release(version TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS recall_cooldown(
      grant_id INTEGER NOT NULL,member TEXT NOT NULL,at INTEGER NOT NULL,
      note INTEGER NOT NULL REFERENCES friend_notes(id) ON DELETE CASCADE,
      PRIMARY KEY(grant_id,member),
      FOREIGN KEY(grant_id,member) REFERENCES friends(grant_id,member) ON DELETE CASCADE
    );`)
  if(db.prepare('SELECT 1 FROM topic_release WHERE version=?').get(vocabulary)) return
  db.exec('DELETE FROM note_topics; DELETE FROM topic_release; DELETE FROM topic_graph')
  for(const r of db.prepare("SELECT id,body FROM friend_notes WHERE kind='经历'").iterate()) tagTopics(db,Number(r.id),String(r.body))
  db.prepare('INSERT INTO topic_release VALUES(?)').run(vocabulary)
}

// Derive familiarity from remaining evidence. No permanent trust score,
// inferred romance or privileges. A deletion or pause takes effect immediately.
export function relationship(db:DatabaseSync,scope:Scope,link?:Link){
  const own=[scope,...(link?[[link.room,link.member] as Scope]:[])]
  const stats=own.map(([id,member])=>db.prepare(`SELECT count(*) AS n,min(n.at) AS first,max(n.at) AS last
    FROM friend_notes n JOIN friends f USING(grant_id,member)
    WHERE n.grant_id=? AND n.member=? AND f.paused=0 AND n.kind='经历'`).get(id,member)!)
  const count=stats.reduce((n,r)=>n+Number(r.n),0)
  const first=Math.min(...stats.filter(r=>r.n).map(r=>Number(r.first)))
  const last=Math.max(...stats.filter(r=>r.n).map(r=>Number(r.last)))
  const familiar=count>=3&&last-first>=86400000
  const favorite=new Map<string,number>()
  for(const part of own){
    const rows=db.prepare(`SELECT t.topic,count(*) AS total FROM friend_notes n
      JOIN friends f USING(grant_id,member) JOIN note_topics t ON t.note=n.id
      WHERE n.grant_id=? AND n.member=? AND f.paused=0 GROUP BY t.topic`).all(...part)
    for(const r of rows) favorite.set(String(r.topic),(favorite.get(String(r.topic))??0)+Number(r.total))
  }
  const frequent=[...favorite].filter(([,n])=>n>=2).sort((a,b)=>b[1]-a[1]).slice(0,2).map(([id])=>byId.get(id)?.[0]).join('、')
  return {count,familiar,frequent,first}
}
export function association(db:DatabaseSync,scope:Scope,line:string,link?:Link,automatic=false,now=0,self?:string,forModel=false){
  const ids=topics(line)
  // A name from the speaker's own vocabulary may never occur in the
  // public catalog. Prefer exact evidence for such a name over loose topics.
  const named=/(?:想念|想|怀念|重温|再去)(?:再)?(?:去|回到|回|玩|吃|坐|喝|逛|打|看|开)?(?:一趟|一次|那个|那家|点|些)?([\p{Script=Han}a-zA-Z0-9]{3,18}?)(?:了|呀|啊|啦|呢|吧|一趟|一次|玩|看看|走走|[。！？!？?~～ ]){0,5}$/u.exec(line.slice(0,100))?.[1]?.toLowerCase()
  const phrase=named&&!/感觉|以前|时候|那次|我们|大家|东西|真的|一起|什么|好吃|好玩|他|她|你|一下|这里|那里|师傅猫|蛤蟆子/.test(named)?named:undefined
  const last=automatic?db.prepare('SELECT at,note FROM recall_cooldown WHERE grant_id=? AND member=?').get(...scope):undefined
  if(last&&now-Number(last.at)<600000) return
  const stored=db.prepare('SELECT graph FROM topic_graph WHERE version=?').get(vocabulary)
  const graph:Graph=stored?JSON.parse(String(stored.graph)):neighbors
  const weights=new Map<string,number>()
  for(const id of ids){
    weights.set(id,1000)
    for(const [topic] of byId) if(groupOf(id,topic)) weights.set(topic,Math.max(weights.get(topic)??0,750))
    for(const [topic,score] of graph[id]??[]) if(score>=690||groupOf(id,topic))
      weights.set(topic,Math.max(weights.get(topic)??0,score))
  }
  const trio=trioCue.test(line)
  const roles=trio?trioPartners(self):namedCompanions(line)
  if(trio&&!roles.length)return
  const match=nearest(db,scope,link,line,roles,automatic||forModel,Number(last?.note??-1))
  if(!ids.length&&!phrase)return match
  const join=withPeople(roles)
  const rows:Row[]=[]
  for(const [grant,member] of [scope,...(link?[[link.room,link.member] as Scope]:[])]){
    if(phrase){
      const direct=db.prepare(`SELECT n.id,n.at,n.body FROM recall_terms t JOIN friend_notes n ON n.id=t.note_id
        JOIN friends f ON f.grant_id=n.grant_id AND f.member=n.member
        WHERE t.term=? AND t.grant_id=? AND n.grant_id=? AND n.member=? AND f.paused=0 AND n.kind='经历'
        AND (?=0 OR NOT EXISTS(SELECT 1 FROM note_privacy h WHERE h.id=n.id))
        AND instr(lower(n.body),?)>0 AND n.body<>? AND n.id<>?${join} ORDER BY n.id DESC LIMIT 1`)
        .get(Array.from(phrase).slice(0,2).join(''),grant,grant,member,Number(forModel),phrase,line,Number(last?.note??-1),...roles)
      if(direct){
        rows.push({id:Number(direct.id),at:Number(direct.at),body:String(direct.body),score:100000,fromRoom:grant!==scope[0]})
        continue
      }
    }
    if(!ids.length) continue
    const r=db.prepare(`SELECT n.id,n.at,n.body,max(w.value)*5+sum(w.value) AS score FROM json_each(?) w
      JOIN note_topics t ON t.topic=w.key JOIN friend_notes n ON n.id=t.note
      JOIN friends f ON f.grant_id=n.grant_id AND f.member=n.member
      WHERE n.grant_id=? AND n.member=? AND f.paused=0 AND n.kind='经历'
      AND (?=0 OR NOT EXISTS(SELECT 1 FROM note_privacy h WHERE h.id=n.id))
        AND n.body<>? AND n.id<>?${join} GROUP BY n.id ORDER BY score DESC,n.id DESC LIMIT 1`)
      .get(JSON.stringify(Object.fromEntries(weights)),grant,member,Number(automatic||forModel),line,Number(last?.note??-1),...roles)
    if(r) rows.push({id:Number(r.id),body:String(r.body),at:Number(r.at),score:Number(r.score),fromRoom:grant!==scope[0]})
  }
  const best=rows.sort((a,b)=>b.score-a.score||b.id-a.id)[0]
  if(!best||best.score<100000&&match&&match.score>=4)return match
  return best
}
export function rememberSuggestion(db:DatabaseSync,scope:Scope,note:number,at:number){
  // The note might have been forgotten between preparing and sending a reply.
  db.prepare(`INSERT OR REPLACE INTO recall_cooldown SELECT ?,?,?,? WHERE EXISTS
    (SELECT 1 FROM friend_notes WHERE id=?) AND EXISTS
    (SELECT 1 FROM friends WHERE grant_id=? AND member=?)`).run(...scope,at,note,note,...scope)
}

// A "tradition" needs independent, explicitly shared stories on different
// days. A trip that someone only described in the first person won't count.
export function tradition(db:DatabaseSync,scope:Scope,link?:Link){
  const evidence=new Map<string,{id:number,body:string,at:number,fromRoom:boolean}[]>()
  for(const [grant,member] of [scope,...(link?[[link.room,link.member] as Scope]:[])]){
    const rows=db.prepare(`WITH ranked AS (
        SELECT t.topic,n.id,n.at,n.body,row_number() OVER(PARTITION BY t.topic ORDER BY n.id DESC) AS place
        FROM friend_notes n JOIN friends f USING(grant_id,member) JOIN note_topics t ON t.note=n.id
        WHERE n.grant_id=? AND n.member=? AND f.paused=0 AND n.kind='经历'
          AND (instr(n.body,'我们') OR instr(n.body,'咱') OR instr(n.body,'我和鸭仔')
            OR instr(n.body,'我跟鸭仔') OR instr(n.body,'我和你') OR instr(n.body,'我跟你'))
      ) SELECT * FROM ranked WHERE place<=12 ORDER BY id DESC`).all(grant,member)
    for(const r of rows){
      const k=String(r.topic),list=evidence.get(k)??[]
      list.push({id:Number(r.id),body:String(r.body),at:Number(r.at),fromRoom:grant!==scope[0]})
      evidence.set(k,list)
    }
  }
  const recurring=[...evidence].map(([topic,stories])=>{
    const kept:typeof stories=[]
    for(const s of stories.sort((a,b)=>b.id-a.id)){
      if(!kept.some(o=>o.body===s.body||Math.abs(o.at-s.at)<86400000)) kept.push(s)
    }
    return {label:byId.get(topic)?.[0],stories:kept}
  }).filter(item=>item.label&&item.stories.length>=2)
  return recurring.sort((a,b)=>b.stories.length-a.stories.length||b.stories[0].id-a.stories[0].id)[0]
}
