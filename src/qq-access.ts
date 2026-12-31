import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'

export type Kind='dm'|'group'
export type GPTMode='manual'|'auto'
type Grant={id:number,kind:Kind,created:number}
const hash=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')

// No credentials or conversations. Store hashed IDs, grants and quota metadata only.
export class Directory {
  private db:DatabaseSync
  private app:string
  constructor(path:string,app:string){
    if(!app) throw Error('missing bot')
    this.app=hash('bot',app)
    this.db=new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA secure_delete=ON;
      PRAGMA foreign_keys=ON;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS grants (
        id INTEGER PRIMARY KEY AUTOINCREMENT, app TEXT NOT NULL, kind TEXT NOT NULL,
        peer TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(app,kind,peer)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_room ON grants(app) WHERE kind='group';
      CREATE TABLE IF NOT EXISTS gpt_policy (
        version INTEGER PRIMARY KEY AUTOINCREMENT, app TEXT NOT NULL UNIQUE,
        grant_id INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
        cap INTEGER NOT NULL CHECK(cap BETWEEN 1 AND 100), since INTEGER NOT NULL,
        mode TEXT NOT NULL DEFAULT 'manual' CHECK(mode IN ('manual','auto'))
      );
      CREATE TABLE IF NOT EXISTS gpt_calls (
        app TEXT NOT NULL, digest TEXT PRIMARY KEY, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS gpt_window ON gpt_calls(app,at);
      CREATE TABLE IF NOT EXISTS invites (
        app TEXT NOT NULL,kind TEXT NOT NULL, digest TEXT PRIMARY KEY, expires INTEGER NOT NULL
      );
    `)
    // An existing prefix-only grant must never silently start forwarding messages.
    if(!this.db.prepare('PRAGMA table_info(gpt_policy)').all().some(c=>c.name==='mode'))
      this.db.exec("ALTER TABLE gpt_policy ADD COLUMN mode TEXT NOT NULL DEFAULT 'manual' CHECK(mode IN ('manual','auto'))")
    this.db.exec('COMMIT')
  }
  close(){this.db.close()}
  list(){
    return this.db.prepare('SELECT id, kind, created FROM grants WHERE app=? ORDER BY id').all(this.app) as Grant[]
  }
  lookup(kind:Kind,peer:string){
    return this.db.prepare('SELECT id,kind,created FROM grants WHERE app=? AND kind=? AND peer=?')
      .get(this.app,kind,hash(this.app,kind,peer)) as Grant|undefined
  }
  revoke(id:number){
    return !!this.db.prepare('DELETE FROM grants WHERE app=? AND id=?').run(this.app,id).changes
  }
  enableGPT(id:number,cap:number,now=Date.now()){
    if(!Number.isSafeInteger(id)||!Number.isInteger(cap)||cap<1||cap>100) throw Error('gpt grant')
    const change=this.db.prepare(`INSERT OR REPLACE INTO gpt_policy(app,grant_id,cap,since)
      SELECT app,id,?,? FROM grants WHERE app=? AND id=? AND kind='dm'`).run(cap,now,this.app,id)
    if(!change.changes) throw Error('gpt grant')
  }
  disableGPT(){
    this.db.prepare('DELETE FROM gpt_policy WHERE app=?').run(this.app)
  }
  setGPTMode(mode:GPTMode,now=Date.now()){
    // A fresh version invalidates queued requests. The rolling budget is app-wide.
    const change=this.db.prepare(`INSERT OR REPLACE INTO gpt_policy(app,grant_id,cap,since,mode)
      SELECT app,grant_id,cap,?,? FROM gpt_policy WHERE app=?`).run(now,mode,this.app)
    if(!change.changes) throw Error('no gpt policy')
  }
  policy(now=Date.now()){
    return this.db.prepare(`SELECT version,grant_id AS id,cap,since,mode,
      (SELECT count(*) FROM gpt_calls WHERE app=? AND at>?) AS used
      FROM gpt_policy WHERE app=?`).get(this.app,now-86400000,this.app) as
      {version:number,id:number,cap:number,since:number,mode:GPTMode,used:number}|undefined
  }
  // Check the current grant, version, replay key and rolling budget in a single write.
  reserveGPT(id:number,version:number,message:string,now:number){
    const cutoff=now-86400000
    this.db.prepare('DELETE FROM gpt_calls WHERE app=? AND at<=?').run(this.app,cutoff)
    return !!this.db.prepare(`INSERT OR IGNORE INTO gpt_calls(app,digest,at)
      SELECT app,?,? FROM gpt_policy WHERE app=? AND grant_id=? AND version=?
      AND cap>(SELECT count(*) FROM gpt_calls WHERE app=? AND at>?)`)
      .run(hash(this.app,'gpt',message),now,this.app,id,version,this.app,cutoff).changes
  }
  clear(){
    this.db.prepare('DELETE FROM gpt_calls WHERE app=?').run(this.app)
    this.db.prepare('DELETE FROM invites WHERE app=?').run(this.app)
    this.db.prepare('DELETE FROM grants WHERE app=?').run(this.app)
  }
  issue(kind:Kind,now=Date.now()){
    this.db.prepare('DELETE FROM invites WHERE expires<=?').run(now)
    if(kind==='group'){
      if(this.list().some(g=>g.kind==='group')) throw Error('group already paired')
      this.db.prepare("DELETE FROM invites WHERE app=? AND kind='group'").run(this.app)
    }
    const code=(kind==='dm'?'D-':'G-')+randomBytes(6).toString('hex')
    this.db.prepare('INSERT INTO invites VALUES(?,?,?,?)').run(this.app,kind,hash(code),now+600000)
    return code
  }
  redeem(kind:Kind,peer:string,code:string,now:number){
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const consumed=this.db.prepare('DELETE FROM invites WHERE app=? AND kind=? AND digest=? AND expires>?')
        .run(this.app,kind,hash(code),now).changes
      const granted=consumed && this.db.prepare('INSERT OR IGNORE INTO grants(app,kind,peer,created) VALUES(?,?,?,?)')
        .run(this.app,kind,hash(this.app,kind,peer),now).changes
      this.db.exec('COMMIT')
      return !!granted
    }catch(error){
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
