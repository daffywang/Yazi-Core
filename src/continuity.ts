import {people,guests} from './people.ts'
import type { DatabaseSync } from 'node:sqlite'
import { clean, extract } from './friend-signals.ts'
import { personalBook,sharedScenes } from './lifetime-store.ts'
import { Friend } from './friend-memory.ts'
import type { VoiceTurns } from './voice.ts'

export type Delta={seq:number,id:string,slot:string,line:string,at:number,focus?:string,edition?:string}
type Scope={id:number,member:string,slot:string,paused:number}
type Pair={id:number,groupId?:number|null}
export function initContinuity(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS standby_seen(
    event TEXT PRIMARY KEY,grant_id INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS standby_state(
    app TEXT PRIMARY KEY REFERENCES qq_relay(app) ON DELETE CASCADE,at INTEGER NOT NULL,failed INTEGER NOT NULL
  )`)
}
function scopes(db:DatabaseSync,pair:Pair){
  const list:Scope[]=[]
  if(pair.groupId){
    const group=db.prepare(`SELECT c.grant_id AS id,c.member,c.role AS slot,f.paused
      FROM group_cast c JOIN friends f USING(grant_id,member)
      WHERE c.grant_id=? ORDER BY c.role`).all(pair.groupId) as Scope[]
    list.push(...group)
    const dm=db.prepare(`SELECT l.dm AS id,l.sender AS member,'dm' AS slot,f.paused
      FROM linked_dm l JOIN friends f ON l.dm=f.grant_id AND l.sender=f.member
      JOIN group_cast c ON c.grant_id=l.room AND c.member=l.member AND c.role=l.role
      WHERE l.dm=? AND l.room=? AND l.ticket IS NULL`).get(pair.id,pair.groupId) as Scope|undefined
    if(dm)list.push(dm)
    if(db.prepare('SELECT 1 FROM circles WHERE room=?').get(pair.groupId)){
      for(const w of people(db,pair.groupId)){
        if(w.dm===pair.id||w.role!=='师傅猫')continue
        const paused=db.prepare('SELECT paused FROM friends WHERE grant_id=? AND member=?').get(w.dm,w.sender)?.paused
        list.push({id:w.dm,member:w.sender,slot:'dm:'+w.peer,paused:Number(paused)})
      }
    }
  }
  return list
}
// A separate, explicitly enabled, worker-readable index. The encrypted backup
// key, source evidence, manual notes and confidential notes never leave here.
export function projection(db:DatabaseSync,pair:Pair){
  const slots=scopes(db,pair).filter(s=>!s.paused).map(({id,member,slot})=>{
    const notes=db.prepare(`SELECT kind,subject,body,at FROM friend_notes n
      WHERE grant_id=? AND member=? AND kind!='话题' AND
      NOT EXISTS(SELECT 1 FROM note_privacy WHERE id=n.id) ORDER BY at,id`).all(id,member)
    const book=slot==='dm'?personalBook(db,id,member):undefined
    const rows=book?.rows.map(({evidence,source,...r})=>({...r,source:'',evidence:''}))
    const last=book?db.prepare('SELECT id,at FROM book_focus WHERE dm=? AND key=? AND at>?').get(id,book.key,Date.now()-120000):undefined
    return {slot,notes,rows,edition:book?.key,last}
  })
  const room=pair.groupId
  const routes=room&&db.prepare('SELECT 1 FROM circles WHERE room=?').get(room)?{
    cat:people(db,room).find(w=>w.role==='师傅猫'&&w.dm!==pair.id)?.peer,
    guests:guests(db,room).map(w=>({peer:w.peer,member:w.member})),
    introduced:db.prepare('SELECT member FROM friends WHERE grant_id=? AND name IS NOT NULL').all(room).map(w=>w.member)
  }:undefined
  return {slots,shared:room?sharedScenes(db,room):[],...(routes?{routes}:{})}
}
// One SQLite transaction per event, including the persistent replay marker.
export function applyChanges(db:DatabaseSync,pair:Pair,voice:VoiceTurns,changes:Delta[]){
  for(const change of changes){
    const {slot,line,id,at}=change
    if(!/^[a-f0-9]{64}$/.test(id)||typeof line!=='string'||!Number.isSafeInteger(at)||at>Date.now()+120000)
      throw Error('standby-data')
    db.exec('BEGIN IMMEDIATE')
    try{
      const scope=scopes(db,pair).find(s=>s.slot===slot)
      if(!scope)throw Error('standby-identity')
      const first=db.prepare('INSERT OR IGNORE INTO standby_seen VALUES(?,?)').run(id,scope.id).changes
      if(first){
        const friend=new Friend(db,scope.id,scope.member,slot!=='dm'&&!slot.startsWith('dm:'),voice)
        if(change.focus){
          const book=slot==='dm'?personalBook(db,scope.id,scope.member):undefined
          if(book&&book.key===change.edition&&book.rows.some(r=>r.id===change.focus)&&at>Date.now()-120000){
            db.prepare(`INSERT INTO book_focus VALUES(?,?,?,?) ON CONFLICT(dm)
              DO UPDATE SET key=excluded.key,id=excluded.id,at=excluded.at WHERE book_focus.at<excluded.at`)
              .run(scope.id,book.key,change.focus,at)
          }
        }else if(line==='暂停自动记忆'){
          friend.plan(line,'relay-'+id,at)?.run()
        }else if(!scope.paused){
          const note=extract(clean(line))
          if(!note||note.kind==='话题')throw Error('standby-data')
          const newer=db.prepare(`SELECT 1 FROM friend_notes WHERE grant_id=? AND member=?
            AND subject=? AND at>=? AND kind IN ('喜欢','不喜欢')`).get(scope.id,scope.member,note.subject,at)
          if(note.kind==='经历'||!newer)friend.observe(line,'relay-'+id,at,friend.revision())
        }
      }
      db.exec('COMMIT')
    }finally{if(db.isTransaction)db.exec('ROLLBACK')}
  }
}
