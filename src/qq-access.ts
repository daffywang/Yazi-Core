import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'

export type Kind='dm'|'group'
type Grant={id:number,kind:Kind,created:number}
const hash=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')

// Only hashed identifiers and expiring ticket digests. No credentials or conversations.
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
      CREATE TABLE IF NOT EXISTS grants (
        id INTEGER PRIMARY KEY AUTOINCREMENT, app TEXT NOT NULL, kind TEXT NOT NULL,
        peer TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(app,kind,peer)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_room ON grants(app) WHERE kind='group';
      CREATE TABLE IF NOT EXISTS invites (
        app TEXT NOT NULL,kind TEXT NOT NULL, digest TEXT PRIMARY KEY, expires INTEGER NOT NULL
      );
    `)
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
  clear(){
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
