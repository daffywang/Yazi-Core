import {circle,initPeople,greet,mintDM,redeemDM,people,webPerson,mintPrivate,redeemLocal,disableDevice,claimDevice,deviceState,guests} from './people.ts'
import {initContinuity, projection, applyChanges, type Delta} from './continuity.ts'
import {owner,allowRoomScenes,roomScenes,shareScene,sharedScenes,initBook,installBook,operatorBook,type Book} from './lifetime-store.ts'
import { VoiceTurns } from './voice.ts'
import type { QueueStatus } from './group-queue.ts'
import { paths, reasons, type Path, type Reason } from './reply-reasons.ts'
import { MemoryCloud } from './cloud-memory.ts'
import type { Timing } from './reply-timing.ts'
import type { Role } from './friend-signals.ts'
import { Friend, initFriends, roster } from './friend-memory.ts'
import { Personal } from './personal.ts'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'

export type Kind='dm'|'group'
export type GPTMode='manual'|'auto'
export const deliveryLabels={
  pending:'已收到，正在处理',sent:'QQ 已接受回复',unknown:'已收到，未确认回复送达',
  failed:'处理失败',limited:'已触发群内频率限制',duplicate:'已跳过重复消息'
}
export type Delivery=keyof typeof deliveryLabels
type Grant={id:number,kind:Kind,created:number}
const hash=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')

// Local records are grant-scoped. No bot credentials or full chat transcripts.
const entryLabels={
  off:'当时未开启跨入口认人',
  pending:'已收到，正在等待 QQ 确认回复',
  plain:'请用普通文字私聊，勿引用或附图',
  welcome:'QQ 已接受自我介绍引导，等待本人发称呼',
  request:'QQ 已接受核对步骤，等待原群账号签发',
  linked:'已关联，QQ 已接受确认回复',
  retry:'QQ 已接受提示，请按最新提示操作',
  unknown:'未确认 QQ 接受回复，请重发一条新消息'
}
export type EntryState=keyof typeof entryLabels

