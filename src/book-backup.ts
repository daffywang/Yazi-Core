import {albumRows} from './album-cache.ts'
import type { DatabaseSync } from 'node:sqlite'
import type { Life } from './lifetime.ts'
import { digest, parseBook, portableRows } from './lifetime-store.ts'

// Room hashes survive re-pairing on a new Mac. Never restore authority from a snapshot.
export type ArchivedBook={dm:string,room:string,sender:string,member:string,digest:string,updated:number,rows:Life[]}
export function archiveBook(db:DatabaseSync,app:string):ArchivedBook|undefined{
  const records=db.prepare(`SELECT d.peer AS dm,g.peer AS room,b.sender,b.member,b.digest,b.updated,b.data
    FROM (SELECT * FROM private_book UNION ALL SELECT * FROM book_escrow) b
    JOIN grants d ON b.dm=d.id JOIN grants g ON b.room=g.id WHERE d.app=? AND g.app=d.app`).all(app)
  if(records.length>1)throw Error('integrity')
  if(records.length){
    const {data,...meta}=records[0]
    return {...meta,rows:albumRows(db,String(data),String(meta.digest),true)} as ArchivedBook
  }
}
export function validateBook(b:ArchivedBook){
  if(!Array.isArray(b.rows)||!b.rows.length||b.rows.length>5000||!Number.isSafeInteger(b.updated)||b.updated<1)
    throw Error('integrity')
  const checked=parseBook(portableRows(b.rows).map(r=>JSON.stringify(r)).join('\n'))
  if(digest(checked)!==b.digest||JSON.stringify(checked.rows)!==JSON.stringify(b.rows))throw Error('integrity')
}
export function restoreBook(db:DatabaseSync,app:string,b:ArchivedBook){
  validateBook(b)
  const o=db.prepare(`SELECT d.id AS dm,g.id AS room,l.dm AS linked
    FROM grants d JOIN grants g ON g.app=d.app
    JOIN friends f ON d.id=f.grant_id AND f.member=?
    JOIN group_cast c ON c.grant_id=g.id AND c.member=? AND c.role='蛤蟆子'
    LEFT JOIN linked_dm l ON l.dm=d.id AND l.sender=f.member AND l.room=g.id
      AND l.member=c.member AND l.role=c.role AND l.ticket IS NULL
    WHERE d.app=? AND d.kind='dm' AND d.peer=? AND g.kind='group' AND g.peer=?`)
    .get(b.sender,b.member,app,b.dm,b.room)
  if(!o)throw Error('scope')
  const table=o.linked?'private_book':'book_escrow'
  db.prepare('INSERT INTO '+table+' VALUES(?,?,?,?,?,?,?)')
    .run(o.dm,b.sender,b.member,o.room,b.digest,JSON.stringify(b.rows),b.updated)
}
