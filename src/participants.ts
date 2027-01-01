import type { DatabaseSync } from 'node:sqlite'
import { eventFacts, eventClauses } from './episode.ts'

export const castNames=['师傅猫','蛤蟆子','鸭仔'] as const
export type Companion=typeof castNames[number]

// An edge refers to a particular note. The speaker is resolved from the
// note's owner at read time, never from a nickname or a second-hand claim.
export function tagPeople(db:DatabaseSync,id:number|bigint,body:string){
  db.prepare('DELETE FROM note_cast WHERE note=?').run(id)
  const present=castNames.filter(name=>body.includes(name))
  if(!present.length)return
  const clauses=eventClauses(body).map(eventFacts)
  const insert=db.prepare('INSERT INTO note_cast(note,role,together) VALUES(?,?,?)')
  for(const name of present){
    // A photo, a gift recipient or an unnamed "我们仨" is not a co-subject.
    const joined=clauses.some(facts=>facts&&facts.who.includes(name)&&!/^的/.test(facts.what))
    insert.run(id,name,joined?1:0)
  }
}

// Runs under Directory's startup transaction. Rebuild v2.8 notes once,
// independently from vocabulary upgrades. No foreign identities or text copied.
export function initPeople(db:DatabaseSync){
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='note_cast'").get())return
  db.exec(`CREATE TABLE note_cast(
    note INTEGER NOT NULL REFERENCES friend_notes(id) ON DELETE CASCADE,
    role TEXT NOT NULL, together INTEGER NOT NULL, PRIMARY KEY(note,role)
  ) WITHOUT ROWID;
  CREATE INDEX cast_lookup ON note_cast(role,together,note);`)
  for(const row of db.prepare("SELECT id,body FROM friend_notes WHERE kind='经历'").iterate())
    tagPeople(db,Number(row.id),String(row.body))
}

// Bind each role to the SAME authorized note, before ranking and LIMIT.
export function withPeople(roles:readonly Companion[]){
  return roles.map(()=>' AND EXISTS (SELECT 1 FROM note_cast c WHERE c.note=n.id AND c.role=? AND c.together=1)').join('')
}

export const trioCue=/(?:我们|咱们?)(?:仨|三个人?)/
export function trioPartners(self?:string){
  return self==='师傅猫'||self==='蛤蟆子'?castNames.filter(name=>name!==self):[]
}
export function namedCompanions(line:string){
  const names=/(?:和|跟|与)(?:师傅猫|蛤蟆子|鸭仔)(?:(?:还有|跟|与|和|、)(?:师傅猫|蛤蟆子|鸭仔))?/.exec(line.replaceAll(' ',''))?.[0]
  return castNames.filter(name=>names?.includes(name))
}
