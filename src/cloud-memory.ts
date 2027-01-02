import {albumReady,albumRows,holdAlbum,releaseAlbum,resident,shelf,stored,type Shelf} from './album-cache.ts'
import {digest,owner,type Book} from './lifetime-store.ts'
import { archiveBook,restoreBook,validateBook, type ArchivedBook } from './book-backup.ts'
import { BackupProgress } from './backup-progress.ts'
import type { DatabaseSync } from 'node:sqlite'
import { client,sha,type Head } from './cloud-wire.ts'
import { indexNote } from './memory-archive.ts'
import { saveGraph,tagNote } from './associations.ts'
import { vocabulary } from './themes.ts'

type State={pub:string,enabled:number,rev:number,local:string,at:number,error:string,checked:number,generation:number}
type Scope={id:number,peer:string,kind:string,origin:number}
type Profile={member:string,name:string|null,paused:number,denied:number}
type RecordSet=Omit<Scope,'id'>&{
  friends:Profile[]
  contacts:{role:string,alias:string,member:string|null}[]
  notes:{id:number,member:string,kind:string,subject:string,body:string,at:number,hidden:number}[]
  manual:{id:number,body:string}[]
}
type Snapshot={format:2|3,app:string,rooms:RecordSet[],album?:ArchivedBook}
type Wire=ReturnType<typeof client>
export const problems:Record<string,string>={
  'cloud-album':'尚未取得完整历史相册，已阻止上传精简副本。请检查网络、版本和钥匙串',
  tiered:'相册使用云端分层。需要完整本地模式时，请先停后台并执行 --cloud-local',
  selection:'常驻编号不匹配、为空或涵盖全部记录，请检查 ~/Yazi/keep.txt',
  'album-input':'文件无法读取或未通过私有相册校验，请核对下载的 JSONL 路径和内容',
  'album-link':'请先关联蛤蟆子的主私聊，并确认原相册已解锁',
  'album-diff':'新版缺少原有记录或同编号内容不同。已停止合并，请保留两份档案',
  desk:'相册已核验，但未能写入本机常驻文档。请检查 ~/Yazi 目录和同名文件。',
  folder:'请检查 ~/Yazi 目录和 keep.txt 是否为本人的普通目录和文件，不能使用符号链接',
  file:'无法读取或创建恢复文件，请检查路径、权限和文件大小。导出不会覆盖同名文件',
  occupied:'仅允许恢复到已完成相同配对、没有记忆和角色且未启用同步的新资料库。现有资料未修改',
  pending:'等待登记设备公钥',clock:'请检查系统时间及设备签名',conflict:'版本冲突，已保留双方数据，请检查主设备',
  remote:'云服务暂不可用',integrity:'密文或密钥校验失败，未恢复',recovery:'恢复密钥格式不正确',
  'snapshot size':'加密快照超过本版传输上限，未覆盖已有备份',scope:'请先用同一机器人配对相同的私聊和群聊',
  changed:'本机有独立修改，已停止覆盖',missing:'云端还没有可恢复的备份',locked:'请先停止 QQ 后台',
  keychain:'无法读取原钥匙串密钥，请先导入恢复密钥',disabled:'尚未开启云备份',busy:'另一次同步仍在进行'
}
export const problem=(e:unknown)=>e instanceof Error&&Object.hasOwn(problems,e.message)?e.message:'remote'

