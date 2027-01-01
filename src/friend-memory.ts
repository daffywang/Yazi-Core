import { initLinks, linkedMemory, linkMessage, roomNotes, suitablePreference, type SharedNote } from './linked-memory.ts'
import { createHash, randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { cast, clean, duckReply, extract, forgetName, introduction, isRole, safeName, type Detail } from './friend-signals.ts'

export function initFriends(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS friends (
      grant_id INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
      member TEXT NOT NULL, name TEXT, claim TEXT, paused INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 0, ticket TEXT UNIQUE, issued INTEGER,
      PRIMARY KEY(grant_id,member)
    );
    INSERT OR IGNORE INTO friends(grant_id,member,name) SELECT grant_id,member,role FROM group_labels;
    DELETE FROM group_labels;
    CREATE TABLE IF NOT EXISTS friend_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, grant_id INTEGER NOT NULL, member TEXT NOT NULL,
      kind TEXT NOT NULL, subject TEXT NOT NULL COLLATE NOCASE, body TEXT NOT NULL, at INTEGER NOT NULL,
      FOREIGN KEY(grant_id,member) REFERENCES friends(grant_id,member) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS by_friend ON friend_notes(grant_id,member,id);
    CREATE TABLE IF NOT EXISTS friend_actions (
      digest TEXT PRIMARY KEY, grant_id INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS friend_age ON friend_actions(at);
    CREATE TABLE IF NOT EXISTS group_cast (
      grant_id INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE, role TEXT NOT NULL,
      alias TEXT NOT NULL COLLATE NOCASE, member TEXT,
      PRIMARY KEY(grant_id,role), UNIQUE(grant_id,alias), UNIQUE(grant_id,member),
      FOREIGN KEY(grant_id,member) REFERENCES friends(grant_id,member) ON DELETE CASCADE
    );
  `)
  initLinks(db)
}

type Contact={role:string,alias:string,member:string|null}
type Profile={name:string|null,paused:number,revision:number}
type Note=Detail&{id:number,at:number}
export type Action={kind:'intro'|'manage'|'recall'|'unresolved'|'persona',run:()=>string}
const roles=['师傅猫','蛤蟆子']
const privateSuffix=/[，, ]+(?:保密|这件事保密|别告诉别人|不要告诉别人|别说出去)$/
const code=()=>randomBytes(4).toString('hex')
const matches=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase()
function transaction<T>(db:DatabaseSync,fn:()=>T){
  db.exec('BEGIN IMMEDIATE')
  try{const result=fn();db.exec('COMMIT');return result}
  finally{if(db.isTransaction) db.exec('ROLLBACK')}
}

// Only the local operator can associate a public alias with an authenticated
// sender. An observation ticket identifies one introduction, grants no access,
// and cannot be redeemed through QQ. Never compare usernames or numeric QQ IDs.
export function roster(db:DatabaseSync,id:number){
  const list=()=>db.prepare('SELECT role,alias,member FROM group_cast WHERE grant_id=? ORDER BY role').all(id) as Contact[]
  const clear=()=>{
    db.prepare('UPDATE friends SET name=NULL,revision=revision+1 WHERE grant_id=? AND member IN (SELECT member FROM group_cast WHERE grant_id=?)').run(id,id)
    db.prepare('DELETE FROM group_cast WHERE grant_id=?').run(id)
    db.prepare('UPDATE friends SET claim=NULL,ticket=NULL,issued=NULL WHERE grant_id=?').run(id)
  }
  return {
    list,
    linked:(role:string)=>db.prepare('SELECT dm FROM linked_dm WHERE room=? AND role=? AND ticket IS NULL').get(id,role)?.dm,
    clear:()=>transaction(db,clear),
    setup:(cat:string,frog:string)=>transaction(db,()=>{
      if(![cat,frog].every(a=>safeName(a)&&!isRole(a))||matches(cat,frog)) throw Error('aliases')
      const current=list()
      if(current.length){
        if(roles.every((r,i)=>current.some(c=>c.role===r&&c.alias===[cat,frog][i]))) return
        throw Error('aliases exist')
      }
      roles.forEach((r,i)=>db.prepare('INSERT INTO group_cast(grant_id,role,alias) VALUES(?,?,?)').run(id,r,[cat,frog][i]))
    }),
    confirm:(cat:string,frog:string,now=Date.now())=>transaction(db,()=>{
      for(const [i,key] of [cat,frog].entries()){
        const role=roles[i]
        const entry=list().find(c=>c.role===role)
        if(!entry) throw Error('ticket')
        if(entry.member&&key==='-') continue
        const row=db.prepare('SELECT member FROM friends WHERE grant_id=? AND claim=? AND ticket=? AND issued BETWEEN ? AND ?')
          .get(id,role,key.toLowerCase(),now-900000,now)
        if(entry.member||!row) throw Error('ticket')
        db.prepare('UPDATE group_cast SET member=? WHERE grant_id=? AND role=?').run(row.member,id,role)
        db.prepare('UPDATE friends SET name=?,revision=revision+1 WHERE grant_id=? AND member=?').run(role,id,row.member)
        db.prepare('UPDATE friends SET claim=NULL,ticket=NULL,issued=NULL WHERE grant_id=? AND claim=?').run(id,role)
      }
    })
  }
}

export class Friend{
  private db:DatabaseSync
  private scope:[number,string]
  private group:boolean
  constructor(db:DatabaseSync,id:number,member:string,group:boolean){
    this.db=db
    this.scope=[id,member]
    this.group=group
  }
  private profile(){return this.db.prepare('SELECT name,paused,revision FROM friends WHERE grant_id=? AND member=?').get(...this.scope) as Profile|undefined}
  private links(){return linkedMemory(this.db,this.scope,this.group)}
  private contacts(){
    const room=this.group?this.scope[0]:this.links().current()?.room
    return room?roster(this.db,room).list():[]
  }
  private mine(){
    const member=this.group?this.scope[1]:this.links().current()?.member
    return member?this.contacts().find(c=>c.member===member):undefined
  }
  verifiedRole(){return this.mine()?.role}
  name(){
    const verified=this.verifiedRole()
    if(verified) return verified
    const own=this.profile()?.name
    if(!own) return
    const entry=this.contacts().find(c=>matches(c.alias,own)||c.role===own)
    return entry&&entry.member!==this.scope[1]?undefined:own
  }
  revision(){return this.profile()?.revision??0}
  private ensure(){
    this.db.prepare('INSERT OR IGNORE INTO friends(grant_id,member) VALUES(?,?)').run(...this.scope)
  }
  rename(name?:string){
    this.ensure()
    this.db.prepare('UPDATE friends SET name=?,claim=NULL,ticket=NULL,issued=NULL,revision=revision+1 WHERE grant_id=? AND member=?')
      .run(name??null,...this.scope)
  }
  private change(event:string,now:number,perform:()=>string){
    return transaction(this.db,()=>{
      const digest=createHash('sha256').update(JSON.stringify([...this.scope,event])).digest('hex')
      this.db.prepare('DELETE FROM friend_actions WHERE at<?').run(now-7*86400000)
      if(!this.db.prepare('INSERT OR IGNORE INTO friend_actions VALUES(?,?,?)').run(digest,this.scope[0],now).changes)
        return '这条已经处理过啦。'
      this.ensure()
      return perform()
    })
  }
  private notes(){
    return this.db.prepare('SELECT id,kind,subject,body,at FROM friend_notes WHERE grant_id=? AND member=? ORDER BY id DESC LIMIT 120')
      .all(...this.scope) as Note[]
  }
  observe(line:string,event:string,now:number,revision:number){
    const plain=clean(line)
    const confidential=!this.group&&privateSuffix.test(plain)
    const detail=extract(confidential?plain.replace(privateSuffix,''):plain)
    if(!detail) return
    this.change(event,now,()=>{
      if(this.profile()?.paused||this.revision()!==revision) return ''
      const {kind,subject,body}=detail
      let hidden=confidential
      if(kind==='喜欢'||kind==='不喜欢'){
        hidden=hidden||!!this.db.prepare('SELECT 1 FROM friend_notes n JOIN note_privacy p ON p.id=n.id WHERE n.grant_id=? AND n.member=? AND n.subject=?').get(...this.scope,subject)
        this.db.prepare("DELETE FROM friend_notes WHERE grant_id=? AND member=? AND kind IN ('喜欢','不喜欢') AND subject=?").run(...this.scope,subject)
      }else{
        this.db.prepare('DELETE FROM friend_notes WHERE grant_id=? AND member=? AND body=?').run(...this.scope,body)
      }
      const saved=this.db.prepare('INSERT INTO friend_notes(grant_id,member,kind,subject,body,at) VALUES(?,?,?,?,?,?)').run(...this.scope,kind,subject,body,now)
      if(hidden) this.db.prepare('INSERT INTO note_privacy VALUES(?)').run(saved.lastInsertRowid)
      this.db.prepare('DELETE FROM friend_notes WHERE id IN (SELECT id FROM friend_notes WHERE grant_id=? AND member=? ORDER BY id DESC LIMIT -1 OFFSET 120)').run(...this.scope)
      return ''
    })
  }
  hints(question:string){
    if(this.profile()?.paused) return []
    const name=this.name()
    const items=this.notes().filter(r=>related(question,r)).slice(0,2)
    const hints=items.map(r=>'对方曾说「'+r.body+'」')
    const link=!this.group&&this.links().current()
    if(link&&hints.length<2){
      for(const row of roomNotes(this.db,link)){
        if(related(question,row)){
          hints.push(groupLine(row))
          if(hints.length>=2) break
        }
      }
    }
    return [...(name?['当前说话人叫'+name]:[]),...hints]
  }
  private introduce(name:string,explicit:boolean,now:number){
    const alias=this.mine()
    if(alias&&matches(alias.alias,name)) name=alias.role
    if(alias) return '我记得，你是'+alias.role+'。'+(alias.role===name?'Nie～':'已核对的身份会保留。')
    if(!explicit&&this.profile()?.paused) return '自动记忆已暂停，这次没有保存称呼。'
    const reserved=this.contacts().find(c=>c.role===name||matches(c.alias,name))
    if(reserved&&!alias){
      if(reserved.member) return '这个名字已有群友档案，我不会据此认人。请用自己的其他称呼。'
      const ticket=code()
      this.db.prepare('UPDATE friends SET claim=?,ticket=?,issued=? WHERE grant_id=? AND member=?')
        .run(reserved.role,ticket,now,...this.scope)
      return '收到啦，'+reserved.role+'。请让群主核对这条消息的发送账号，核对号 '+ticket+'，15 分钟内有效。'
    }
    this.rename(name)
    if(explicit) return '记住啦，以后叫你'+name+'。'
    return 'Nie～'+(isRole(name)?cast[name].hello:'你好，'+name+'！我叫鸭仔，记住你啦。')
  }
  private recall(q:string){
    const items=this.notes()
    const name=this.name()
    const intro=name?name+'，':''
    const prefs=/喜欢|爱吃|偏好|讨厌|忌口|不吃/.test(q)
    const kinds=prefs?items.filter(r=>r.kind==='喜欢'||r.kind==='不喜欢'):
      /聊了|讨论|聊过|谈过/.test(q)?items.filter(r=>r.kind==='话题'):
      /带|拿|送|经历|做了|一起|去哪|发生|玩了|去了/.test(q)?items.filter(r=>r.kind==='经历'):items
    let selected=kinds.filter(r=>related(q,r))
    if(!selected.length){
      if(prefs&&!/(什么|啥|哪些|哪种)(?:东西|食物|好吃的)?(?:[呀啊吗呢？?！!。~～ ]*)$/.test(q)) return
      if(/(?:还)?记得.{1,24}(?:那件事|这件事|的事|吗|[?？])/.test(q)&&!/[哪什啥]|上次|之前|最近|刚才/.test(q)) return
      selected=prefs?kinds.filter(r=>r.kind===(/不喜欢|不吃|讨厌|忌口/.test(q)?'不喜欢':'喜欢')):
        /带|拿|送/.test(q)?kinds.filter(r=>/带|拿|送/.test(r.body)):
        /一起/.test(q)?kinds.filter(r=>/一起|咱|我们|和你|跟你/.test(r.body)):kinds
    }
    if(!selected.length) return
    const lines=selected.slice(0,/上次|最近一次|刚才/.test(q)?1:3).map(r=>r.kind==='话题'?'我们'+r.body:'你说过「'+r.body+'」')
    return intro+lines.join('，')+'。'
  }

  plan(raw:string,event:string,now:number):Action|undefined{
    const line=clean(raw)
    if(!line||line.length>120||/[\r\n]/.test(raw)) return
    const local=(answer:string,kind:Action['kind']='recall'):Action=>({kind,run:()=>answer})
    const write=(fn:()=>string,kind:Action['kind']='manage'):Action=>({kind,run:()=>this.change(event,now,fn)})
    if(linkMessage.test(line)) return write(()=>this.links().command(line,now))
    if(forgetName.test(line)) return write(()=>{
      if(this.group) this.db.prepare('UPDATE group_cast SET member=NULL WHERE grant_id=? AND member=?').run(...this.scope)
      this.rename()
      return this.verifiedRole()?'已清除私聊称呼。若也要解除群身份关联，请发「取消关联」。':'已清除你的称呼和账号关联。'
    })
    const intro=introduction(line)
    if(intro) return intro.invalid?local('没有保存。请用简短的个人称呼。','manage'):
      write(()=>this.introduce(intro.name,!!intro.explicit,now),intro.explicit?'manage':'intro')
    const browse=/^(?:我的|查看)(?:自动记忆|共同回忆)(?:\s+(\d{1,3}))?$/.exec(line)
    if(browse){
      const page=Math.max(1,Number(browse[1]||1))
      const notes=this.notes().slice((page-1)*7)
      return local('自动记忆'+(this.profile()?.paused?'已暂停':'已开启')+'。'+(this.name()?'称呼为'+this.name()+'。':'')+
        (notes.length?'\n'+notes.slice(0,7).map(r=>'#'+r.id+' '+new Date(r.at).toLocaleDateString('zh-CN')+' '+r.body).join('\n'):'还没有这页记录。')+
        (notes.length>7?'\n下一页发「我的自动记忆 '+(page+1)+'」。':''),'manage')
    }
    const toggle=/^(暂停|关闭|开启|恢复)自动记忆$/.exec(line)
    if(toggle) return write(()=>{
      const paused=Number(/暂停|关闭/.test(toggle[1]))
      this.db.prepare('UPDATE friends SET paused=?,revision=revision+1 WHERE grant_id=? AND member=?').run(paused,...this.scope)
      return paused?'已暂停你的自动记忆。旧记录可查看或删除。':'已开启你的自动记忆。'
    })
    if(line==='清空自动记忆') return local('确定删除这里的自动记忆和你的称呼？请发「确认清空自动记忆」。手动记录和已核对的身份会保留。','manage')
    if(line==='确认清空自动记忆') return write(()=>{
      this.db.prepare('DELETE FROM friend_notes WHERE grant_id=? AND member=?').run(...this.scope)
      this.rename()
      return '已清空你的自动记忆和称呼。'+(this.verifiedRole()?'已核对的身份会保留。':'')
    })
    const del=/^(?:删除|忘掉|忘记)(?:自动记忆\s*#?(\d{1,12})|刚才那件事|上一条自动记忆)$/.exec(line)
    if(del) return write(()=>{
      const id=Number(del[1]||this.notes()[0]?.id||0)
      this.db.prepare('UPDATE friends SET revision=revision+1 WHERE grant_id=? AND member=?').run(...this.scope)
      return this.db.prepare('DELETE FROM friend_notes WHERE grant_id=? AND member=? AND id=?').run(...this.scope,id).changes?'已忘记这条自动记忆。':'没有找到这条自动记忆。'
    })
    const q=line.replace(/\s+/g,'').replace(/[呀吗呢啊？?！!。~～ ]+$/,'')
    if(/^(?:那|你(?:还)?记得|还记得|知道|你知道|你认识)?我(?:在群里)?(?:是谁|叫什么(?:名字)?|的名字|是你(?:的)?谁)?$/.test(q)&&q!=='我'){
      const name=this.name(),alias=this.mine()
      if(!name) return local('还没确认你的称呼呢，可以告诉我「我叫小林」。')
      return local('你是'+(alias?alias.alias+'，也就是':'')+name+(isRole(name)?'，'+cast[name].relation:'')+'呀。')
    }
    const link=this.links().current()
    if((this.group||link)&&/谁|认识|记得|关系|叫什么|什么人/.test(q)){
      const contacts=this.contacts()
      if(/^(?:你(?:还)?记得)?(?:群里(?:都有谁|有谁|谁是谁)|大家都是谁|你认识谁|谁是谁)$/.test(q)){
        const names=this.db.prepare('SELECT DISTINCT name FROM friends WHERE grant_id=? AND name IS NOT NULL ORDER BY name LIMIT 30').all(this.group?this.scope[0]:link!.room)
        const labels=contacts.map(c=>c.alias+' 是'+c.role)
        for(const n of names) if(!contacts.some(c=>c.role===n.name||matches(c.alias,String(n.name)))) labels.push(String(n.name))
        return local(labels.length?'本群我认识的有 '+labels.join('、')+'。':'等大家自我介绍，我就能记住了。')
      }
      const who=q.replace(/^(?:你(?:还)?(?:记得|知道)|请问)/,'')
      const pair=/^(.{1,12}?)(?:和|跟|与|、)(.{1,12}?)(?:是|有)?(?:什么关系|谁|什么人)$/.exec(who)
      const find=(label:string)=>label==='我'?contacts.find(c=>c.role===this.verifiedRole()):contacts.find(c=>[c.alias,c.role].some(a=>matches(label,a)))
      const first=pair&&find(pair[1]),second=pair&&find(pair[2])
      if(first&&second&&first!==second){
        const cat=contacts.find(c=>c.role==='师傅猫')!,frog=contacts.find(c=>c.role==='蛤蟆子')!
        return local(cat.alias+' 是师傅猫，'+frog.alias+' 是蛤蟆子。师傅猫是蛤蟆子的女朋友，他们都是我的好朋友。')
      }
      for(const c of contacts){
        if([c.alias,c.role].some(a=>[a+'是谁','谁是'+a,'你认识'+a,'你还记得'+a,a+'是你的谁',a+'叫什么'].some(s=>matches(q,s)||matches(who,s))))
          return local(c.alias+' 是'+c.role+(isRole(c.role)?'，'+cast[c.role].relation:'')+'。')
      }
    }
    if(/^(?:你|鸭仔)?(?:更|最)?喜欢(?:我|师傅猫|蛤蟆子)还是(?:我|师傅猫|蛤蟆子)$/.test(q)&&this.verifiedRole())
      return local('哼，想让我选边站呀？蛤蟆子是我的发小，师傅猫也是我的好朋友。两个都喜欢，少一个都不行，Nie～','persona')
    if(/^(?:那|哼，?)?我(?:可|要|真|真的)?生气了$/.test(q))
      return local('哎呀，'+(this.verifiedRole()??'')+'别生我的气嘛。刚才哪句话惹你不开心了？我好好听。','persona')
    if(this.group&&/私聊|私下/.test(q)&&/说了|聊了|聊过|说过|说的|记录|内容|告诉我|发给我|转述|复述|秘密/.test(q))
      return local('私下说的话我会替大家保密。想分享的事，让本人来说吧。','persona')
    if(!this.group&&/^群聊回忆(?:\s+\d{1,3})?$/.test(line)){
      if(!link) return local('先在这里发「关联群身份 师傅猫」或「关联群身份 蛤蟆子」，完成群账号关联。','manage')
      const page=Math.max(1,Number(line.slice(4).trim()||1))
      const rows=roomNotes(this.db,link).slice((page-1)*7,page*7+1)
      return local(rows.length?rows.slice(0,7).map(groupLine).join('\n')+(rows.length>7?'\n下一页发「群聊回忆 '+(page+1)+'」。':''):'暂时没有这页群聊回忆。','manage')
    }
    if(link&&!this.profile()?.paused){
      if(this.group){
        const idea=suitablePreference(this.db,link,line)
        if(idea) return local(idea,'persona')
      }else if(/什么|哪|谁|啥|吗|[?？]/.test(line)&&/记得|喜欢|爱吃|上次|之前|群里|群聊|刚才|带了|送了|一起/.test(line)&&!/(?:私聊|秘密|保密|单独|私下)/.test(line)){
        const target=this.contacts().find(c=>q.includes(c.role)||q.toLowerCase().startsWith(c.alias.toLowerCase()))
        const groupOnly=/群里|群聊|群中/.test(q)||!!target
        if(groupOnly||/我|咱/.test(q)){
          const notes=roomNotes(this.db,link).filter(r=>target?r.role===target.role:/谁|大家/.test(q)||r.mine)
          const mine=groupOnly?[]:this.notes()
          const filter=(r:Detail)=>/喜欢|爱吃/.test(q)?r.kind===(/不喜欢|不爱吃/.test(q)?'不喜欢':'喜欢'):
            /带|拿|送/.test(q)?/带|拿|送/.test(r.body):/聊过|聊了/.test(q)?r.kind==='话题':
            /一起|经历|做了|去了|发生/.test(q)?r.kind==='经历':true
          const all=[...notes,...mine].filter(filter).sort((a,b)=>b.at-a.at)
          const hits=all.filter(r=>related(q,r))
          const best=hits.length?hits:/什么|啥|哪|谁/.test(q)?all:[]
          if(best.length) return local(best.slice(0,/上次|刚才/.test(q)?1:3).map(r=>'mine' in r?groupLine(r):'这里你说过「'+r.body+'」').join('。'))
          if(groupOnly) return local('群里这件事我还没记下来。','unresolved')
        }
      }
    }
    const food=duckReply(line)
    if(food) return local(food,'persona')
    if(/^(?:(?:那|你|你还|还)?记得|我们(?:上次|之前|一起)|咱(?:俩|们)(?:上次|之前|一起)|我(?:和你|跟你|上次|之前|刚才|最喜欢|喜欢|偏好|不喜欢|不爱吃|爱吃|带了|拿了|送了))/.test(line)&&
      /什么|哪|谁|多少|啥|吗|[?？]/.test(line)){
      const answer=this.recall(line)
      if(answer) return local(answer)
      return local('这件事我还没有记下来，不敢乱猜。','unresolved')
    }
  }
}

function groupLine(row:SharedNote){
  return '群里'+(row.mine?'你':row.role??'一位群友')+(row.kind==='话题'?row.body:'说过「'+row.body+'」')
}

function related(question:string,note:Detail){
  const s=note.subject.toLowerCase(),q=question.toLowerCase()
  if(s.length<2) return q.includes(s)
  for(let i=0;i<s.length-1;i++) if(q.includes(s.slice(i,i+2))) return true
  return false
}
