import {offlineReview} from './reflections.mjs'
import { createCipheriv,createDecipheriv,hkdfSync,randomBytes } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { clean,extract } from '../src/friend-signals.ts'
import { recallLife } from '../src/lifetime.ts'
import { policyDigest } from '../src/relay-auth.ts'
import { sensitive } from '../src/sensitive.ts'

// Separate from the end-to-end encrypted D1/R2 backup. Only this authenticated
// coordinator can read this reduced working copy. Never insert it in an AI prompt.
export class StandbyMemory {
  constructor(store,secret,p){
    this.store=store
    this.sql=store.sql
    this.policy=p
    this.key=Buffer.from(hkdfSync('sha256',secret,p.route,'yazi-active-41/'+policyDigest(p),32))
    this.sql.exec('CREATE TABLE IF NOT EXISTS circle_routes(id INTEGER PRIMARY KEY,packet BLOB NOT NULL)')
    this.sql.exec('CREATE TABLE IF NOT EXISTS active_book(part INTEGER PRIMARY KEY, packet BLOB NOT NULL)')
    this.sql.exec('CREATE TABLE IF NOT EXISTS pending_notes(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,packet BLOB NOT NULL)')
    this.sql.exec('CREATE TABLE IF NOT EXISTS pulses(bucket TEXT PRIMARY KEY,at INTEGER)')
    this.sql.exec('CREATE TABLE IF NOT EXISTS pointers(slot TEXT PRIMARY KEY,at INTEGER,packet BLOB)')
  }
  seal(scope,value){
    const iv=randomBytes(12)
    const enc=createCipheriv('aes-256-gcm',this.key,iv)
    enc.setAAD(Buffer.from(scope))
    return Buffer.concat([iv,enc.update(Buffer.from(JSON.stringify(value))),enc.final(),enc.getAuthTag()])
  }
  open(scope,data){
    const b=Buffer.from(data)
    const dec=createDecipheriv('aes-256-gcm',this.key,b.subarray(0,12))
    dec.setAAD(Buffer.from(scope))
    dec.setAuthTag(b.subarray(-16))
    return JSON.parse(Buffer.concat([dec.update(b.subarray(12,-16)),dec.final()]).toString())
  }
  clear(){
    for(const table of ['circle_routes','active_book','pending_notes','pointers','pulses'])this.sql.exec('DELETE FROM '+table)
  }
  touch(bucket,reset){
    if(reset)this.sql.exec('DELETE FROM pulses WHERE bucket=?',bucket)
    else this.sql.exec('INSERT OR REPLACE INTO pulses VALUES(?,?)',bucket,Date.now())
  }
  recent(bucket){return this.sql.exec('SELECT at FROM pulses WHERE bucket=?',bucket).toArray()[0]}
  pending(limit=50){
    return this.sql.exec('SELECT * FROM pending_notes ORDER BY seq LIMIT ?',limit).toArray()
      .map(row=>({...this.open('delta/'+row.id,row.packet),id:row.id,seq:row.seq}))
  }
  stats(){
    const count=table=>this.sql.exec('SELECT count(*) AS n FROM '+table).toArray()[0].n
    return {ready:!!count('active_book'),waiting:count('pending_notes')}
  }
  route(group,peer,hello){
    const row=this.sql.exec('SELECT packet FROM circle_routes WHERE id=1').toArray()[0]
    if(!row)return
    const r=this.open('circle',row.packet)
    if(!group&&r.cat===peer)return 'cat'
    if(group?r.introduced.includes(peer):r.guests.some(g=>g.peer===peer))return 'guest'
    if(hello)return 'hello'
  }
  exchange({snapshot,ack=0}){
    if(!Number.isSafeInteger(ack)||ack<0||ack&&!snapshot)throw Error('invalid acknowledgement')
    if(snapshot){
      const allowed=new Set(this.policy.group?.members.map(m=>m.role))
      if(this.policy.role)allowed.add('dm')
      const routes=snapshot.routes
      if(routes){
        const id=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
        if(!Array.isArray(routes.guests)||!Array.isArray(routes.introduced)||
           routes.guests.some(g=>!id(g.peer)||!id(g.member))||routes.introduced.some(v=>!id(v)))throw Error('routes')
        if(routes.cat!==undefined){
          if(!id(routes.cat)||routes.cat===this.policy.dm||!allowed.has('师傅猫')||this.policy.role!=='蛤蟆子')throw Error('routes')
          allowed.add('dm:'+routes.cat)
        }
      }
      if(!Array.isArray(snapshot.slots)||snapshot.slots.length>4||snapshot.slots.some(s=>
        !allowed.has(s.slot)||!Array.isArray(s.notes)||s.rows&&(s.slot!=='dm'||this.policy.role!=='蛤蟆子')))throw Error('scope')
      if(snapshot.shared&&!Array.isArray(snapshot.shared))throw Error('scope')
      const wire=this.seal('active',{slots:snapshot.slots,shared:snapshot.shared??[]})
      this.store.transactionSync(()=>{
        this.sql.exec('DELETE FROM circle_routes')
        if(routes)this.sql.exec('INSERT INTO circle_routes VALUES(1,?)',this.seal('circle',routes))
        this.sql.exec('DELETE FROM active_book')
        for(let pos=0;pos<wire.length;pos+=512000)this.sql.exec('INSERT INTO active_book VALUES(?,?)',pos,wire.subarray(pos,pos+512000))
        this.sql.exec('DELETE FROM pending_notes WHERE seq<=?',ack)
        this.sql.exec('DELETE FROM pointers')
      })
    }
    return {changes:this.pending(),...this.stats()}
  }
  view(){
    const parts=this.sql.exec('SELECT packet FROM active_book ORDER BY part').toArray()
    if(!parts.length)return {slots:[],shared:[]}
    const {slots,shared}=this.open('active',Buffer.concat(parts.map(part=>Buffer.from(part.packet))))
    for(const {line,slot,at,focus,edition} of this.pending(-1)){
      const s=slots.find(s=>s.slot===slot)
      if(!s)continue
      if(focus){
        if(s.edition===edition&&at>(s.last?.at??0))s.last={id:focus,at}
        continue
      }
      if(line==='暂停自动记忆'){slots.splice(slots.indexOf(s),1);continue}
      const note=extract(line)
      if(!note)continue
      if(note.kind!=='经历')s.notes=s.notes.filter(n=>n.subject!==note.subject||n.kind==='经历')
      s.notes.push({...note,at})
    }
    return {slots,shared}
  }
  record(msg,line,focus,edition){
    this.sql.exec('INSERT OR IGNORE INTO pending_notes(id,packet) VALUES(?,?)',msg.digest,
      this.seal('delta/'+msg.digest,{slot:msg.group?msg.role:(msg.slot??'dm'),at:Date.now(),line,focus,edition}))
  }
  answer(msg){
    if(msg.attachment||msg.macOnly||!msg.role||sensitive.test(msg.text))return
    const {slots:all,shared}=this.view()
    const slot=msg.group?msg.role:(msg.slot??'dm'),self=all.find(s=>s.slot===slot)
    if(!self)return
    const q=clean(msg.text)
    if(/^(?:暂停|关闭)自动记忆$/.test(q)){
      this.record(msg,'暂停自动记忆')
      return '我先停下自动记忆，等 Mac 连回来也会同步。'
    }
    if(/^(?:更正|清空|删除|忘掉|忘记|恢复自动|开启自动|确认|关联|取消|本地[：:])|保密|别告诉|别记|不要记/.test(q))return
    const rows=msg.group||slot!=='dm'?shared:self.rows
    const review=offlineReview(q,msg,all,self,rows,Date.now())
    if(review)return review
    if(rows?.length){
      const prev=this.sql.exec('SELECT * FROM pointers WHERE slot=?',slot).toArray()[0]
      const last=prev&&prev.at>=(self.last?.at??0)?{id:this.open('pointer/'+slot,prev.packet),at:prev.at}:self.last
      const focus=last&&Date.now()-last.at<120000?last.id:undefined
      const hit=recallLife(rows,q,focus)
      if(hit){
        this.sql.exec('INSERT OR REPLACE INTO pointers VALUES(?,?,?)',slot,Date.now(),this.seal('pointer/'+slot,hit.id))
        if(!msg.group&&self.edition)this.record(msg,'',hit.id,self.edition)
        return hit.text
      }
    }
    // Group questions can never select the DM slot. A linked DM can also
    // consult group memories, including a named companion's group statements.
    if(/记得|回忆|以前|喜欢什么|喜欢啥|说过|上次|那次|还记不记得/.test(q)){
      const named=['师傅猫','蛤蟆子'].find(role=>q.includes(role))
      const terms=q.replace(/鸭仔|你还记得|还记不记得|记得|查回忆|群里|我们|一起|以前|那次|上次|说过|师傅猫|蛤蟆子|什么|吗|[?？。，,呀呢我你 ]/g,'')
      const pool=all.filter(s=>named?s.slot===named:
        s.slot===msg.role||!msg.group&&s.slot===slot&&!/群里|群聊/.test(q))
      const notes=pool.flatMap(s=>s.notes.map(n=>({...n,slot:s.slot}))).sort((a,b)=>b.at-a.at)
      const hit=notes.find(n=>{
        if(/不喜欢/.test(q))return n.kind==='不喜欢'&&(!terms.replace('不喜欢','')||n.body.includes(terms))
        if(/喜欢/.test(q)&&n.kind!=='喜欢')return false
        if(!terms||n.body.includes(terms))return true
        for(let i=1;i<terms.length;i++)if(n.body.includes(terms.slice(i-1,i+1)))return true
        return false
      })
      if(hit)return (hit.slot==='dm'||hit.slot.startsWith('dm:')?'你跟我说过':(hit.slot===msg.role?'你':hit.slot)+'在群里说过')+'「'+hit.body+'」。'
    }
    const detail=extract(q)
    if(detail&&detail.kind!=='话题')this.record(msg,q)
  }
}
