import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { Detail } from './friend-signals.ts'
import type { Link } from './linked-memory.ts'

type Audience=[number,string]|{link:Link,mineOnly?:boolean,role?:string}
export type Note=Detail&{id:number,at:number,mine:number|null,role:string|null,score:number}
export type Query={
  match?:string,contains?:string,kinds?:Detail['kind'][],shape?:'together'|'gift',
  oldest?:boolean,limit:number,offset?:number,forModel?:boolean
}

// Consecutive character pairs allow local Chinese lookup without an external
// tokenizer. Keep common question words out of ranking, but index them for
// literal keyword searches. Do not assemble all of a person's notes in JS.
const filler=/鸭仔|还记得|记不记得|记得|最早|第一次|上一次|上次|最近|之前|以前|那时候|那次|那年|刚才|今天|昨天|那天|我们|你们|咱们|大家|和你|跟你|你和我|一起|群聊|群里|私聊|喜欢|偏好|爱吃|讨厌|不吃|什么|哪些|哪里|怎么|哪儿|谁的|是否|聊过|做过|去过|吃过|发生|经历|的事|那件事|带了|拿了|送了|吃了|去了|说了|做了|玩了|我在|你在|我去|我的|我和|我跟|请问|告诉我/g
function pairs(text:string,query=false){
  const words=new Set<string>()
  for(const part of text.toLowerCase().match(/[\p{L}\d]+/gu)??[]){
    const chars=Array.from(part)
    for(let i=1;i<chars.length;i++) words.add(chars[i-1]+chars[i])
    if(query) for(const c of chars) words.add(c)
  }
  return words
}
export function indexNote(db:DatabaseSync,id:number|bigint,grant:number,note:Pick<Detail,'body'|'subject'>){
  const terms=pairs(note.body+' '+note.subject)
  if(Array.from(note.subject).length===1) terms.add(note.subject.toLowerCase())
  db.prepare('INSERT INTO recall_terms(note_id,grant_id,term) SELECT ?,?,value FROM json_each(?)')
    .run(id,grant,JSON.stringify([...terms]))
}

export function initArchive(db:DatabaseSync){
  // Directory holds BEGIN IMMEDIATE. A failed backfill rolls back both schema
  // and index rows, without rewriting note IDs, privacy flags or timestamps.
  const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recall_terms'").get()
  if(exists) return
  db.exec(`
    CREATE INDEX notes_by_room ON friend_notes(grant_id,id);
    CREATE INDEX notes_by_subject ON friend_notes(grant_id,member,subject);
    CREATE INDEX notes_by_kind ON friend_notes(grant_id,member,kind,id);
    CREATE INDEX notes_by_content ON friend_notes(grant_id,member,body);
    CREATE TABLE recall_terms(
      note_id INTEGER NOT NULL REFERENCES friend_notes(id) ON DELETE CASCADE,
      grant_id INTEGER NOT NULL, term TEXT NOT NULL,
      PRIMARY KEY(note_id,term)
    ) WITHOUT ROWID;
    CREATE INDEX find_term ON recall_terms(grant_id,term,note_id);
  `)
  for(const n of db.prepare('SELECT id,grant_id,body,subject FROM friend_notes').iterate())
    indexNote(db,Number(n.id),Number(n.grant_id),{body:String(n.body),subject:String(n.subject)})
}

// Every path, including ranked and literal search, applies the speaker or
// linked room restriction in SQL before pagination and before returning text.
export function readNotes(db:DatabaseSync,scope:Audience,q:Query):Note[]{
  const mine=Array.isArray(scope)
  const grant=mine?scope[0]:scope.link.room
  const member=mine?scope[1]:scope.link.member
  const fields=mine?'NULL AS mine,NULL AS role':'n.member=? AS mine,c.role'
  const args:SQLInputValue[]=mine?[]:[member]
  const where=['n.grant_id=?']
  args.push(grant)
  let join=''
  if(mine||scope.mineOnly){
    where.push('n.member=?')
    args.push(member)
  }
  if(!mine){
    join=' JOIN friends f ON f.grant_id=n.grant_id AND f.member=n.member AND f.paused=0 LEFT JOIN group_cast c ON c.grant_id=n.grant_id AND c.member=n.member'
    if(scope.role){
      where.push('c.role=?')
      args.push(scope.role)
    }
  }
  if(q.forModel)where.push('NOT EXISTS(SELECT 1 FROM note_privacy p WHERE p.id=n.id)')
  if(q.kinds?.length){
    where.push('n.kind IN ('+q.kinds.map(()=>'?').join(',')+')')
    args.push(...q.kinds)
  }
  if(q.shape){
    const words=q.shape==='gift'?['带','拿','送']:['一起','咱','我们','和你','跟你']
    where.push('('+words.map(()=>'instr(n.body,?)>0').join(' OR ')+')')
    args.push(...words)
  }
  let rank='0',group='',source='friend_notes n',order='n.id'
  if(q.contains){
    // A pair narrows the candidate set. instr verifies the entire literal,
    // including SQL wildcards, punctuation or a single search character.
    const first=pairs(q.contains).values().next().value
    if(first){
      source='recall_terms t CROSS JOIN friend_notes n ON n.id=t.note_id'
      order='t.note_id'
      where.push('t.grant_id=? AND t.term=?')
      args.push(grant,first)
    }
    where.push('instr(lower(n.body),lower(?))>0')
    args.push(q.contains)
  }else if(q.match!==undefined){
    const terms=pairs(q.match.slice(0,2000).replace(filler,' '),true)
    if(!terms.size) return []
    rank='COUNT(*) + CASE WHEN length(n.subject)>1 AND instr(lower(?),lower(n.subject))>0 THEN 100 ELSE 0 END'
    args.unshift(q.match)
    join+=' JOIN recall_terms t ON t.note_id=n.id'
    where.push('t.grant_id=? AND t.term IN (SELECT value FROM json_each(?))')
    args.push(grant,JSON.stringify([...terms]))
    group=' GROUP BY n.id'
  }
  args.push(q.limit,q.offset??0)
  return db.prepare(`SELECT ${rank} AS score,n.id,n.kind,n.subject,n.body,n.at,${fields}
    FROM ${source} ${join} WHERE ${where.join(' AND ')}${group}
    ORDER BY ${group?'score DESC,':''}${order} ${q.oldest?'ASC':'DESC'} LIMIT ? OFFSET ?`).all(...args) as Note[]
}

export const archiveCommand=/^(?:更正自动记忆|查(?:询|看|找)?(?:群聊)?回忆|(?:我的|查看)(?:自动记忆|共同回忆)|群聊回忆)/
export function pageOffset(page:number){
  const offset=(page-1)*7
  return Number.isSafeInteger(offset)&&offset>=0?offset:undefined
}