export class MemoryCloud{
  private db:DatabaseSync
  private app:string
  private busy=false
  private progress:BackupProgress
  constructor(db:DatabaseSync,app:string){
    this.db=db
    this.app=app
    db.exec(`
      CREATE TABLE IF NOT EXISTS cloud_state(
        app TEXT PRIMARY KEY,pub TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,
        rev INTEGER NOT NULL DEFAULT 0,local TEXT NOT NULL DEFAULT '',at INTEGER NOT NULL DEFAULT 0,
        error TEXT NOT NULL DEFAULT '',checked INTEGER NOT NULL DEFAULT 0,generation INTEGER NOT NULL DEFAULT -1
      );
      CREATE TABLE IF NOT EXISTS backup_audit(
        app TEXT PRIMARY KEY,rev INTEGER NOT NULL,at INTEGER NOT NULL,
        error TEXT NOT NULL,album INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memory_origin(
        grant_id INTEGER PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,origin INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memory_generation(id INTEGER PRIMARY KEY,version INTEGER NOT NULL);
      INSERT OR IGNORE INTO memory_generation VALUES(1,0);`)
    this.progress=new BackupProgress(db,app)
    // Only memory changes trigger compression; timing counters, ephemeral
    // messages, watches and graph updates must not churn the cloud archive.
    for(const table of ['grants','friend_notes','friends','group_cast','note_privacy','sharing_denied','personal_notes','private_book','book_escrow','book_share','linked_dm']){
      for(const op of ['insert','update','delete']) db.exec(`CREATE TRIGGER IF NOT EXISTS dirty_${table}_${op} AFTER ${op} ON ${table}
        BEGIN UPDATE memory_generation SET version=version+1 WHERE id=1; END;`)
    }
  }
  state(){return this.db.prepare('SELECT * FROM cloud_state WHERE app=?').get(this.app) as State|undefined}
  unlockedAlbum(){
    const current=shelf(this.db,this.app)
    if(!current||owner(this.db,this.app)?.dm!==current.id)throw Error('album-link')
    return albumRows(this.db,current.data,current.digest,true)
  }
  albumStatus(){
    const st=this.state(),active=this.tier()
    const total=active?.entry.total??archiveBook(this.db,this.app)?.rows.length
    if(total)return {total,resident:active?.entry.rows.length,pending:!!this.db.prepare('SELECT 1 FROM book_escrow b JOIN grants g ON b.dm=g.id WHERE g.app=?').get(this.app),
      synced:!!st?.at&&st.generation===this.generation()&&!st.error}
  }
  private tier(){
    const current=shelf(this.db,this.app)
    if(!current)return
    const entry=stored(current.data,current.digest)
    if(entry)return {current,entry}
  }
  cold(){
    const active=this.tier()
    return !!active&&!albumReady(this.db,active.current.digest)
  }
  // Resolve only the authorized, immutable album into process memory. Never
  // install a remote grant or replace fresher local conversation state.
  async hydrate(wire:Wire){
    const tier=this.tier()
    if(!tier||albumReady(this.db,tier.current.digest))return
    const st=this.state(),{current,entry}=tier
    if(!st||st.pub!==wire.pub)throw Error('keychain')
    if(!st.enabled||!st.at)throw Error('disabled')
    const head:Head=await wire.request('/head')
    if(!head.digest||head.rev<st.rev)throw Error('conflict')
    let failure:unknown=Error('cloud-album')
    for(const origin of ['pull','recover'] as const){
      try{
        const data=await wire.download(origin,head)
        if(head.rev===st.rev&&sha(data)!==st.local)throw Error('integrity')
        const snap=JSON.parse(data) as Snapshot,b=snap.album
        if(snap.app!==this.app||snap.format!==3||!b||b.digest!==current.digest||b.updated!==current.updated||
          b.dm!==current.dm||b.room!==current.room||b.member!==current.member||b.sender!==current.sender)
          throw Error('conflict')
        validateBook(b)
        const members=new Set(entry.rows.map(x=>x.id))
        if(b.rows.length!==entry.total||JSON.stringify(b.rows.filter(x=>members.has(x.id)))!==JSON.stringify(entry.rows))
          throw Error('integrity')
        this.checkEdition(current)
        if(this.state()?.pub!==st.pub||!this.state()?.enabled)throw Error('changed')
        holdAlbum(this.db,b.digest,b.rows)
        return
      }catch(e){failure=e}
    }
    throw failure
  }
  private checkEdition(before:Shelf){
    const active=shelf(this.db,this.app)
    if(!active||active.id!==before.id||active.digest!==before.digest||active.updated!==before.updated||
      active.data!==before.data||active.sender!==before.sender||active.member!==before.member||
      active.dm!==before.dm||active.room!==before.room)throw Error('changed')
  }
  // Keep the cloud generation in sync only for a representation-only
  // change. A concurrent edit must still result in another full upload.
  private layout(before:Shelf,data:string){
    const db=this.db
    this.checkEdition(before)
    const generation=this.generation()
    db.prepare('UPDATE private_book SET data=? WHERE dm=?').run(data,before.id)
    db.prepare('UPDATE cloud_state SET generation=? WHERE app=? AND generation=?')
      .run(this.generation(),this.app,generation)
  }
  async fullLocal(wire:Wire){
    const active=this.tier()
    if(!active)throw Error('cloud-album')
    await this.hydrate(wire)
    const {current}=active
    const all=albumRows(this.db,current.data,current.digest,true)
    this.transaction(()=>this.layout(current,JSON.stringify(all)))
    releaseAlbum(this.db,current.digest)
    return all.length
  }
  async arrange(wire:Wire,keep:Set<string>,incoming?:Book){
    const db=this.db,st=this.state()
    if(!st?.enabled||!st.at)throw Error('disabled')
    if(st.pub!==wire.pub)throw Error('keychain')
    const before=shelf(db,this.app)
    if(!before||owner(db,this.app)?.dm!==before.id)throw Error('album-link')
    await this.hydrate(wire)
    const old=albumRows(db,before.data,before.digest,true)
    const rows=incoming?.rows??old
    const byId=new Map(rows.map(r=>[r.id,r]))
    // A retelling may add wording to an older, plain book. Never drop
    // records, change facts or overwrite an existing custom rendering.
    for(const prior of old){
      const next=byId.get(prior.id)
      if(!next)throw Error('album-diff')
      const comparable={...next}
      if(!prior.spoken)delete comparable.spoken
      if(!prior.cues)delete comparable.cues
      if(JSON.stringify(prior)!==JSON.stringify(comparable))throw Error('album-diff')
    }
    const key=incoming?digest(incoming):before.digest
    const all=JSON.stringify(rows)
    const small=resident(all,key,keep)
    if(key!==before.digest){
      // Establish a recoverable base before writing a new edition. Preserve
      // per-scene grants on unchanged IDs; added rows start private.
      await this.sync(wire,'push')
      await this.verify(wire)
      this.transaction(()=>{
        this.checkEdition(before)
        if(owner(db,this.app)?.dm!==before.id||this.auditStatus().pending)throw Error('changed')
        db.prepare('UPDATE private_book SET data=?,digest=?,updated=? WHERE dm=?')
          .run(all,key,Date.now(),before.id)
        db.prepare('DELETE FROM book_focus WHERE dm=?').run(before.id)
      })
      releaseAlbum(db,before.digest)
    }
    const active=shelf(db,this.app)
    if(!active||active.digest!==key)throw Error('changed')
    await this.sync(wire,'push')
    const audit=await this.audit(wire,Date.now(),true)
    const {rev,d1,r2}=await this.drill(wire)
    if(!audit||rev!==audit.rev||!d1.ok||!r2.ok||d1.life!==rows.length||r2.life!==rows.length)
      throw Error('integrity')
    this.transaction(()=>{
      const live=this.state()
      if(live?.rev!==rev||!live.enabled||!this.auditStatus().current||
        owner(db,this.app)?.dm!==before.id||sha(JSON.stringify(this.snapshot()))!==live.local)
        throw Error('changed')
      this.layout(active,small)
    })
    holdAlbum(db,key,rows)
    return {total:rows.length,resident:keep.size,rev}
  }
  auditStatus(){
    const st=this.state()
    const row=this.db.prepare('SELECT rev,at,error,album FROM backup_audit WHERE app=?').get(this.app) as
      {rev:number,at:number,error:string,album:number}|undefined
    const pending=!st?.at||!!st.error||st.generation!==this.generation()
    return {row,pending,current:!pending&&row?.rev===st?.rev&&!!row&&!row.error}
  }
  // Only a completed read of both copies can certify a revision. Never
  // advance the backup pointer or overwrite a remote copy on an audit error.
  async audit(wire:Wire,now=Date.now(),force=false){
    const st=this.state()
    if(!st?.enabled||!st.at||st.pub!==wire.pub)throw Error(!st?.enabled?'disabled':!st.at?'missing':'keychain')
    const {row,pending}=this.auditStatus()
    if(pending)throw Error('changed')
    const delay=row?.error||row?.rev!==st.rev?600000:86400000
    if(!force&&row&&now>=row.at&&now-row.at<delay)return
    const record=(error:string,album=0)=>{
      const live=this.state()
      if(live?.pub!==st.pub||!live.enabled||live.rev!==st.rev||live.generation!==this.generation())throw Error('changed')
      this.db.prepare('INSERT OR REPLACE INTO backup_audit VALUES(?,?,?,?,?)').run(this.app,st.rev,now,error,album)
    }
    try{
      await this.verify(wire)
      const count=this.albumStatus()?.total??0
      record('',count)
      return {rev:st.rev,album:count}
    }catch(e){
      record(problem(e))
      throw e
    }
  }
  uploadStatus(){return this.progress.status()}
  graphReady(){return !!this.db.prepare('SELECT 1 FROM topic_graph WHERE version=?').get(vocabulary)}
  private generation(){return Number(this.db.prepare('SELECT version FROM memory_generation WHERE id=1').get()!.version)}
  attach(pub:string,enable:boolean){
    if(this.state()&&this.state()!.pub!==pub) throw Error('keychain')
    this.db.prepare('INSERT INTO cloud_state(app,pub,enabled) VALUES(?,?,?) ON CONFLICT(app) DO UPDATE SET enabled=excluded.enabled,checked=0')
      .run(this.app,pub,Number(enable))
  }
  disable(){this.db.prepare('UPDATE cloud_state SET enabled=0 WHERE app=?').run(this.app)}
  private rooms(){
    return this.db.prepare(`SELECT g.id,g.kind,g.peer,coalesce(o.origin,g.id) AS origin FROM grants g
      LEFT JOIN memory_origin o ON o.grant_id=g.id WHERE g.app=? ORDER BY g.peer,g.kind`).all(this.app) as Scope[]
  }
  private snapshot():Snapshot{
    const db=this.db
    const rooms=this.rooms().map(({id,...scope})=>({
      ...scope,
      friends:db.prepare(`SELECT f.member,f.name,f.paused,d.member IS NOT NULL AS denied
        FROM friends f LEFT JOIN sharing_denied d USING(grant_id,member) WHERE f.grant_id=? ORDER BY f.member`).all(id),
      contacts:db.prepare('SELECT role,alias,member FROM group_cast WHERE grant_id=? ORDER BY role').all(id),
      notes:db.prepare(`SELECT n.id,n.member,n.kind,n.subject,n.body,n.at,p.id IS NOT NULL AS hidden
        FROM friend_notes n LEFT JOIN note_privacy p ON n.id=p.id WHERE n.grant_id=? ORDER BY n.id`).all(id),
      manual:db.prepare('SELECT id,body FROM personal_notes WHERE owner=? ORDER BY id').all(id)
    })) as RecordSet[]
    const album=archiveBook(db,this.app)
    return album?{format:3,app:this.app,rooms,album}:{format:2,app:this.app,rooms}
  }
  private transaction<T>(work:()=>T){
    this.db.exec('BEGIN IMMEDIATE')
    try{const out=work();this.db.exec('COMMIT');return out}
    finally{if(this.db.isTransaction) this.db.exec('ROLLBACK')}
  }
  private install(data:string,source:{state:State,head:Head}|{offlinePub:string}){
    const snap=JSON.parse(data) as Snapshot,db=this.db
    this.transaction(()=>{
      const current=this.snapshot(),rooms=this.rooms()
      if(snap.format!==(snap.album?3:2)||snap.app!==this.app||!rooms.length||snap.rooms.length!==rooms.length||
        rooms.some(({peer,kind},i)=>snap.rooms[i]?.peer!==peer||snap.rooms[i]?.kind!==kind)) throw Error('scope')
      const empty=!current.album&&current.rooms.every(r=>!(r.notes.length||r.manual.length||r.friends.length||r.contacts.length))
      const live=this.state()
      if('offlinePub' in source){
        if(live&&live.pub!==source.offlinePub)throw Error('keychain')
        if(!empty||live?.enabled||live?.rev||live?.local)throw Error('occupied')
        // Do not claim that this file has ever been published to Cloudflare.
        this.attach(source.offlinePub,false)
      }else{
        const {state:st,head}=source
        if(sha(JSON.stringify(current))!==st.local&&!(empty&&st.rev===0))throw Error('changed')
        if(live?.rev!==st.rev||head.rev<st.rev)throw Error('conflict')
      }
      // Rebuild a matching installation only. Never revive grants, pairing
      // codes, pending claims, DM links, GPT settings or watch permissions.
      for(const {id} of rooms){
        db.prepare('DELETE FROM private_book WHERE dm=?').run(id)
        db.prepare('DELETE FROM book_escrow WHERE dm=?').run(id)
        db.prepare('DELETE FROM friend_notes WHERE grant_id=?').run(id)
        db.prepare('DELETE FROM personal_notes WHERE owner=?').run(id)
      }
      for(const [i,{id}] of rooms.entries()){
        const room=snap.rooms[i]
        if(!Number.isSafeInteger(room.origin)||room.origin<=0) throw Error('integrity')
        const contactChange=JSON.stringify(current.rooms[i].contacts)!==JSON.stringify(room.contacts)
        if(contactChange) db.prepare('DELETE FROM group_cast WHERE grant_id=?').run(id)
        db.prepare('INSERT OR REPLACE INTO memory_origin VALUES(?,?)').run(id,room.origin)
        const keep=new Set(room.friends.map(p=>p.member))
        for(const p of current.rooms[i].friends) if(!keep.has(p.member))
          db.prepare('DELETE FROM friends WHERE grant_id=? AND member=?').run(id,p.member)
        for(const p of room.friends){
          db.prepare(`INSERT INTO friends(grant_id,member,name,paused) VALUES(?,?,?,?)
            ON CONFLICT(grant_id,member) DO UPDATE SET name=excluded.name,paused=excluded.paused,
            ticket=NULL,claim=NULL,issued=NULL,revision=revision+1`).run(id,p.member,p.name,p.paused)
          if(p.denied){
            db.prepare('INSERT OR IGNORE INTO sharing_denied VALUES(?,?)').run(id,p.member)
            db.prepare('UPDATE linked_dm SET share=0 WHERE dm=? AND sender=?').run(id,p.member)
          }else{
            // A remote opt-in cannot upgrade a restricted link on this Mac.
            db.prepare('DELETE FROM linked_dm WHERE dm=? AND sender=? AND share=0').run(id,p.member)
            db.prepare('DELETE FROM sharing_denied WHERE grant_id=? AND member=?').run(id,p.member)
          }
        }
        if(contactChange) for(const c of room.contacts)
          db.prepare('INSERT INTO group_cast(grant_id,role,alias,member) VALUES(?,?,?,?)').run(id,c.role,c.alias,c.member)
        for(const n of room.notes){
          db.prepare('INSERT INTO friend_notes(id,grant_id,member,kind,subject,body,at) VALUES(?,?,?,?,?,?,?)')
            .run(n.id,id,n.member,n.kind,n.subject,n.body,n.at)
          if(n.hidden) db.prepare('INSERT INTO note_privacy VALUES(?)').run(n.id)
          indexNote(db,n.id,id,n)
          if(n.kind==='经历') tagNote(db,n.id,n.body)
        }
        for(const p of room.manual)
          db.prepare('INSERT INTO personal_notes(id,owner,body) VALUES(?,?,?)').run(p.id,id,p.body)
      }
      if(snap.album)restoreBook(db,this.app,snap.album)
      if(JSON.stringify(this.snapshot())!==data) throw Error('integrity')
      if('head' in source)this.mark(source.state,source.head,sha(data),this.generation())
    })
  }
  private mark(st:State,head:Head,hash:string,generation:number){
    const result=this.db.prepare(`UPDATE cloud_state SET rev=?,local=?,at=?,generation=?,error='',checked=?
      WHERE app=? AND pub=? AND rev=?`).run(head.rev,hash,head.updated,generation,Date.now(),this.app,st.pub,st.rev)
    if(!result.changes) throw Error('conflict')
  }
  // Read both independent copies without restoring, creating or modifying a record.
  async verify(wire:Wire){
    const st=this.state()
    if(!st||st.pub!==wire.pub) throw Error('keychain')
    if(this.cold())await this.hydrate(wire)
    const head:Head=await wire.request('/head')
    if(!head.digest) throw Error('missing')
    if(head.rev!==st.rev) throw Error('conflict')
    for(const path of ['pull','recover'] as const){
      if(sha(await wire.download(path,head))!==st.local) throw Error('integrity')
    }
    const end=await wire.request('/head')
    if(end.rev!==head.rev||end.digest!==head.digest)throw Error('conflict')
    const current=this.transaction(()=>sha(JSON.stringify(this.snapshot())))
    if(current!==st.local||this.state()?.rev!==head.rev) throw Error('changed')
    return head.rev
  }
  // The same transactional installer and integrity checks run in a disposable
  // SQLite database for both cloud rehearsals and offline file verification.
  private async trial(data:string,pub:string,head?:Head){
    const {Directory}=await import('./qq-access.ts')
    const scratch=new Directory(':memory:','empty-drill')
    try{
      const db=scratch.cloud.db
      const target=new MemoryCloud(db,this.app)
      for(const room of this.rooms())db.prepare('INSERT INTO grants(app,kind,peer,created) VALUES(?,?,?,?)')
        .run(this.app,room.kind,room.peer,Date.now())
      target.attach(pub,false)
      target.install(data,head?{state:target.state()!,head}:{offlinePub:pub})
      if(db.prepare('PRAGMA quick_check').get()?.quick_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())
        throw Error('integrity')
      const count=(table:'friend_notes'|'personal_notes'|'group_cast')=>Number(db.prepare('SELECT count(*) AS n FROM '+table).get()!.n)
      const life=archiveBook(db,this.app)?.rows.length
      return {ok:true as const,...(life?{life}:{}),notes:count('friend_notes'),manual:count('personal_notes'),contacts:count('group_cast')}
    }finally{scratch.close()}
  }
  async exportFile(wire:Wire){
    if(this.state()?.pub!==wire.pub)throw Error('keychain')
    if(this.cold())await this.hydrate(wire)
    const snap=this.transaction(()=>this.snapshot())
    if(!snap.rooms.length)throw Error('scope')
    const payload=await wire.sealFile(JSON.stringify({format:'yazi-recovery-1',created:Date.now(),snapshot:snap}))
    const report=await this.checkFile(wire,payload)
    return {payload,report}
  }
  async checkFile(wire:Wire,payload:string,restore=false){
    const pack=JSON.parse(await wire.openFile(payload))
    if(pack?.format!=='yazi-recovery-1'||!Number.isSafeInteger(pack.created)||pack.created<1||
      !pack.snapshot||pack.snapshot.app!==this.app)throw Error('integrity')
    const data=JSON.stringify(pack.snapshot)
    const report=await this.trial(data,wire.pub)
    if(restore)this.install(data,{offlinePub:wire.pub})
    return {...report,created:pack.created}
  }
  async drill(wire:Wire){
    const st=this.state()
    if(!st||st.pub!==wire.pub)throw Error('keychain')
    const head:Head=await wire.request('/head')
    if(!head.digest)throw Error('missing')
    if(head.rev<st.rev)throw Error('conflict')
    const trial=async(source:'pull'|'recover')=>{
      try{return await this.trial(await wire.download(source,head),wire.pub,head)}
      catch(e){return {ok:false as const,error:problem(e)}}
    }
    const d1=await trial('pull'),r2=await trial('recover')
    const end=await wire.request('/head')
    if(end.rev!==head.rev||end.digest!==head.digest)throw Error('conflict')
    return {rev:head.rev,d1,r2}
  }
  async erase(wire:Wire){
    if(this.tier())throw Error('tiered')
    const st=this.state()
    if(!st||st.pub!==wire.pub) throw Error('keychain')
    const head=await wire.request('/head')
    if(head.rev!==st.rev) throw Error('conflict')
    const result=await wire.request('/purge',JSON.stringify({rev:head.rev}))
    if(result.rev!==head.rev+1) throw Error('remote')
    this.db.prepare('DELETE FROM backup_audit WHERE app=?').run(this.app)
    this.db.prepare("UPDATE cloud_state SET rev=?,local='',enabled=0,at=0,checked=0,error='',generation=-1 WHERE app=?").run(result.rev,this.app)
  }
  async sync(wire:Wire,mode:'push'|'pull'|'recover'|'auto'){
    if(this.busy) throw Error('busy')
    const st=this.state()
    if(!st||(!st.enabled&&(mode==='push'||mode==='auto'))) throw Error('disabled')
    if(st.pub!==wire.pub) throw Error('keychain')
    if((mode==='pull'||mode==='recover')&&this.tier())throw Error('tiered')
    if(mode==='auto'&&!this.cold()&&Date.now()-st.checked<(st.error?120000:60000)) return
    this.busy=true
    try{
      if(this.cold())await this.hydrate(wire)
      if(mode==='auto'&&st.at&&st.generation===this.generation()&&this.graphReady()&&!st.error){
        this.db.prepare('UPDATE cloud_state SET checked=? WHERE app=?').run(Date.now(),this.app)
        return
      }
      const head:Head=await wire.request('/head')
      if(!Number.isSafeInteger(head.rev)||head.rev<st.rev) throw Error('conflict')
      if(mode==='pull'||mode==='recover'){
        if(!head.digest) throw Error('missing')
        this.install(await wire.download(mode,head),{state:st,head})
      }else{
        const {data,generation}=this.transaction(()=>({data:JSON.stringify(this.snapshot()),generation:this.generation()}))
        const hash=sha(data)
        if(head.rev!==st.rev){
          // An interrupted commit may already have succeeded. Adopt it only
          // after checking that the exact encrypted snapshot is ours.
          if(!head.digest) throw Error('conflict')
          if(sha(await wire.download('pull',head))!==hash) throw Error('conflict')
          this.mark(st,head,hash,generation)
        }else if(!head.rev||hash!==st.local){
          if(!head.rev&&!this.rooms().length) throw Error('scope')
          const updated=await this.progress.upload(wire,data,head.rev+1,()=>{
            const live=this.state()
            return !!live?.enabled&&live.pub===st.pub&&live.rev===st.rev&&this.generation()===generation
          })
          this.mark(st,updated,hash,generation)
        }else this.mark(st,head,hash,generation)
      }
      if(!this.graphReady()){
        try{saveGraph(this.db,await wire.request('/graph'))}catch{ /* offline vocabulary stays available */ }
      }
    }catch(e){
      this.db.prepare('UPDATE cloud_state SET checked=?,error=? WHERE app=? AND rev=?').run(Date.now(),problem(e),this.app,st.rev)
      throw e
    }finally{this.busy=false}
  }
}
