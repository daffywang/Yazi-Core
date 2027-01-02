import type {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {withPeople,type Companion} from './participants.ts'
import type {Link} from './linked-memory.ts'

import {vector,importance,length,mood,recordDay,retelling} from './recall-features.ts'
const key=(body:string)=>createHash('sha256').update(retelling(body)).digest('hex')
export type Scope=[number,string]
export function scopes(scope:Scope,link?:Link):Scope[]{
  return link?[scope,[link.room,link.member]]:[scope]
}
export function initEpisodes(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS episode_profile(
      note INTEGER PRIMARY KEY REFERENCES friend_notes(id) ON DELETE CASCADE,
      day TEXT NOT NULL, fingerprint TEXT NOT NULL, feeling TEXT NOT NULL, weight INTEGER NOT NULL, norm REAL NOT NULL);
    CREATE INDEX IF NOT EXISTS episode_day ON episode_profile(day,fingerprint);
    CREATE TABLE IF NOT EXISTS episode_features(
      note INTEGER NOT NULL REFERENCES episode_profile(note) ON DELETE CASCADE,
      feature TEXT NOT NULL, weight INTEGER NOT NULL, PRIMARY KEY(note,feature)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS episode_lookup ON episode_features(feature,note);
    CREATE TABLE IF NOT EXISTS episode_version(v INTEGER PRIMARY KEY);`)
  if(db.prepare('SELECT 1 FROM episode_version WHERE v=1').get())return
  db.exec('DELETE FROM episode_profile; DELETE FROM episode_version')
  for(const r of db.prepare("SELECT id,body FROM friend_notes WHERE kind='经历'").iterate())
    indexEpisode(db,Number(r.id),String(r.body))
  db.exec('INSERT INTO episode_version VALUES(1)')
}
export function indexEpisode(db:DatabaseSync,id:number|bigint,body:string){
  const at=Number(db.prepare('SELECT at FROM friend_notes WHERE id=?').get(id)!.at)
  const v=vector(body),feeling=mood(body)
  const weight=importance(body,!!db.prepare('SELECT 1 FROM note_cast WHERE note=? AND together=1').get(id))
  db.prepare('DELETE FROM episode_profile WHERE note=?').run(id)
  db.prepare('INSERT INTO episode_profile VALUES(?,?,?,?,?,?)').run(id,recordDay(at),key(body),feeling,weight,length(v))
  db.prepare('INSERT INTO episode_features SELECT ?,key,value FROM json_each(?)').run(id,JSON.stringify(v))
}
// Only collapse a literal retelling in the same scope and recording day.
// A change of participant, wording, emotion or day is independent evidence.
export function duplicate(db:DatabaseSync,scope:Scope,body:string,now:number){
  return db.prepare(`SELECT n.id,n.at,n.body FROM episode_profile p JOIN friend_notes n ON n.id=p.note
    WHERE p.day=? AND p.fingerprint=? AND n.grant_id=? AND n.member=? AND n.at<=?
    ORDER BY n.id DESC LIMIT 1`).get(recordDay(now),key(body),...scope,now) as {id:number,at:number,body:string}|undefined
}
export type Hit={id:number,body:string,at:number,fromRoom:boolean,score:number,feeling:string}
export function nearest(db:DatabaseSync,scope:Scope,link:Link|undefined,q:string,roles:readonly Companion[],
  automatic=false,skip=-1){
  const v=vector(q)
  const features=Object.keys(v)
  if(!features.length)return
  const min=automatic?3:features.length===1?1:2
  const query=db.prepare(`SELECT n.id,n.body,n.at,p.feeling,
    sum(w.value*x.weight)/p.norm+0.015*p.weight AS score
    FROM json_each(?) w JOIN episode_features x ON x.feature=w.key
    JOIN episode_profile p ON p.note=x.note JOIN friend_notes n ON n.id=p.note
    JOIN friends f ON f.grant_id=n.grant_id AND f.member=n.member
    WHERE f.paused=0 AND n.grant_id=? AND n.member=? AND n.id<>? AND n.body<>?
      AND (?=0 OR NOT EXISTS(SELECT 1 FROM note_privacy h WHERE h.id=n.id))
      ${withPeople(roles)}
    GROUP BY n.id HAVING max(x.weight)>=5 OR count(*)>=?
    ORDER BY score DESC,n.at DESC,n.id DESC LIMIT 1`)
  const candidates:Hit[]=[]
  for(const pair of scopes(scope,link)){
    const row=query.get(JSON.stringify(v),...pair,skip,q,Number(automatic),...roles,min)
    if(row)candidates.push({...row,fromRoom:pair[0]!==scope[0]} as Hit)
  }
  return candidates.sort((a,b)=>b.score-a.score||b.at-a.at)[0]
}
