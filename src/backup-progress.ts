import type { DatabaseSync } from 'node:sqlite'
import { client,sha } from './cloud-wire.ts'
import { partBytes } from './snapshot-parts.ts'

type Wire=ReturnType<typeof client>
type Packet={rev:number,hash:string,sealed:string,digest:string,started:number,next:number}
// The v2.3 Worker accepts parts younger than 30 minutes. Allow ten minutes
// for the remaining requests, and start a new batch if the clock went back.
const usable=(p:{started:number},now:number)=>now>=p.started&&now-p.started<20*60000

export class BackupProgress {
  private db:DatabaseSync
  private app:string
  constructor(db:DatabaseSync,app:string){
    this.db=db
    this.app=app
    // Keep the large immutable packet separate from the tiny, frequently
    // updated cursor. Neither table is part of a memory export.
    db.exec(`
      CREATE TABLE IF NOT EXISTS backup_upload(
        app TEXT PRIMARY KEY REFERENCES cloud_state(app) ON DELETE CASCADE,
        rev INTEGER NOT NULL,hash TEXT NOT NULL,sealed TEXT NOT NULL,
        digest TEXT UNIQUE NOT NULL,started INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS backup_cursor(
        digest TEXT PRIMARY KEY REFERENCES backup_upload(digest) ON DELETE CASCADE,
        next INTEGER NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS invalidate_backup_progress AFTER UPDATE OF version ON memory_generation
      BEGIN DELETE FROM backup_upload; END;
      CREATE TRIGGER IF NOT EXISTS clear_backup_progress AFTER UPDATE OF enabled,rev ON cloud_state
      WHEN NEW.enabled=0 OR NEW.rev<>OLD.rev
      BEGIN DELETE FROM backup_upload WHERE app=NEW.app; END;
    `)
  }
  status(){
    const row=this.db.prepare(`SELECT rev,started,length(sealed) AS bytes,coalesce(next,0) AS next
      FROM backup_upload LEFT JOIN backup_cursor USING(digest) WHERE app=?`).get(this.app) as
      {rev:number,started:number,bytes:number,next:number}|undefined
    if(!row)return
    return {rev:row.rev,next:row.next,total:Math.ceil(row.bytes/partBytes),resumable:usable(row,Date.now())}
  }
  async upload(wire:Wire,data:string,rev:number,current:()=>boolean){
    const hash=sha(data)
    const discard=(digest:string)=>this.db.prepare('DELETE FROM backup_upload WHERE app=? AND digest=?').run(this.app,digest)
    let packet=this.db.prepare(`SELECT rev,hash,sealed,digest,started,coalesce(next,0) AS next
      FROM backup_upload LEFT JOIN backup_cursor USING(digest) WHERE app=?`).get(this.app) as Packet|undefined
    if(packet){
      let match=packet.rev===rev&&hash===packet.hash&&usable(packet,Date.now())&&
        packet.digest===sha(packet.sealed)&&Number.isSafeInteger(packet.next)&&packet.next>=0&&
        packet.next<=Math.ceil(packet.sealed.length/partBytes)
      // A cursor alone must never authorize publishing stale or corrupt bytes.
      if(match)try{
        match=await wire.open(packet.sealed,{rev,digest:packet.digest,updated:0})===data
      }catch{match=false}
      if(!match){discard(packet.digest);packet=undefined}
    }
    if(!packet){
      const sealed=await wire.seal(data,rev)
      if(sealed.length<=partBytes)return wire.upload(sealed,rev,current)
      if(!current())throw Error('changed')
      packet={rev,hash,sealed,digest:sha(sealed),started:Date.now(),next:0}
      const saved=this.db.prepare(`INSERT OR IGNORE INTO backup_upload
        SELECT app,?,?,?,?,? FROM cloud_state WHERE app=? AND pub=? AND enabled=1 AND rev=?`)
        .run(rev,hash,sealed,packet.digest,packet.started,this.app,wire.pub,rev-1)
      if(!saved.changes)throw Error('busy')
    }
    const {digest,sealed,next}=packet
    const active=()=>current()&&!!this.db.prepare('SELECT 1 FROM backup_upload WHERE app=? AND digest=?').get(this.app,digest)
    try{
      return await wire.upload(sealed,rev,active,{next,accepted:slot=>{
        // The caller might have paused backups or changed notes during I/O.
        const result=this.db.prepare(`INSERT INTO backup_cursor(digest,next)
          SELECT digest,? FROM backup_upload WHERE app=? AND digest=?
          ON CONFLICT(digest) DO UPDATE SET next=max(next,excluded.next)`).run(slot,this.app,digest)
        if(!result.changes)throw Error('changed')
      }})
    }catch(e){
      if(e instanceof Error&&['conflict','integrity'].includes(e.message))discard(digest)
      throw e
    }
  }
}
