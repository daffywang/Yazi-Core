import {createHash,randomBytes,randomInt} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {clean,introduction,isRole} from './friend-signals.ts'

const hash=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export function initPeople(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS circles(room INTEGER PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS introductions(
      token TEXT PRIMARY KEY, room INTEGER REFERENCES grants(id) ON DELETE CASCADE,
      member TEXT, role TEXT, peer TEXT, origin INTEGER,sender TEXT, issued INTEGER, event TEXT UNIQUE,
      credential TEXT UNIQUE, minted INTEGER, dm INTEGER REFERENCES grants(id) ON DELETE CASCADE,
      UNIQUE(room,peer), FOREIGN KEY(room,member) REFERENCES friends(grant_id,member) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS entrance_tokens(
      digest TEXT PRIMARY KEY,app TEXT,dm INTEGER REFERENCES grants(id) ON DELETE CASCADE,
      sender TEXT,room INTEGER,kind TEXT,issued INTEGER,UNIQUE(dm,kind));
    CREATE TABLE IF NOT EXISTS device_access(
      app TEXT PRIMARY KEY,dm INTEGER REFERENCES linked_dm(dm) ON DELETE CASCADE,sender TEXT,
      room INTEGER,member TEXT,issued INTEGER);
    CREATE TABLE IF NOT EXISTS device_events(id TEXT PRIMARY KEY,at INTEGER);
    CREATE TRIGGER IF NOT EXISTS invalidate_link_tokens AFTER DELETE ON linked_dm BEGIN
      DELETE FROM entrance_tokens WHERE dm=OLD.dm;
    END;
    CREATE TRIGGER IF NOT EXISTS reset_proposals AFTER UPDATE OF member ON group_cast BEGIN
      DELETE FROM introductions WHERE room=OLD.grant_id AND (member=OLD.member OR member=NEW.member);
    END;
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
    CREATE TRIGGER IF NOT EXISTS invalidate_guest_tokens AFTER DELETE ON guests BEGIN
      DELETE FROM entrance_tokens WHERE dm=OLD.dm;
    END;
    CREATE TRIGGER IF NOT EXISTS drop_mac_access AFTER DELETE ON gpt_policy BEGIN
      DELETE FROM device_access WHERE app=OLD.app;
      DELETE FROM entrance_tokens WHERE app=OLD.app AND kind='mac';
    END;
    -- v4.2 outstanding challenges and browser sessions cannot confer access.
    -- Existing completed QQ links stay in place.
    DROP TABLE IF EXISTS hellos;
    DELETE FROM linked_dm WHERE ticket IS NOT NULL;
    DELETE FROM web_proofs WHERE confirmed IS NULL;
    CREATE TABLE IF NOT EXISTS access_version(app_version INTEGER PRIMARY KEY);
    DELETE FROM web_proofs WHERE NOT EXISTS (SELECT 1 FROM access_version WHERE app_version=43);
    INSERT OR IGNORE INTO access_version VALUES(43);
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

const rejected='没有关联，请从本人新私聊重新申请，并使用原账号签发的最新令牌。'
const five=300000
const eight=8*3600000
const secret=(prefix:string)=>prefix+'-'+randomBytes(16).toString('hex')

// The request ID is not a credential. It binds the reply visible in a QQ
// group to one incoming private peer before the original member issues it.
export function greet(db:DatabaseSync,app:string,actor:string,raw:string,event:string,now:number){
  const explicit=/^关联群身份\s*(师傅猫|蛤蟆子)$/.exec(raw)?.[1]
  const intro=introduction(clean(raw))
  const name=explicit??(intro&&'name' in intro?intro.name:undefined)
  if(!name)return
  const active=circle(db,app)
  const room=active??(explicit?Number(db.prepare("SELECT id FROM grants WHERE app=? AND kind='group'").get(app)?.id):0)
  if(!room)return
  const peer=hash(app,'dm',actor)
  return transact(db,()=>{
    const current=db.prepare("SELECT id FROM grants WHERE app=? AND kind='dm' AND peer=?").get(app,peer)
    if(!active&&!current)return
    if(current&&(people(db,room).some(p=>p.dm===current.id)||guests(db,room).some(g=>g.dm===current.id)))return
    const cast=db.prepare('SELECT member,role FROM group_cast WHERE grant_id=? AND (role=? OR alias=? COLLATE NOCASE)').get(room,name,name)
    if(!cast&&(!active||isRole(name)))return
    const matches=cast?[cast]:db.prepare( `SELECT f.member FROM friends f LEFT JOIN group_cast c
      ON c.grant_id=f.grant_id AND c.member=f.member WHERE f.grant_id=? AND f.name=? COLLATE NOCASE
      AND f.paused=0 AND c.role IS NULL LIMIT 2`).all(room,name)
    if(matches.length!==1||!matches[0].member)return
    const member=matches[0].member
    if(db.prepare('SELECT 1 FROM linked_dm WHERE room=? AND member=? UNION ALL SELECT 1 FROM guests WHERE room=? AND member=?').get(room,member,room,member))return
    db.prepare('DELETE FROM introductions WHERE coalesce(minted,issued)<?').run(now-600000)
    const stamp=hash(app,actor,event)
    if(db.prepare('SELECT 1 FROM introductions WHERE event=?').get(stamp))return
    const origin=Number(current?(db.prepare('SELECT origin FROM memory_origin WHERE grant_id=?').get(current.id)?.origin??current.id):randomInt(1,2**46))
    const sender=hash(app,'dm-label',String(origin),actor)
    const request='R-'+randomBytes(10).toString('hex')
    db.prepare(`INSERT OR REPLACE INTO introductions(token,room,member,role,peer,origin,sender,issued,event,dm)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(hash(request),room,member,cast?.role??null,peer,origin,sender,now,stamp,current?.id??null)
    return '还没有关联。请在 10 分钟内用原账号回到群里，@鸭仔 并发送最后一行。只签发你自己申请的编号。'+
      (cast&&active?'关联后可按现有配置使用 GPT，私聊偏好默认保密。':'')+
      '\n鸭仔，签发私聊令牌 '+request
  })
}
export function mintDM(db:DatabaseSync,app:string,room:number,member:string,request:string,now:number){
  return transact(db,()=>{
    const r=db.prepare(`SELECT i.* FROM introductions i JOIN grants g ON g.id=i.room AND g.app=?
      WHERE i.room=? AND i.member=? AND i.token=? AND i.minted IS NULL AND i.issued BETWEEN ? AND ?`)
      .get(app,room,member,hash(request),now-600000,now)
    if(!r)return rejected
    const token=secret('T')
    db.prepare('UPDATE introductions SET credential=?,minted=? WHERE token=?').run(hash(token),now,r.token)
    return '只限发起申请的私聊，5 分钟内有效。请回到那个私聊发送最后一行，别转发给别人。\n确认身份 '+token
  })
}
export function redeemDM(db:DatabaseSync,app:string,actor:string,code:string,now:number){
  const peer=hash(app,'dm',actor)
  return transact(db,()=>{
    const r=db.prepare(`SELECT i.* FROM introductions i JOIN grants g ON g.id=i.room AND g.app=?
      WHERE i.peer=? AND i.credential=? AND i.minted BETWEEN ? AND ?`).get(app,peer,hash(code),now-five,now)
    if(!r)return rejected
    const {room,member}=r
    const role=db.prepare('SELECT role FROM group_cast WHERE grant_id=? AND member=?').get(room,member)?.role??null
    if(r.role!==role)return rejected
    const who=db.prepare('SELECT name,paused FROM friends WHERE grant_id=? AND member=?').get(room,member)
    if(!role&&(!who?.name||who.paused))return rejected
    const existing=db.prepare("SELECT id FROM grants WHERE app=? AND kind='dm' AND peer=?").get(app,peer)
    if((existing?.id??null)!==r.dm||(!existing||!role)&&circle(db,app)!==room)return rejected
    if(db.prepare(`SELECT 1 FROM linked_dm WHERE (room=? AND member=?) OR dm=?
      UNION ALL SELECT 1 FROM guests WHERE (room=? AND member=?) OR dm=?`)
      .get(room,member,existing?.id??-1,room,member,existing?.id??-1))return rejected
    if(existing&&(db.prepare('SELECT origin FROM memory_origin WHERE grant_id=?').get(existing.id)?.origin??existing.id)!==r.origin)return rejected
    const dm=existing?.id??db.prepare("INSERT INTO grants(app,kind,peer,created) VALUES(?,'dm',?,?)").run(app,peer,now).lastInsertRowid
    if(!existing)db.prepare('INSERT INTO memory_origin VALUES(?,?)').run(dm,r.origin)
    db.prepare('INSERT OR IGNORE INTO friends(grant_id,member,name) VALUES(?,?,?)').run(dm,r.sender,role??who!.name)
    if(role){
      db.prepare('INSERT INTO linked_dm(dm,sender,room,member,role,issued,share) VALUES(?,?,?,?,?,?,0)').run(dm,r.sender,room,member,role,now)
      db.prepare('INSERT OR IGNORE INTO sharing_denied VALUES(?,?)').run(dm,r.sender)
    }else db.prepare('INSERT INTO guests VALUES(?,?,?,?,?)').run(room,member,dm,r.sender,now)
    db.prepare('DELETE FROM introductions WHERE room=? AND (member=? OR peer=?)').run(room,member,peer)
    return '认出来啦，'+(role??who!.name)+'！已关联，私聊偏好默认保密。'
  })
}

function known(db:DatabaseSync,app:string,dm:number){
  const room=circle(db,app)
  if(!room)return
  const person=people(db,room).find(p=>p.dm===dm)
  if(person)return {room,dm,sender:person.sender,name:person.role,owner:person.role==='蛤蟆子'}
  const guest=guests(db,room).find(g=>g.dm===dm)
  if(guest)return {room,dm,sender:guest.sender,name:guest.name,owner:false}
}
function primary(db:DatabaseSync,app:string,dm:number){
  return db.prepare(`SELECT l.member FROM linked_dm l JOIN gpt_policy p ON p.grant_id=l.dm AND p.group_id=l.room
    JOIN circles c ON c.room=l.room JOIN group_cast g ON g.grant_id=l.room AND g.role=l.role AND g.member=l.member
    WHERE p.app=? AND l.dm=? AND l.role='蛤蟆子' AND l.ticket IS NULL`).get(app,dm)
}
export function mintPrivate(db:DatabaseSync,app:string,dm:number,kind:'web'|'mac',now:number){
  return transact(db,()=>{
    const person=known(db,app,dm)
    if(!person||kind==='mac'&&(!person.owner||!primary(db,app,dm)))return '这个账号没有该权限。'
    const code=secret(kind==='web'?'W':'M')
    db.prepare('DELETE FROM entrance_tokens WHERE issued<?').run(now-five)
    db.prepare('INSERT OR REPLACE INTO entrance_tokens VALUES(?,?,?,?,?,?,?)')
      .run(hash(code),app,dm,person.sender,person.room,kind,now)
    return (kind==='web'?'仅在本人打开的本机网页输入。':'仅在本人 Mac 终端输入，授权本人私聊控制 8 小时。')+'5 分钟内一次有效，请勿转发。\n'+code
  })
}
export function redeemLocal(db:DatabaseSync,app:string,kind:'web'|'mac',code:string,now:number,ownerOnly=false){
  return transact(db,()=>{
    const row=db.prepare('SELECT * FROM entrance_tokens WHERE digest=? AND app=? AND kind=? AND issued BETWEEN ? AND ?')
      .get(hash(code),app,kind,now-five,now)
    if(!row)return
    const p=known(db,app,Number(row.dm))
    if(!p||p.room!==row.room||p.sender!==row.sender||ownerOnly&&!p.owner)return
    if(kind==='mac'){
      const who=primary(db,app,p.dm)
      if(!p.owner||!who)return
      db.prepare('INSERT OR REPLACE INTO device_access VALUES(?,?,?,?,?,?)').run(app,p.dm,p.sender,p.room,who.member,now)
    }
    db.prepare('DELETE FROM entrance_tokens WHERE digest=?').run(row.digest)
    if(kind==='mac')return 'enabled'
    const session=randomBytes(32).toString('hex')
    db.prepare('DELETE FROM web_proofs WHERE confirmed<?').run(now-eight)
    db.prepare('INSERT INTO web_proofs VALUES(?,?,?,?,?,?)').run(hash(session),app,now,p.dm,p.sender,now)
    return session
  })
}
export function webPerson(db:DatabaseSync,app:string,code:string,now:number){
  const row=db.prepare('SELECT * FROM web_proofs WHERE code=? AND app=? AND confirmed BETWEEN ? AND ?').get(hash(code),app,now-eight,now)
  if(!row)return
  const p=known(db,app,Number(row.dm))
  if(p?.sender===row.sender)return p
}

export function deviceState(db:DatabaseSync,app:string,now:number){
  const a=db.prepare('SELECT * FROM device_access WHERE app=? AND issued BETWEEN ? AND ?').get(app,now-eight,now)
  if(a&&primary(db,app,Number(a.dm))?.member===a.member)return {dm:Number(a.dm),until:Number(a.issued)+eight}
}
export function disableDevice(db:DatabaseSync,app:string){
  transact(db,()=>{
    db.prepare("DELETE FROM entrance_tokens WHERE app=? AND kind='mac'").run(app)
    db.prepare('DELETE FROM device_access WHERE app=?').run(app)
  })
}
export function claimDevice(db:DatabaseSync,app:string,dm:number,event:string,stamp:number,now:number){
  return transact(db,()=>{
    const state=deviceState(db,app,now)
    if(state?.dm!==dm||stamp<Math.floor((state.until-eight)/1000)*1000||stamp>now+5000||now-stamp>30000)return false
    db.prepare('DELETE FROM device_events WHERE at<?').run(now-120000)
    return !!db.prepare('INSERT OR IGNORE INTO device_events VALUES(?,?)').run(hash(app,dm+'',event),now).changes
  })
}
