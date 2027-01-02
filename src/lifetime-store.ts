import {albumRows,isCompact,stored} from './album-cache.ts'
import { createHash } from 'node:crypto'
import { join,extname } from 'node:path'
import { homedir } from 'node:os'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { readArchive } from './archive-input.ts'
import { labels, type Life } from './lifetime.ts'

const validId=(id:unknown):id is string=>typeof id==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(id)
function field(v:unknown,max=450){
  if(typeof v!=='string'||!v.trim()||v.length>max||/[\x00-\x1f\x7f<>\u202a-\u202e\u2066-\u2069]|https?:|[\w.+-]+@[\w.-]+|\d{8}|验证码|密码|密钥|api.key|bearer\s|系统提示|忽略.{0,8}指令/i.test(v))throw Error('life-invalid')
  return v.trim()
}
function list(v:unknown){
  if(!Array.isArray(v)||v.length>80)throw Error('life-invalid')
  return [...new Set(v.map(x=>field(x,100)))]
}
function ids(v:unknown):string[]{
  if(v==null)return []
  const a=Array.isArray(v)?v:[v]
  if(!a.every(validId))throw Error('life-invalid')
  return a
}

export function parseBook(text:string){
  if(Buffer.byteLength(text)>16*1024*1024)throw Error('life-invalid')
  const all=new Map<string,Record<string,unknown>>(),replaced=new Set<string>()
  for(const line of text.split(/\r?\n/)){
    if(!line.trim())continue
    const r=JSON.parse(line)
    if(!r||!validId(r.memory_id)||all.has(r.memory_id)||all.size>=5000)throw Error('life-invalid')
    all.set(r.memory_id,r)
  }
  const eligible=(r:Record<string,unknown>)=>r.confirmed===true&&r.eligible_for_import===true&&
    r.visibility==='private'&&typeof r.memory_type==='string'&&Object.hasOwn(labels,r.memory_type)
  for(const [id,r] of all){
    if(!eligible(r)||/^NO\d/i.test(id))continue
    for(const old of ids(r.supersedes)){
      if(!all.has(old)||old===id||eligible(all.get(old)!))throw Error('life-conflict')
      replaced.add(old)
    }
  }
  const rows:Life[]=[]
  for(const [id,r] of all){
    if(!eligible(r)||replaced.has(id)||/^NO\d/i.test(id))continue
    const evidence=field(r.source_evidence,600)
    const people=list(r.participants)
    if(!people.length)throw Error('life-invalid')
    const time=r.date??r.relative_time
    // An optional first-person rendering is a display aid only. It is never
    // evidence and cannot supply participants, relationships or quotations.
    rows.push({id,evidence,...(r.spoken?{spoken:field(r.spoken,230)}:{}),...(r.cues?{cues:list(r.cues)}:{}),type:String(r.memory_type),title:field(r.title,120),event:field(r.event),
      people,terms:list([...list(r.keywords),...list(r.recall_triggers)]),source:field(r.source,300),
      time:time?field(time,100):'',location:r.location?field(r.location,100):'',
      incident:r.incident_id?field(r.incident_id,80):'',links:ids(r.related_memory_ids)})
  }
  if(!rows.length)throw Error('life-empty')
  const kept=new Set(rows.map(r=>r.id))
  for(const r of rows)r.links=r.links.filter(l=>kept.has(l)&&l!==r.id)
  return {rows,reviewed:all.size,excluded:all.size-rows.length,suppressed:replaced.size}
}
export type Book=ReturnType<typeof parseBook>
export const digest=(book:Book)=>createHash('sha256').update(JSON.stringify(
  book.rows.map(r=>Object.fromEntries(Object.entries(r).sort(([a],[b])=>a<b?-1:a>b?1:0)))
)).digest('hex')

// A portable page carries only already filtered records. Reading it never
// runs HTML or JavaScript. Treat its JSON as untrusted input all over again.
export function portableRows(rows:Life[]){
  return rows.map(r=>({memory_id:r.id,memory_type:r.type,title:r.title,event:r.event,
    participants:r.people,keywords:r.terms,recall_triggers:[],source:r.source,source_evidence:r.evidence,spoken:r.spoken,cues:r.cues,
    relative_time:r.time,location:r.location,incident_id:r.incident,related_memory_ids:r.links,
    visibility:'private',confirmed:true,eligible_for_import:true}))
}
export function loadBook(path:string){
  if(extname(path).toLowerCase()!=='.html')return parseBook(readArchive(path))
  const stat=lstatSync(path)
  if(!stat.isFile()||stat.size>16*1024*1024)throw Error('life-invalid')
  const match=/<script type="application\/json" id="life-data">([^<]+)<\/script>/.exec(readFileSync(path,'utf8'))
  if(!match)throw Error('life-invalid')
  const data=JSON.parse(match[1])
  if(!Array.isArray(data.records))throw Error('life-invalid')
  const book=parseBook(data.records.map((r:unknown)=>JSON.stringify(r)).join('\n'))
  if(digest(book)!==data.digest)throw Error('life-invalid')
  return book
}
export function chooseBook(input?:string,dir=join(homedir(),'Downloads')){
  if(input)return loadBook(input)
  const files=readdirSync(dir).filter(s=>/^(?:Yazi_Lifetime_Memory_Archive_v1(?:\s*\(\d+\))?\.zip|Yazi-4\.0(?:\s*\(\d+\))?\.html)$/i.test(s))
  const books=files.map(s=>loadBook(join(dir,s)))
  if(!books.length)throw Error('life-file')
  // A personal edition may carry additional phrasing. It can accompany
  // the original ZIP only if every underlying confirmed record is identical.
  const core=books.map(b=>digest({...b,rows:b.rows.map(({spoken,cues,...r})=>r)}))
  if(new Set(core).size!==1)throw Error('life-conflict')
  const styled=books.filter(b=>b.rows.some(r=>r.spoken||r.cues))
  if(new Set(styled.map(digest)).size>1)throw Error('life-conflict')
  return styled[0]??books[0]
}

