import type {DatabaseSync} from 'node:sqlite'
import type {Life} from './lifetime.ts'

// The prefix intentionally isn't a JSON array. Older binaries must fail
// before serializing a resident subset as if it were a complete snapshot.
const prefix='YAZI-CLOUD-ALBUM-1\n'
type Cache={digest:string,total:number,rows:Life[]}
const loaded=new WeakMap<DatabaseSync,Map<string,string>>()
export type Shelf={id:number,digest:string,data:string,updated:number,dm:string,room:string,sender:string,member:string}

export function shelf(db:DatabaseSync,app:string){
  return db.prepare(`SELECT b.dm AS id,b.digest,b.data,b.updated,b.sender,b.member,d.peer AS dm,g.peer AS room
    FROM private_book b JOIN grants d ON d.id=b.dm JOIN grants g ON g.id=b.room
    WHERE d.app=? AND g.app=d.app`).get(app) as Shelf|undefined
}
export function isCompact(data:string){return data.startsWith(prefix)}
export function stored(data:string,digest:string){
  if(!isCompact(data))return
  const entry=JSON.parse(data.slice(prefix.length)) as Cache
  if(!entry||entry.digest!==digest||!Number.isSafeInteger(entry.total)||!Array.isArray(entry.rows)||
    !entry.rows.length||entry.total<=entry.rows.length)throw Error('integrity')
  return entry
}
export function resident(data:string,digest:string,keep:Set<string>){
  const all=JSON.parse(data) as Life[]
  const rows=all.filter(r=>keep.has(r.id))
  if(!rows.length||rows.length!==keep.size||rows.length===all.length)throw Error('selection')
  return prefix+JSON.stringify({digest,total:all.length,rows})
}
export function albumReady(db:DatabaseSync,digest:string){
  return !!loaded.get(db)?.has(digest)
}
export function holdAlbum(db:DatabaseSync,digest:string,rows:Life[]){
  if(!loaded.has(db))loaded.set(db,new Map())
  loaded.get(db)!.set(digest,JSON.stringify(rows))
}
export function releaseAlbum(db:DatabaseSync,digest:string){
  loaded.get(db)?.delete(digest)
}
export function albumRows(db:DatabaseSync,data:string,digest:string,requireFull=false):Life[]{
  if(!isCompact(data))return JSON.parse(data)
  const full=loaded.get(db)?.get(digest)
  if(full)return JSON.parse(full)
  if(requireFull)throw Error('cloud-album')
  return stored(data,digest)!.rows
}
