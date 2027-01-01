import type { DatabaseSync } from 'node:sqlite'
import { themes, vocabulary } from './themes.ts'
import type { Link } from './linked-memory.ts'

type Scope=[number,string]
type Row={id:number,body:string,at:number,fromRoom:boolean,score:number}
type Graph=Record<string,[string,number][]>
const byId=new Map(themes.map(([id,label])=>[id,label.split(' ')]))
const families=[
  ['sweets','cake','frozen','boba'],['osaka','japan'],['racing','kart'],
  ['sport','running','ride','hike'],['xmas','festival','gifts'],['birthday','gifts'],
  ['travel','flying','stay'],['camera','sunset'],['camp','hike']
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
  const tags=topics(body)
  if(tags.length) db.prepare('INSERT OR IGNORE INTO note_topics SELECT ?,value FROM json_each(?)').run(id,JSON.stringify(tags))
}
export function initTopics(db:DatabaseSync){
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
  for(const r of db.prepare("SELECT id,body FROM friend_notes WHERE kind='经历'").iterate()) tagNote(db,Number(r.id),String(r.body))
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
export function association(db:DatabaseSync,scope:Scope,line:string,link?:Link,automatic=false,now=0){
  const ids=topics(line)
  if(!ids.length) return
  const last=automatic?db.prepare('SELECT at,note FROM recall_cooldown WHERE grant_id=? AND member=?').get(...scope):undefined
  if(last&&now-Number(last.at)<600000) return
  const graph=JSON.parse(String(db.prepare('SELECT graph FROM topic_graph WHERE version=?').get(vocabulary)?.graph??'{}')) as Graph
  const weights=new Map<string,number>()
  for(const id of ids){
    weights.set(id,1000)
    for(const [topic] of byId) if(groupOf(id,topic)) weights.set(topic,Math.max(weights.get(topic)??0,750))
    for(const [topic,score] of graph[id]??[]) if(score>=640||groupOf(id,topic))
      weights.set(topic,Math.max(weights.get(topic)??0,score))
  }
  const rows:Row[]=[]
  for(const [grant,member] of [scope,...(link?[[link.room,link.member] as Scope]:[])]){
    const r=db.prepare(`SELECT n.id,n.at,n.body,sum(w.value) AS score FROM json_each(?) w
      JOIN note_topics t ON t.topic=w.key JOIN friend_notes n ON n.id=t.note
      JOIN friends f ON f.grant_id=n.grant_id AND f.member=n.member
      WHERE n.grant_id=? AND n.member=? AND f.paused=0 AND n.kind='经历'
      AND n.body<>? AND n.id<>? GROUP BY n.id ORDER BY score DESC,n.id DESC LIMIT 1`)
      .get(JSON.stringify(Object.fromEntries(weights)),grant,member,line,Number(last?.note??-1))
    if(r) rows.push({id:Number(r.id),body:String(r.body),at:Number(r.at),score:Number(r.score),fromRoom:grant!==scope[0]})
  }
  return rows.sort((a,b)=>b.score-a.score||b.id-a.id)[0]
}
export function rememberSuggestion(db:DatabaseSync,scope:Scope,note:number,at:number){
  // The note might have been forgotten between preparing and sending a reply.
  db.prepare(`INSERT OR REPLACE INTO recall_cooldown SELECT ?,?,?,? WHERE EXISTS
    (SELECT 1 FROM friend_notes WHERE id=?) AND EXISTS
    (SELECT 1 FROM friends WHERE grant_id=? AND member=?)`).run(...scope,at,note,note,...scope)
}