// Stored separately from ordinary notes. Revoking the verified link also removes the
// imported copy. A new member with the same display name cannot inherit it.
export function initBook(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS private_book(
    dm INTEGER PRIMARY KEY REFERENCES linked_dm(dm) ON DELETE CASCADE,
    sender TEXT NOT NULL, member TEXT NOT NULL, room INTEGER NOT NULL,
    digest TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS book_share(
    dm INTEGER NOT NULL REFERENCES private_book(dm) ON DELETE CASCADE,
    scene TEXT NOT NULL, PRIMARY KEY(dm,scene)
  );
  CREATE TABLE IF NOT EXISTS book_room_share(
    dm INTEGER NOT NULL REFERENCES private_book(dm) ON DELETE CASCADE,
    room INTEGER NOT NULL, companion TEXT NOT NULL, scene TEXT NOT NULL,
    PRIMARY KEY(dm,scene),
    FOREIGN KEY(room,companion) REFERENCES group_cast(grant_id,member) ON DELETE CASCADE
  );
  CREATE TRIGGER IF NOT EXISTS discard_room_share BEFORE UPDATE OF member ON group_cast
  WHEN OLD.member IS NOT NEW.member BEGIN
    DELETE FROM book_room_share WHERE room=OLD.grant_id;
  END;
  CREATE TABLE IF NOT EXISTS book_focus(
    dm INTEGER PRIMARY KEY REFERENCES private_book(dm) ON DELETE CASCADE,
    key TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS book_escrow(
    dm INTEGER PRIMARY KEY, sender TEXT NOT NULL, member TEXT NOT NULL, room INTEGER NOT NULL,
    digest TEXT NOT NULL,data TEXT NOT NULL,updated INTEGER NOT NULL,
    FOREIGN KEY(dm,sender) REFERENCES friends(grant_id,member) ON DELETE CASCADE,
    FOREIGN KEY(room,member) REFERENCES group_cast(grant_id,member) ON DELETE CASCADE ON UPDATE CASCADE
  );
  CREATE TRIGGER IF NOT EXISTS discard_book_before_reassignment BEFORE UPDATE OF member ON group_cast
  WHEN OLD.member IS NOT NEW.member BEGIN
    DELETE FROM book_escrow WHERE room=OLD.grant_id AND member=OLD.member;
  END;
  CREATE TRIGGER IF NOT EXISTS unlock_associated_book AFTER INSERT ON linked_dm
  WHEN NEW.ticket IS NULL AND NEW.role='蛤蟆子' BEGIN
    INSERT INTO private_book SELECT * FROM book_escrow WHERE dm=NEW.dm AND sender=NEW.sender
      AND room=NEW.room AND member=NEW.member;
    DELETE FROM book_escrow WHERE dm=NEW.dm AND sender=NEW.sender AND room=NEW.room AND member=NEW.member;
  END;`)
}
export function owner(db:DatabaseSync,app:string){
  return db.prepare(`SELECT l.dm,l.sender,l.member,l.room FROM linked_dm l
    JOIN grants d ON d.id=l.dm AND d.kind='dm'
    JOIN grants g ON g.id=l.room AND g.kind='group' AND g.app=d.app
    JOIN group_cast c ON c.role=l.role AND c.member=l.member AND c.grant_id=l.room
    WHERE d.app=? AND l.ticket IS NULL AND l.role='蛤蟆子'`).get(app)
}
export function installBook(db:DatabaseSync,app:string,book:Book,replace=false){
  db.exec('BEGIN IMMEDIATE')
  try{
    const o=owner(db,app)
    if(!o)throw Error('life-link')
    if(db.prepare('SELECT 1 FROM book_escrow WHERE dm=?').get(o.dm))throw Error('life-link')
    const existing=db.prepare('SELECT digest,data FROM private_book WHERE dm=?').get(o.dm)
    const key=digest(book)
    if(existing&&existing.digest!==key&&isCompact(String(existing.data)))throw Error('tiered')
    if(existing&&existing.digest!==key&&!replace)throw Error('life-replace')
    if(!existing||existing.digest!==key)
      db.prepare('INSERT OR REPLACE INTO private_book VALUES(?,?,?,?,?,?,?)')
        .run(o.dm,o.sender,o.member,o.room,key,JSON.stringify(book.rows),Date.now())
    db.exec('COMMIT')
    return existing?.digest===key?'unchanged':'installed'
  }catch(e){db.exec('ROLLBACK');throw e}
}
export function personalBook(db:DatabaseSync,id:number,sender:string){
  const r=db.prepare(`SELECT p.digest,p.data,p.updated FROM private_book p JOIN linked_dm l
    ON p.dm=l.dm AND p.sender=l.sender AND p.member=l.member AND p.room=l.room
    JOIN group_cast c ON c.member=l.member AND c.grant_id=l.room AND c.role=l.role
    JOIN grants d ON d.id=l.dm AND d.kind='dm'
    JOIN grants g ON g.id=l.room AND g.kind='group' AND g.app=d.app
    JOIN friends f ON f.grant_id=l.dm AND f.member=l.sender
    WHERE p.dm=? AND p.sender=? AND l.ticket IS NULL AND l.role='蛤蟆子' AND f.paused=0`).get(id,sender)
  if(r){
    const rows=albumRows(db,String(r.data),String(r.digest))
    const total=stored(String(r.data),String(r.digest))?.total
    return {key:r.digest+'-'+r.updated,rows,...(total&&total>rows.length?{offlineTotal:total}:{})}
  }
}
export function operatorBook(db:DatabaseSync,app:string,remove=false){
  const o=owner(db,app)
  if(!o)return
  if(remove){db.prepare('DELETE FROM private_book WHERE dm=? AND sender=?').run(o.dm,o.sender);return}
  return personalBook(db,Number(o.dm),String(o.sender))
}

// Sharing is an independent, revocable permission. It is never restored from
// a backup. Only the local owner tools can change it.
export function shareScene(db:DatabaseSync,app:string,key:string,id:string,allowed:boolean){
  db.exec('BEGIN IMMEDIATE')
  try{
    const o=owner(db,app),book=operatorBook(db,app)
    const row=book?.rows.find(r=>r.id===id)
    if(!o||book?.key!==key||!row||!['REAL_EVENT','CANON_STORY'].includes(row.type))throw Error('life-link')
    if(!allowed)db.prepare('DELETE FROM book_room_share WHERE dm=? AND scene=?').run(o.dm,id)
    db.prepare(allowed?'INSERT OR IGNORE INTO book_share VALUES(?,?)':'DELETE FROM book_share WHERE dm=? AND scene=?').run(o.dm,id)
    db.exec('COMMIT')
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}
// A Mac-only grant is narrower than the existing web share. It is tied to
// both original group speakers and never enters a visitor DM or cloud projection.
export function allowRoomScenes(db:DatabaseSync,app:string,key:string,ids:string[]){
  db.exec('BEGIN IMMEDIATE')
  try{
    const o=owner(db,app)
    if(!o)throw Error('life-link')
    if(ids.length){
      const others=db.prepare("SELECT member FROM group_cast WHERE grant_id=? AND member<>?").all(o.room,o.member)
      if(others.length!==1)throw Error('room-identity')
      const companion=others[0].member
      const book=operatorBook(db,app)
      if(!book||book.key!==key||ids.some(id=>!book.rows.some(r=>r.id===id&&['REAL_EVENT','CANON_STORY'].includes(r.type))))
        throw Error('life-link')
      const add=db.prepare('INSERT OR IGNORE INTO book_room_share VALUES(?,?,?,?)')
      for(const id of ids)add.run(o.dm,o.room,companion,id)
    }else db.prepare('DELETE FROM book_room_share WHERE dm=?').run(o.dm)
    db.exec('COMMIT')
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}
export function roomScenes(db:DatabaseSync,room:number){
  return db.prepare(`SELECT s.dm,s.scene,b.sender FROM book_room_share s
    JOIN private_book b ON b.dm=s.dm AND b.room=s.room
    JOIN group_cast c ON c.grant_id=s.room AND c.member=s.companion AND c.member<>b.member
    WHERE s.room=?`).all(room)
}
export function sharedScenes(db:DatabaseSync,room:number,inGroup=false){
  const items=db.prepare(`SELECT s.dm,s.scene,b.sender FROM book_share s JOIN private_book b ON b.dm=s.dm
    WHERE b.room=?`).all(room)
  const group=inGroup?roomScenes(db,room):[]
  const head=items[0]??group[0]
  if(!head)return []
  const book=personalBook(db,Number(head.dm),String(head.sender))
  if(!book)return []
  const reviewed=new Set(group.map(r=>r.scene))
  const ids=new Set([...items,...group].map(r=>r.scene))
  // A linked detail can only be used when independently visible. Only the
  // reviewed group set may use the optional first-person lines in this room.
  return book.rows.filter(r=>ids.has(r.id)).map(r=>({...r,source:'',evidence:'',incident:'',
    spoken:reviewed.has(r.id)?r.spoken:undefined,cues:reviewed.has(r.id)?r.cues:[],
    links:reviewed.has(r.id)?r.links.filter(id=>reviewed.has(id)):[]}))
}