export class Directory {
  private voice=new VoiceTurns()
  readonly personal:Personal
  readonly cloud:MemoryCloud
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
      CREATE TABLE IF NOT EXISTS reply_checks (
        seq INTEGER PRIMARY KEY, grant_id INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
        at INTEGER NOT NULL, path TEXT NOT NULL, reason TEXT NOT NULL, ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS reply_checks_grant ON reply_checks(grant_id,at,seq);
      CREATE TABLE IF NOT EXISTS dm_entry (app TEXT PRIMARY KEY,at INTEGER NOT NULL,state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS qq_relay (app TEXT PRIMARY KEY,digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS group_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        grant_id INTEGER NOT NULL UNIQUE REFERENCES grants(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL, since INTEGER NOT NULL, observed INTEGER
      );
      CREATE TABLE IF NOT EXISTS followup_status (
        rule INTEGER PRIMARY KEY REFERENCES group_rules(id) ON DELETE CASCADE,
        count INTEGER NOT NULL, at INTEGER NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS group_labels (
        grant_id INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
        member TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('师傅猫','蛤蟆子','爷爷鸭','爸爸鸭')),
        PRIMARY KEY (grant_id,member)
      );
      CREATE TABLE IF NOT EXISTS delivery (
        grant_id INTEGER PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS last_timing (
        grant_id INTEGER PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, total INTEGER NOT NULL, queue INTEGER NOT NULL, local INTEGER NOT NULL, gpt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS model_timings (
        grant_id INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, at INTEGER NOT NULL, local INTEGER NOT NULL, gpt INTEGER NOT NULL,
        PRIMARY KEY(grant_id,seq)
      );
      CREATE INDEX IF NOT EXISTS model_times ON model_timings(at);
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
    if(!columns.includes('unlimited'))
      this.db.exec('ALTER TABLE gpt_policy ADD COLUMN unlimited INTEGER NOT NULL DEFAULT 0')
    if(!columns.includes('vision'))
      this.db.exec('ALTER TABLE gpt_policy ADD COLUMN vision INTEGER NOT NULL DEFAULT 0')
    if(!columns.includes('drawing'))
      this.db.exec('ALTER TABLE gpt_policy ADD COLUMN drawing INTEGER NOT NULL DEFAULT 0')
    initFriends(this.db)
    initBook(this.db)
    initPeople(this.db)
    initContinuity(this.db)
    this.personal=new Personal(this.db,this.app)
    this.cloud=new MemoryCloud(this.db,this.app)
    this.db.exec('COMMIT')
  }
  enableCircle(){
    const group=this.policy()?.groupId
    if(!group||!people(this.db,group).some(x=>x.dm===this.policy()?.id&&x.role==='蛤蟆子'))
      throw Error('handoff-link')
    this.db.prepare('INSERT OR IGNORE INTO circles VALUES(?)').run(group)
  }
  // One local diagnostic per bot. No peer, message, token or transcript.
  markEntry(at:number,state:EntryState){
    this.db.prepare('INSERT INTO dm_entry VALUES(?,?,?) ON CONFLICT(app) DO UPDATE SET at=excluded.at,state=excluded.state WHERE excluded.at>=dm_entry.at')
      .run(this.app,at,state)
  }
  lastEntry(now=Date.now()){
    const row=this.db.prepare('SELECT at,state FROM dm_entry WHERE app=? AND at BETWEEN ? AND ?').get(this.app,now-86400000,now)
    if(row&&Object.hasOwn(entryLabels,String(row.state)))return {at:Number(row.at),label:entryLabels[row.state as EntryState]}
  }
  circle(){return circle(this.db,this.app)}
  policyFor(id:number,now=Date.now()){
    const p=this.policy(now)
    if(!p||id===p.id||id===p.groupId)return p
    if(p.groupId&&this.circle()===p.groupId){
      const who=people(this.db,p.groupId).find(w=>w.dm===id&&w.role==='师傅猫')
      if(who)return {...p,id,since:Math.max(p.since,who.issued)}
    }
    return p
  }
  identify(kind:Kind,peer:string,actor:string,text:string,event:string,now:number){
    if(/[\r\n]/.test(text)||text.length>96)return
    const grant=this.lookup(kind,peer)
    if(kind==='dm'){
      if(actor!==peer)return
      if(/^取消关联(?:申请)?$/.test(text)&&this.db.prepare('DELETE FROM introductions WHERE peer=?').run(hash(this.app,'dm',actor)).changes)
        return '已取消这次关联申请。'
      if(/^确认身份\s+T-[a-f0-9]{32}$/.test(text))return redeemDM(this.db,this.app,actor,text.slice(-34),now)
      const issue=/^(?:鸭仔[，, ]*)?(?:生成|签发)(网页|Mac)令牌$/i.exec(text)
      if(issue&&grant)return mintPrivate(this.db,this.app,grant.id,issue[1]==='网页'?'web':'mac',now)
      if(text.length<=60)return greet(this.db,this.app,actor,text,event,now)
    }
    if(kind==='group'&&grant&&/^(?:小?鸭仔[\s，,！!：:]*)?签发私聊令牌\s+R-[a-f0-9]{20}$/.test(text)){
      const origin=this.db.prepare('SELECT origin FROM memory_origin WHERE grant_id=?').get(grant.id)?.origin??grant.id
      return mintDM(this.db,this.app,grant.id,hash(this.app,'group-label',String(origin),actor),text.slice(-22),now)
    }
  }
  redeemWeb(code:string,ownerOnly=false,now=Date.now()){return redeemLocal(this.db,this.app,'web',code,now,ownerOnly)}
  enableMac(code:string,now=Date.now()){return !!redeemLocal(this.db,this.app,'mac',code,now,true)}
  disableMac(){disableDevice(this.db,this.app)}
  macState(now=Date.now()){return deviceState(this.db,this.app,now)}
  claimMac(dm:number,event:string,stamp:number,now:number){return claimDevice(this.db,this.app,dm,event,stamp,now)}
  private person(code:string){return webPerson(this.db,this.app,code,Date.now())}
  webBook(code:string){
    const p=this.person(code)
    if(!p)return
    const rows=p.owner?this.life()?.rows??[]:p.name==='师傅猫'?sharedScenes(this.db,p.room):[]
    return {key:hash(code,String(p.dm),p.sender,p.name,JSON.stringify(rows)),rows,name:p.name}
  }
  installLife(book:Book,replace=false){return installBook(this.db,this.app,book,replace)}
  webMemory(key:string,code?:string){
    const valid=()=>code?this.webBook(code)?.key===key:this.life()?.key===key
    const sync=(question:string)=>{
      const o=code?this.person(code):owner(this.db,this.app)
      if(!o||!valid())throw Error('life-link')
      const friend=new Friend(this.db,Number(o.dm),String(o.sender),false,this.voice)
      const now=Date.now(),event='web-'+randomBytes(16).toString('hex')
      const plan=friend.plan(question,event,now)
      // The private web session has no authority to edit QQ grants, links or settings.
      if(plan&&['manage','intro'].includes(plan.kind)&&!/^(?:查(?:询|看|找)?(?:群聊)?回忆|(?:我的|查看)(?:自动记忆|共同回忆)|群聊回忆)/.test(question))return {answer:'账号和记忆管理请在你自己的 QQ 私聊里操作。',hints:[]}
      if(plan&&(!plan.valid||plan.valid())){
        const answer=plan.run()
        if(plan.valid&&!plan.valid())throw Error('life-link')
        plan.sent?.()
        return {answer,hints:[]}
      }
      const hints=friend.hints(question)
      const revision=friend.revision()
      return {hints,commit:()=>{
        if(!valid())throw Error('life-link')
        friend.observe(question,event,now,revision)
      }}
    }
    return Object.assign(sync,{share:(id:string,allow?:boolean)=>{
      if(code)throw Error('life-link')
      if(allow!==undefined)shareScene(this.db,this.app,key,id,allow)
      const o=code?this.person(code):owner(this.db,this.app)
      if(!o||!valid())throw Error('life-link')
      return sharedScenes(this.db,Number(o.room),true).some(row=>row.id===id)
    }})
  }
  allowRoom(key:string,ids:string[]){allowRoomScenes(this.db,this.app,key,ids)}
  roomMemory(){
    const o=owner(this.db,this.app)
    return o?sharedScenes(this.db,Number(o.room),true):[]
  }
  checkRoomReply(role:string,question:string,expected:string){
    const o=owner(this.db,this.app)
    if(!o)return false
    const actor=this.db.prepare('SELECT member FROM group_cast WHERE grant_id=? AND role=?').get(o.room,role)
    if(!actor?.member)return false
    // The member here is the verified, local group pseudonym. Dry-run
    // retrieval only. Never execute a command or record a delivery.
    const friend=new Friend(this.db,Number(o.room),String(actor.member),true,this.voice)
    const plan=friend.plan(question,'local-recall-check',Date.now())
    return plan?.kind==='recall'&&plan.valid?.()===true&&plan.run()===expected
  }
  roomShareCount(){
    const o=owner(this.db,this.app)
    return o?roomScenes(this.db,Number(o.room)).length:0
  }
  life(remove=false){return operatorBook(this.db,this.app,remove)}
  close(){this.voice.close();this.db.close()}
  list(){
    return this.db.prepare('SELECT id, kind, created FROM grants WHERE app=? ORDER BY id').all(this.app) as Grant[]
  }
  lookup(kind:Kind,peer:string){
    return this.db.prepare('SELECT id,kind,created FROM grants WHERE app=? AND kind=? AND peer=?')
      .get(this.app,kind,hash(this.app,kind,peer)) as Grant|undefined
  }
  // Live aggregate only. No message, account or reply IDs survive a restart.
  queueChanged(status?:QueueStatus){
    if(!status){
      this.db.prepare(`DELETE FROM followup_status WHERE rule IN
        (SELECT r.id FROM group_rules r JOIN grants g ON g.id=r.grant_id WHERE g.app=?)`).run(this.app)
      return
    }
    this.db.prepare(`INSERT OR REPLACE INTO followup_status(rule,count,at,expires)
      SELECT r.id,?,?,? FROM group_rules r JOIN grants g ON g.id=r.grant_id
      WHERE g.app=? AND r.id=? AND r.enabled=2`).run(status.count,status.at,status.expires,this.app,status.rule)
  }
  queueStatus(grant:number,now:number){
    return this.db.prepare(`SELECT q.count,q.at FROM followup_status q JOIN group_rules r ON q.rule=r.id
      JOIN grants g ON r.grant_id=g.id WHERE g.app=? AND g.id=? AND q.at<=? AND q.expires>?`)
      .get(this.app,grant,now,now) as {count:number,at:number}|undefined
  }
  // A sequence number prevents a slow older reply from overwriting the latest status.
  trace(id:number,at:number,path:Path,reason:Reason,ms:number){
    if(!Object.hasOwn(paths,path)||!Object.hasOwn(reasons,reason)||!Number.isSafeInteger(at)||!Number.isFinite(ms))return
    this.db.prepare(`INSERT INTO reply_checks(grant_id,at,path,reason,ms)
      SELECT id,?,?,?,? FROM grants WHERE id=? AND app=?`).run(at,path,reason,Math.max(0,Math.round(ms)),id,this.app)
    this.db.prepare(`DELETE FROM reply_checks WHERE grant_id=? AND EXISTS(SELECT 1 FROM grants WHERE id=? AND app=?)
      AND (at<=? OR seq IN (SELECT seq FROM reply_checks WHERE grant_id=? ORDER BY at DESC,seq DESC LIMIT -1 OFFSET 12))`)
      .run(id,id,this.app,at-86400000,id)
  }
  recentChecks(id:number,now:number){
    const rows=this.db.prepare(`SELECT c.at,c.path,c.reason,c.ms FROM reply_checks c JOIN grants g ON g.id=c.grant_id
      WHERE g.id=? AND g.app=? AND c.at>? AND c.at<=? ORDER BY c.at DESC,c.seq DESC LIMIT 12`)
      .all(id,this.app,now-86400000,now) as {at:number,path:Path,reason:Reason,ms:number}[]
    return rows.filter(r=>Object.hasOwn(paths,r.path)&&Object.hasOwn(reasons,r.reason))
  }
  receiving(id:number,at:number){
    const row=this.db.prepare(`INSERT INTO delivery(grant_id,seq,at,state)
      SELECT id,1,?,'pending' FROM grants WHERE app=? AND id=?
      ON CONFLICT(grant_id) DO UPDATE SET seq=seq+1,at=excluded.at,state='pending'
      RETURNING seq`).get(at,this.app,id)
    return Number(row?.seq)
  }
  delivered(id:number,seq:number,state:Delivery,timing?:Timing,at=Date.now()){
    this.db.prepare(`UPDATE delivery SET state=? WHERE grant_id=? AND seq=?
      AND EXISTS (SELECT 1 FROM grants WHERE id=? AND app=?)`).run(state,id,seq,id,this.app)
    if(timing) this.db.prepare(`INSERT OR REPLACE INTO last_timing
      SELECT d.grant_id,d.seq,?,?,?,? FROM delivery d JOIN grants g ON d.grant_id=g.id
      WHERE g.app=? AND d.grant_id=? AND d.seq=?`)
      .run(timing.total,timing.queue,timing.local,timing.gpt,this.app,id,seq)
    if(timing){
      this.db.prepare('DELETE FROM model_timings WHERE at<?').run(at-86400000)
      if(timing.gpt||timing.local) this.db.prepare(`INSERT OR IGNORE INTO model_timings
        SELECT id,?,?,?,? FROM grants WHERE id=? AND app=?`).run(seq,at,timing.local,timing.gpt,id,this.app)
    }
  }
  modelSummary(id:number,now=Date.now()){
    const rows=this.db.prepare(`SELECT local,gpt FROM model_timings t JOIN grants g ON g.id=t.grant_id
      WHERE g.app=? AND t.grant_id=? AND t.at BETWEEN ? AND ?`).all(this.app,id,now-86400000,now)
    return (['local','gpt'] as const).flatMap(stage=>{
      const times=rows.map(r=>Number(r[stage])).filter(n=>n>0).sort((a,b)=>a-b)
      if(!times.length) return []
      const pct=(p:number)=>(times[Math.ceil(times.length*p)-1]/1000).toFixed(2)+' 秒'
      return [(stage==='local'?'本地模型':'GPT')+' '+times.length+' 轮 · 中位 '+pct(.5)+' · P95 '+pct(.95)]
    })
  }
  timing(id:number){
    return this.db.prepare(`SELECT t.total,t.queue,t.local,t.gpt FROM last_timing t
      JOIN delivery d ON d.grant_id=t.grant_id AND d.seq=t.seq JOIN grants g ON g.id=t.grant_id
      WHERE g.app=? AND t.grant_id=?`).get(this.app,id) as Timing|undefined
  }
  memoryCount(id:number){
    return Number(this.db.prepare(`SELECT count(*) AS count FROM friend_notes n
      JOIN grants g ON g.id=n.grant_id WHERE g.id=? AND g.app=?`).get(id,this.app)?.count??0)
  }
  memorySummary(id:number){
    return this.db.prepare(`SELECT count(*) AS total,count(*) FILTER (WHERE n.kind='经历') AS events,
      count(*) FILTER (WHERE n.kind IN ('喜欢','不喜欢')) AS preferences,
      count(*) FILTER (WHERE n.kind='话题') AS topics,max(n.at) AS latest FROM friend_notes n
      JOIN grants g ON g.id=n.grant_id WHERE g.id=? AND g.app=?`).get(id,this.app) as
      {total:number,events:number,preferences:number,topics:number,latest:number|null}
  }
  delivery(id:number){
    return this.db.prepare(`SELECT d.at,d.state FROM delivery d JOIN grants g ON d.grant_id=g.id
      WHERE g.app=? AND g.id=?`).get(this.app,id) as {at:number,state:Delivery}|undefined
  }
  setGroupSmart(enabled:boolean|'social',now=Date.now()){
    const mode=enabled==='social'?2:Number(enabled)
    const group=this.list().find(g=>g.kind==='group')
    if(!group) throw Error('no paired group')
    const current=this.groupRule(group.id)
    if(current?.enabled===mode) return
    this.db.prepare('INSERT OR REPLACE INTO group_rules(grant_id,enabled,since,observed) VALUES (?,?,?,?)')
      .run(group.id,mode,now,mode&&current?.enabled?current.observed:null)
  }
  groupRule(id:number){
    return this.db.prepare(`SELECT r.id,r.enabled,r.since,r.observed FROM group_rules r
      JOIN grants g ON g.id=r.grant_id WHERE g.id=? AND g.kind='group' AND g.app=?`)
      .get(id,this.app) as {id:number,enabled:number,since:number,observed:number|null}|undefined
  }
  // Bind only the authenticated event author within this paired room. No
  // nickname matching, cross-window joins, or delegation of permissions.
  friend(id:number,sender:string,group:boolean){
    if(!this.db.prepare('SELECT 1 FROM grants WHERE id=? AND app=? AND kind=?').get(id,this.app,group?'group':'dm')) throw Error('grant')
    const origin=this.db.prepare('SELECT origin FROM memory_origin WHERE grant_id=?').get(id)?.origin??id
    const member=hash(this.app,group?'group-label':'dm-label',String(origin),sender)
    return new Friend(this.db,id,member,group,this.voice)
  }
  roster(){
    const group=this.list().find(g=>g.kind==='group')
    if(!group) throw Error('no paired group')
    return roster(this.db,group.id)
  }
  groupLabels(id:number,revision:number,sender:string){
    const friend=this.friend(id,sender,true)
    const permitted=()=>{const r=this.groupRule(id);return r?.id===revision&&r.enabled===2}
    return {
      read:()=>permitted()?friend.name():undefined,
      change:(role?:Role)=>{
        if(!permitted()||this.roster().list().length) return false
        friend.rename(role)
        return true
      }
    }
  }
  observedGroup(id:number,now:number){
    this.db.prepare(`UPDATE group_rules SET observed=? WHERE grant_id=? AND enabled IN (1,2)
      AND (observed IS NULL OR observed<?) AND EXISTS(SELECT 1 FROM grants WHERE app=? AND id=?)`)
      .run(now,id,now-10000,this.app,id)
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
  configure(options:{mode?:GPTMode,group?:number|null,search?:boolean,unlimited?:boolean,vision?:boolean,drawing?:boolean},now=Date.now()){
    const {mode,group,search,unlimited,vision,drawing}=options
    if(group!=null&&(!Number.isSafeInteger(group)||group<1)) throw Error('gpt group')
    // Replace in one statement so a queued message can never inherit changed access.
    const change=this.db.prepare(`INSERT OR REPLACE INTO gpt_policy(app,grant_id,cap,since,mode,group_id,search,unlimited,vision,drawing)
      SELECT app,grant_id,cap,?,coalesce(?,mode),CASE WHEN ? THEN ? ELSE group_id END,coalesce(?,search),
        coalesce(?,unlimited),coalesce(?,vision),
        CASE WHEN ? IS NOT NULL THEN CASE WHEN ?=0 THEN 0 WHEN group_id IS NULL THEN 1 ELSE 2 END
             WHEN ? AND group_id IS NOT ? THEN min(drawing,1) ELSE drawing END
      FROM gpt_policy WHERE app=? AND (? IS NULL OR EXISTS
        (SELECT 1 FROM grants WHERE app=? AND id=? AND kind='group'))`)
      .run(now,mode??null,Number(group!==undefined),group??null,search===undefined?null:Number(search),
        unlimited===undefined?null:Number(unlimited),vision===undefined?null:Number(vision),
        drawing===undefined?null:Number(drawing),Number(!!drawing),Number(group!==undefined),group??null,
        this.app,group??null,this.app,group??null)
    if(!change.changes) throw Error(this.policy()?'gpt group':'no gpt policy')
  }
  policy(now=Date.now()){
    return this.db.prepare(`SELECT version,grant_id AS id,cap,since,mode,group_id AS groupId,search,unlimited,vision,drawing,
      (SELECT count(*) FROM gpt_calls WHERE app=? AND at>?) AS used,
      (SELECT count(*) FROM gpt_calls WHERE app=? AND at>?) AS searches
      FROM gpt_policy WHERE app=?`).get(this.app,now-86400000,hash(this.app,'search'),now-86400000,this.app) as
      {version:number,id:number,cap:number,since:number,mode:GPTMode,used:number,groupId:number|null,search:number,searches:number,unlimited:number,vision:number,drawing:number}|undefined
  }
  relayState(){return this.db.prepare('SELECT * FROM standby_state WHERE app=?').get(this.app)}
  markRelay(failed=false){
    if(this.relayed())this.db.prepare('INSERT OR REPLACE INTO standby_state VALUES(?,?,?)').run(this.app,Date.now(),Number(failed))
  }
  workingCopy(changes:Delta[]=[]){
    if(this.cloud.cold())throw Error('cloud-album')
    const grant=this.policy()
    if(!grant)throw Error('standby-identity')
    applyChanges(this.db,grant,this.voice,changes)
    this.db.exec('BEGIN')
    try{
      const out=projection(this.db,grant)
      this.db.exec('COMMIT')
      return out
    }finally{if(this.db.isTransaction)this.db.exec('ROLLBACK')}
  }
  relayGeneration(){
    const version=this.db.prepare('SELECT version FROM memory_generation WHERE id=1').get()!.version
    const focus=this.db.prepare('SELECT max(at) AS recent FROM book_focus').get()!.recent
    const room=this.circle()
    return version+'-'+focus+(room?'-'+hash(JSON.stringify([people(this.db,room),guests(this.db,room)])):'')
  }
  relayDigest(){return this.db.prepare('SELECT digest FROM qq_relay WHERE app=?').get(this.app)?.digest as string|undefined}
  relayed(){return !!this.relayDigest()}
  setRelay(digest?:string){
    if(digest)this.db.prepare('INSERT OR REPLACE INTO qq_relay VALUES(?,?)').run(this.app,digest)
    else this.db.prepare('DELETE FROM qq_relay WHERE app=?').run(this.app)
  }
  // Explicitly exported once on the stopped Mac. No raw peer IDs, notes,
  // linking codes, access tokens, or data from an unapproved channel.
  standbyPolicy(appId:string){
    const grant=this.policy()
    if(!grant||hash('bot',appId)!==this.app) throw Error('no gpt policy')
    const room=(id:number)=>this.db.prepare(`SELECT g.peer,coalesce(o.origin,g.id) AS origin FROM grants g
      LEFT JOIN memory_origin o ON o.grant_id=g.id WHERE g.id=? AND g.app=?`).get(id,this.app)
    const dm=room(grant.id)?.peer
    if(typeof dm!=='string') throw Error('no gpt policy')
    const role=this.db.prepare(`SELECT c.role FROM linked_dm l JOIN group_cast c
      ON l.room=c.grant_id AND l.member=c.member AND c.role=l.role
      WHERE l.dm=? AND l.ticket IS NULL`).get(grant.id)?.role
    const g=grant.groupId
    const members=g?this.roster().list().filter(c=>c.member).map(({member,role})=>({member,role})):[]
    const group=g&&members.length?{...room(g),byName:!!this.groupRule(g)?.enabled,members}:undefined
    return {appId,route:randomBytes(16).toString('hex'),dm,role,group}
  }
  alreadyDrawn(message:string){
    return !!this.db.prepare('SELECT 1 FROM gpt_calls WHERE digest=? AND app=?').get(hash(this.app,'gpt',message),this.app)
  }
  // Unlimited mode still counts usage and rejects duplicate and unauthorized requests.
  reserveGPT(id:number,version:number,message:string,now:number,service:'gpt'|'search'='gpt'){
    const main=this.policy(now),p=this.policyFor(id,now)
    if(!main||!p||p.version!==version||id!==p.id&&id!==p.groupId)return false
    const guest=id!==main.id&&id!==main.groupId
    const auth=guest?main.id:id
    if(guest)message='linked:'+id+':'+message
    const cutoff=now-86400000
    const bucket=service==='gpt'?this.app:hash(this.app,'search')
    this.db.prepare('DELETE FROM gpt_calls WHERE app=? AND at<=?').run(bucket,cutoff)
    return !!this.db.prepare(`INSERT OR IGNORE INTO gpt_calls(app,digest,at)
      SELECT ?,?,? FROM gpt_policy WHERE app=? AND (grant_id=? OR group_id=?) AND version=?
      AND (?='gpt' OR search=1)
      AND (unlimited=1 OR cap>(SELECT count(*) FROM gpt_calls WHERE app=? AND at>?))`)
      .run(bucket,hash(this.app,service,message),now,this.app,auth,auth,version,service,bucket,cutoff).changes
  }
  clear(){
    // Removing pairings must not let a later fresh install overwrite a backup.
    this.setRelay()
    this.db.prepare('DELETE FROM dm_entry WHERE app=?').run(this.app)
    this.db.prepare('DELETE FROM cloud_state WHERE app=?').run(this.app)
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
