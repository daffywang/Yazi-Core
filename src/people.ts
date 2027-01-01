import {createHash,randomBytes,randomInt} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {clean,introduction,isRole} from './friend-signals.ts'

const hash=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export function initPeople(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS circles(room INTEGER PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS hellos(
      token TEXT PRIMARY KEY, room INTEGER REFERENCES circles(room) ON DELETE CASCADE,
      member TEXT, role TEXT, peer TEXT, origin INTEGER,sender TEXT, issued INTEGER, event TEXT UNIQUE,
      UNIQUE(room,peer));
    CREATE TABLE IF NOT EXISTS guests(
      room INTEGER REFERENCES circles(room) ON DELETE CASCADE, member TEXT, dm INTEGER UNIQUE, sender TEXT, issued INTEGER,
      PRIMARY KEY(room,member),
      FOREIGN KEY(room,member) REFERENCES friends(grant_id,member) ON DELETE CASCADE,
      FOREIGN KEY(dm,sender) REFERENCES friends(grant_id,member) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS web_proofs(
      code TEXT PRIMARY KEY,app TEXT NOT NULL,issued INTEGER NOT NULL,dm INTEGER REFERENCES grants(id) ON DELETE CASCADE,
      sender TEXT, confirmed INTEGER);
    CREATE TRIGGER IF NOT EXISTS forget_web_session AFTER DELETE ON linked_dm
      BEGIN DELETE FROM web_proofs WHERE dm=OLD.dm; END;
    CREATE TRIGGER IF NOT EXISTS forget_guest_session AFTER DELETE ON guests
      BEGIN DELETE FROM web_proofs WHERE dm=OLD.dm; END;
  `)
}
export function circle(db:DatabaseSync,app:string){
  return db.prepare("SELECT room FROM circles JOIN grants ON room=id WHERE app=? AND kind='group'").get(app)?.room as number|undefined
}
export function people(db:DatabaseSync,room:number){
  return db.prepare(`SELECT l.dm,l.sender,c.role,g.peer,l.issued FROM linked_dm l
    JOIN group_cast c ON c.grant_id=l.room AND c.member=l.member AND c.role=l.role
    JOIN grants g ON g.id=l.dm AND g.kind='dm'
    JOIN grants r ON r.id=l.room AND r.kind='group' AND r.app=g.app
    WHERE l.ticket IS NULL AND l.room=? AND c.role IN ('师傅猫','蛤蟆子')
    ORDER BY l.dm`).all(room) as {dm:number,sender:string,role:string,peer:string,issued:number}[]
}
export function guests(db:DatabaseSync,room:number){
  return db.prepare(`SELECT g.dm,g.sender,g.member,d.peer,g.issued,f.name FROM guests g JOIN grants d ON g.dm=d.id
    JOIN friends f ON f.grant_id=g.room AND f.member=g.member WHERE g.room=? AND f.name IS NOT NULL`).all(room) as
    {dm:number,sender:string,member:string,peer:string,issued:number,name:string}[]
}
function transact<T>(db:DatabaseSync,op:()=>T){
  db.exec('BEGIN IMMEDIATE')
  try{const out=op();db.exec('COMMIT');return out}
  finally{if(db.isTransaction)db.exec('ROLLBACK')}
}

// A name can only nominate a person. The registered account in the group must
// confirm a fresh challenge before any new grant or private association exists.
export function greet(db:DatabaseSync,app:string,actor:string,raw:string,event:string,now:number){
  const room=circle(db,app)
  const intro=introduction(clean(raw))
  if(!room||!intro||'invalid' in intro||!intro.name)return
  const peer=hash(app,'dm',actor)
  const name=intro.name
  return transact(db,()=>{
    const current=db.prepare("SELECT id FROM grants WHERE app=? AND kind='dm' AND peer=?").get(app,peer)
    if(current&&db.prepare('SELECT 1 FROM linked_dm WHERE dm=? AND ticket IS NOT NULL AND issued>=?').get(current.id,now-600000))return
    if(current&&(people(db,room).some(p=>p.dm===current.id)||guests(db,room).some(g=>g.dm===current.id)))return
    const cast=db.prepare('SELECT member,role FROM group_cast WHERE grant_id=? AND (role=? OR alias=? COLLATE NOCASE)').get(room,name,name)
    if(!cast&&isRole(name))return
    const matches=cast?[cast]:db.prepare(`SELECT f.member FROM friends f LEFT JOIN group_cast c
      ON c.grant_id=f.grant_id AND c.member=f.member WHERE f.grant_id=? AND f.name=? COLLATE NOCASE
      AND f.paused=0 AND c.role IS NULL LIMIT 2`).all(room,name)
    if(matches.length!==1||!matches[0].member)return
    const member=matches[0].member
    if(db.prepare('SELECT 1 FROM linked_dm WHERE room=? AND member=? AND ticket IS NULL UNION ALL SELECT 1 FROM guests WHERE room=? AND member=?').get(room,member,room,member))return
    db.prepare('DELETE FROM hellos WHERE issued<?').run(now-600000)
    const stamp=hash(app,actor,event)
    if(db.prepare('SELECT 1 FROM hellos WHERE event=?').get(stamp))return
    const origin=Number(current?(db.prepare('SELECT origin FROM memory_origin WHERE grant_id=?').get(current.id)?.origin??current.id):randomInt(1,2**46))
    const sender=hash(app,'dm-label',String(origin),actor)
    const code='P-'+randomBytes(10).toString('hex')
    db.prepare('INSERT OR REPLACE INTO hellos VALUES(?,?,?,?,?,?,?,?,?)')
      .run(hash(code),room,member,cast?.role??null,peer,origin,sender,now,stamp)
    return 'Nie～为了不把同名的朋友认错，请用你自己的账号在我们群里发最后一行。只确认你亲自申请的码，10 分钟内有效。'+
      (cast?'确认后本人私聊可使用 GPT，允许的记忆会同步到云端备用服务。':'确认后由本机为你保存个人记忆。')+
      '\n鸭仔，确认是我 '+code
  })
}

export function confirmPerson(db:DatabaseSync,app:string,room:number,member:string,code:string,now:number){
  const rejected='没有关联，请用本人账号核对自己私聊收到的最新确认码。'
  return transact(db,()=>{
    const r=db.prepare('SELECT * FROM hellos WHERE room=? AND member=? AND token=? AND issued BETWEEN ? AND ?')
      .get(room,member,hash(code),now-600000,now)
    if(!r||circle(db,app)!==room)return rejected
    const role=db.prepare('SELECT role FROM group_cast WHERE grant_id=? AND member=?').get(room,member)?.role??null
    if(r.role!==role)return rejected
    const who=db.prepare('SELECT name,paused FROM friends WHERE grant_id=? AND member=?').get(room,member)
    if(!role&&(!who?.name||who.paused))return rejected
    db.prepare('DELETE FROM linked_dm WHERE ticket IS NOT NULL AND issued<?').run(now-600000)
    const existing=db.prepare("SELECT id FROM grants WHERE app=? AND kind='dm' AND peer=?").get(app,r.peer)
    if(db.prepare('SELECT 1 FROM linked_dm WHERE (room=? AND member=? AND ticket IS NULL) OR dm=? UNION ALL SELECT 1 FROM guests WHERE (room=? AND member=?) OR dm=?')
      .get(room,member,existing?.id??-1,room,member,existing?.id??-1))return rejected
    if(existing&&(db.prepare('SELECT origin FROM memory_origin WHERE grant_id=?').get(existing.id)?.origin??existing.id)!==r.origin)return rejected
    const dm=existing?.id??db.prepare("INSERT INTO grants(app,kind,peer,created) VALUES(?,'dm',?,?)").run(app,r.peer,now).lastInsertRowid
    if(!existing)db.prepare('INSERT INTO memory_origin VALUES(?,?)').run(dm,r.origin)
    db.prepare('INSERT OR IGNORE INTO friends(grant_id,member,name) VALUES(?,?,?)').run(dm,r.sender,role??who!.name)
    if(role){
      db.prepare('INSERT INTO linked_dm(dm,sender,room,member,role,issued,share) VALUES(?,?,?,?,?,?,0)').run(dm,r.sender,room,member,role,now)
      db.prepare('INSERT OR IGNORE INTO sharing_denied VALUES(?,?)').run(dm,r.sender)
    }else db.prepare('INSERT INTO guests VALUES(?,?,?,?,?)').run(room,member,dm,r.sender,now)
    db.prepare('DELETE FROM hellos WHERE room=? AND (member=? OR peer=?)').run(room,member,r.peer)
    return '认出来啦，'+(role??who!.name)+'！以后从这里或私聊找我都行。'
  })
}

export function startWeb(db:DatabaseSync,app:string,now:number){
  const code='W-'+randomBytes(10).toString('hex')
  db.prepare('DELETE FROM web_proofs WHERE issued<?').run(now-8*3600000)
  db.prepare('INSERT INTO web_proofs(code,app,issued) VALUES(?,?,?)').run(hash(code),app,now)
  return code
}
export function confirmWeb(db:DatabaseSync,app:string,dm:number,code:string,now:number){
  const room=circle(db,app)
  const who=room&&[...people(db,room),...guests(db,room)].find(p=>p.dm===dm)
  if(!who)return '请先从本人私聊做一次自我介绍并完成群内核对。'
  const ok=db.prepare('UPDATE web_proofs SET dm=?,sender=?,confirmed=? WHERE code=? AND app=? AND dm IS NULL AND issued BETWEEN ? AND ?')
    .run(dm,who.sender,now,hash(code),app,now-300000,now).changes
  return ok?'已确认这次网页登录。用完记得关闭终端窗口。':'网页确认码无效或已过期。'
}
export function webPerson(db:DatabaseSync,app:string,code:string,now:number){
  const room=circle(db,app)
  const row=db.prepare('SELECT * FROM web_proofs WHERE code=? AND app=? AND confirmed BETWEEN ? AND ?').get(hash(code),app,now-8*3600000,now)
  if(!room||!row)return
  const found=people(db,room).find(p=>p.dm===row.dm&&p.sender===row.sender)
  const guest=guests(db,room).find(p=>p.dm===row.dm&&p.sender===row.sender)
  if(found||guest)return {dm:Number(row.dm),sender:String(row.sender),name:found?.role??guest!.name,room,owner:found?.role==='蛤蟆子'}
}
