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
    // Upgrades preserve the owner's consent. Group and search stay off until enabled.
    const columns=this.db.prepare('PRAGMA table_info(gpt_policy)').all().map(c=>c.name)
    if(!columns.includes('mode'))
      this.db.exec("ALTER TABLE gpt_policy ADD COLUMN mode TEXT NOT NULL DEFAULT 'manual' CHECK(mode IN ('manual','auto'))")
    if(!columns.includes('group_id'))
      this.db.exec('ALTER TABLE gpt_policy ADD COLUMN group_id INTEGER REFERENCES grants(id) ON DELETE SET NULL')
    if(!columns.includes('search'))
      this.db.exec('ALTER TABLE gpt_policy ADD COLUMN search INTEGER NOT NULL DEFAULT 0')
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
    this.configure({mode},now)
  }
  configure(options:{mode?:GPTMode,group?:number|null,search?:boolean},now=Date.now()){
    const {mode,group,search}=options
    if(group!=null&&(!Number.isSafeInteger(group)||group<1)) throw Error('gpt group')
    // Replace in one statement so a queued message can never inherit changed access.
    const change=this.db.prepare(`INSERT OR REPLACE INTO gpt_policy(app,grant_id,cap,since,mode,group_id,search)
      SELECT app,grant_id,cap,?,coalesce(?,mode),CASE WHEN ? THEN ? ELSE group_id END,coalesce(?,search)
      FROM gpt_policy WHERE app=? AND (? IS NULL OR EXISTS
        (SELECT 1 FROM grants WHERE app=? AND id=? AND kind='group'))`)
      .run(now,mode??null,Number(group!==undefined),group??null,search===undefined?null:Number(search),
        this.app,group??null,this.app,group??null)
    if(!change.changes) throw Error(this.policy()?'gpt group':'no gpt policy')
  }
  policy(now=Date.now()){
    return this.db.prepare(`SELECT version,grant_id AS id,cap,since,mode,group_id AS groupId,search,
      (SELECT count(*) FROM gpt_calls WHERE app=? AND at>?) AS used,
      (SELECT count(*) FROM gpt_calls WHERE app=? AND at>?) AS searches
      FROM gpt_policy WHERE app=?`).get(this.app,now-86400000,hash(this.app,'search'),now-86400000,this.app) as
      {version:number,id:number,cap:number,since:number,mode:GPTMode,used:number,groupId:number|null,search:number,searches:number}|undefined
  }
  // One shared rolling model limit and a separate search limit of the same size.
  reserveGPT(id:number,version:number,message:string,now:number,service:'gpt'|'search'='gpt'){
    const cutoff=now-86400000
    const bucket=service==='gpt'?this.app:hash(this.app,'search')
    this.db.prepare('DELETE FROM gpt_calls WHERE app=? AND at<=?').run(bucket,cutoff)
    return !!this.db.prepare(`INSERT OR IGNORE INTO gpt_calls(app,digest,at)
      SELECT ?,?,? FROM gpt_policy WHERE app=? AND (grant_id=? OR group_id=?) AND version=?
      AND (?='gpt' OR search=1)
      AND cap>(SELECT count(*) FROM gpt_calls WHERE app=? AND at>?)`)
      .run(bucket,hash(this.app,service,message),now,this.app,id,id,version,service,bucket,cutoff).changes
  }
  clear(){
    this.db.prepare('DELETE FROM gpt_calls WHERE app IN (?,?)').run(this.app,hash(this.app,'search'))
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
