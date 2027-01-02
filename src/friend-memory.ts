import {ownChoice} from './choices.ts'
import {reflection} from './reflections.ts'
import {duplicate} from './episode-index.ts'
import {personalBook,sharedScenes} from './lifetime-store.ts'
import {asksAboutMemory,recallLife} from './lifetime.ts'
import {continuation,mergeEpisode,noSave} from './episode-merge.ts'
import {characterFollowUp,characterAnswer} from './story-followup.ts'
import { reminisce } from './memory-voice.ts'
import { personalReply, type VoiceTurns } from './voice.ts'
import { castNames, namedCompanions, trioCue } from './participants.ts'
import { relationQuestion, relationReply } from './relations.ts'
import {eventQuestion,recallEvent} from './event-recall.ts'
import {trimReaction} from './episode.ts'
import { bondQuestion, bondReply, followThrough } from './bond.ts'
import { initStory, storyFocus, storyTurn, storyQuote, historyEnds, shown, latestPointer, forgetStory, storyNext, visibleStory } from './story.ts'
import { initTopics, tagNote, relationship, tradition, association, rememberSuggestion } from './associations.ts'
import { sensitive } from './gpt-route.ts'
import { initLinks, linkedMemory, linkMessage, suitablePreference, type Link } from './linked-memory.ts'
import { initArchive, indexNote, readNotes, archiveCommand, pageOffset, type Note, type Query } from './memory-archive.ts'
import { createHash, randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { cast, clean, duckReply, extract, forgetName, introduction, isRole, safeName } from './friend-signals.ts'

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
  initArchive(db)
  initTopics(db)
  initStory(db)
}

type Contact={role:string,alias:string,member:string|null}
type Profile={name:string|null,paused:number,revision:number}
export type Action={kind:'intro'|'manage'|'recall'|'unresolved'|'persona'|'association'|'story'|'reported',run:()=>string,sent?:()=>void,valid?:()=>boolean}
const roles=['师傅猫','蛤蟆子']
const privateSuffix=/[，, ]+(?:保密|这件事保密|别告诉别人|不要告诉别人|别说出去)$/
const code=()=>randomBytes(4).toString('hex')
const matches=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase()
function transaction<T>(db:DatabaseSync,fn:()=>T){
  if(db.isTransaction)return fn()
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

// Short-lived cursor across the two local processes, never backed up.
export class Friend{
  private db:DatabaseSync
  private scope:[number,string]
  private group:boolean
  private voice:VoiceTurns
  constructor(db:DatabaseSync,id:number,member:string,group:boolean,voice:VoiceTurns){
    this.voice=voice
    this.db=db
    this.scope=[id,member]
    this.group=group
  }
  currentVoice(now:number){return this.voice.read(this.scope,this.verifiedRole(),now)}
  listeningSession(now:number){
    if(this.voice.pending(this.scope,now))return this.voice.thread(this.scope,this.verifiedRole(),now)
  }
  endStory(){
    forgetStory(this.db,this.scope)
    if(!this.group)this.db.prepare('DELETE FROM book_focus WHERE dm=?').run(this.scope[0])
  }
  private recallBook(text:string,now:number):Action|undefined{
    if(this.group||this.profile()?.paused||this.listeningSession(now)?.waiting||
      /^(?:查回忆|更正|忘记|删除|暂停|清空|本地[：:]|我的自动记忆|你还记得我喜欢)/.test(text))return
    const [id,sender]=this.scope
    const book=personalBook(this.db,id,sender)
    if(!book)return
    const last=this.db.prepare('SELECT * FROM book_focus WHERE dm=?').get(id) as {key:string,id:string,at:number}|undefined
    const focus=last&&last.key===book.key&&now>=last.at&&now-last.at<120000?last.id:undefined
    if(book.offlineTotal&&/旧相册|人生相册|历史记忆/.test(text)){
      const valid=()=>personalBook(this.db,id,sender)?.key===book.key
      return {kind:'recall',valid,run:()=>'云端相册有 '+book.offlineTotal+' 条，现在只能翻到本机常驻的 '+book.rows.length+' 条。联网加载完成后可以再问我。'}
    }
    const match=recallLife(book.rows,text,focus,'蛤蟆子')
    if(!match)return
    const valid=()=>personalBook(this.db,id,sender)?.key===book.key
    return {kind:'recall',run:()=>match.text,valid,sent:()=>{
      if(!valid())return
      forgetStory(this.db,this.scope)
      this.db.prepare('INSERT OR REPLACE INTO book_focus VALUES(?,?,?,?)').run(id,book.key,match.id,now)
    }}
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
  continuation(line:string,now:number){
    if(!continuation.test(clean(line)))return
    const part=storyFocus(this.db,this.scope,undefined,now)
    if(part?.direction==='detail'&&now>=part.story.at&&now-part.story.at<120000)return part.story
  }
  observeSequence(lines:string[],event:string,now:number,revision:number){
    const detail=mergeEpisode(lines,true)
    if(detail)this.save(detail,false,event,now,revision)
  }
  observe(line:string,event:string,now:number,revision:number,previous?:{id:number,body:string}){
    if(line.length>120)return
    const plain=trimReaction(clean(line))
    const confidential=!this.group&&privateSuffix.test(plain)
    const combined=previous&&mergeEpisode([...previous.body.split('；'),plain])
    const detail=combined??extract(confidential?plain.replace(privateSuffix,''):plain)
    if(!detail) return
    this.save(detail,confidential,event,now,revision,combined?previous:undefined)
  }
  private reindex(id:number,detail:NonNullable<ReturnType<typeof extract>>){
    this.db.prepare('DELETE FROM recall_terms WHERE note_id=?').run(id)
    this.db.prepare('DELETE FROM note_topics WHERE note=?').run(id)
    this.db.prepare('DELETE FROM recall_cooldown WHERE note=?').run(id)
    this.db.prepare('DELETE FROM story_cursor WHERE anchor=? OR last=?').run(id,id)
    indexNote(this.db,id,this.scope[0],detail)
    tagNote(this.db,id,detail.body)
  }
  private save(detail:NonNullable<ReturnType<typeof extract>>,confidential:boolean,event:string,now:number,
    revision:number,previous?:{id:number,body:string}){
    this.change(event,now,()=>{
      if(this.profile()?.paused||this.revision()!==revision) return ''
      const {kind,subject,body}=detail
      if(previous){
        const id=previous.id
        const result=this.db.prepare(`UPDATE friend_notes SET body=? WHERE id=? AND grant_id=? AND member=?
          AND kind='经历' AND body=?`).run(body,id,...this.scope,previous.body)
        if(!result.changes)return ''
        this.reindex(id,detail)
        shown(this.db,this.scope,now,{story:{id,at:now,body,fromRoom:false},anchor:id,direction:'detail',related:false})
        return ''
      }
      if(kind==='经历'){
        const same=duplicate(this.db,this.scope,body,now)
        if(same){
          if(confidential)this.db.prepare('INSERT OR IGNORE INTO note_privacy VALUES(?)').run(same.id)
          shown(this.db,this.scope,now,latestPointer({...same,fromRoom:false}))
          return ''
        }
      }
      let hidden=confidential
      if(kind==='喜欢'||kind==='不喜欢'){
        hidden=hidden||!!this.db.prepare('SELECT 1 FROM friend_notes n JOIN note_privacy p ON p.id=n.id WHERE n.grant_id=? AND n.member=? AND n.subject=?').get(...this.scope,subject)
        this.db.prepare("DELETE FROM friend_notes WHERE grant_id=? AND member=? AND kind IN ('喜欢','不喜欢') AND subject=?").run(...this.scope,subject)
      }else if(kind==='话题'){
        this.db.prepare('DELETE FROM friend_notes WHERE grant_id=? AND member=? AND body=?').run(...this.scope,body)
      }
      const saved=this.db.prepare('INSERT INTO friend_notes(grant_id,member,kind,subject,body,at) VALUES(?,?,?,?,?,?)').run(...this.scope,kind,subject,body,now)
      if(hidden) this.db.prepare('INSERT INTO note_privacy VALUES(?)').run(saved.lastInsertRowid)
      indexNote(this.db,saved.lastInsertRowid,this.scope[0],detail)
      if(kind==='经历'){
        tagNote(this.db,saved.lastInsertRowid,body)
        const id=Number(saved.lastInsertRowid)
        shown(this.db,this.scope,now,{story:{id,at:now,body,fromRoom:false},anchor:id,direction:'detail',related:false})
      }
      return ''
    })
  }
  hints(question:string){
    if(this.profile()?.paused) return []
    const name=this.name()
    const link=!this.group&&this.links().current()
    const query={match:question,limit:2,forModel:true}
    // For a named outing, an unfiltered keyword hit could be a photo subject
    // or someone else's story. Use only the participant-aware lookup below.
    const named=trioCue.test(question)||namedCompanions(question).length>0
    const candidates=named?[]:readNotes(this.db,this.scope,query)
    if(link&&!named) candidates.push(...readNotes(this.db,{link},query))
    const hints=candidates.sort(newestRelevant).slice(0,2).map(r=>r.mine===null?'对方曾说「'+r.body+'」':groupLine(r))
    if(!hints.length){
      const past=association(this.db,this.scope,question,link||undefined,false,0,this.verifiedRole(),true)
      if(past) hints.push('对方曾在'+(past.fromRoom?'群里':'这里')+'说过「'+past.body+'」，只在相关时自然提起')
    }
    return [...(name?['当前说话人叫'+name]:[]),...hints]
  }
  private introduce(name:string,explicit:boolean,now:number){
    const alias=this.mine()
    if(alias&&matches(alias.alias,name)) name=alias.role
    if(alias) return '我记得，你是'+alias.role+'。'+(alias.role===name?'Nie～':'已核对的身份会保留。')
    if(!explicit&&this.profile()?.paused) return '自动记忆已暂停，这次没有保存称呼。'
    if(!this.group&&!alias&&this.db.prepare(`SELECT 1 FROM grants d JOIN grants g ON g.app=d.app
      JOIN circles x ON x.room=g.id JOIN group_cast c ON c.grant_id=g.id
      WHERE d.id=? AND (c.role=? OR c.alias=? COLLATE NOCASE)`).get(this.scope[0],name,name))
      return '这个身份需要原群账号确认。我先保留你自己的称呼。'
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
  private recall(q:string,link?:Link){
    const target=link&&!/我们|我.{0,8}(?:和|跟|与)(?:师傅猫|蛤蟆子)|(?:师傅猫|蛤蟆子)(?:和|跟|与)我|咱/.test(q)?this.contacts().find(c=>q.includes(c.role)||q.toLowerCase().startsWith(c.alias.toLowerCase())):undefined
    const roomOnly=!!link&&(/群里|群聊|群中/.test(q)||!!target)
    const room=link?{link,role:target?.role,mineOnly:!target&&!/谁|大家/.test(q)}:undefined
    const prefs=/喜欢|爱吃|偏好|讨厌|忌口|不吃/.test(q)
    const kinds:Query['kinds']=prefs?['喜欢','不喜欢']:/聊了|讨论|聊过|谈过/.test(q)?['话题']:
      /带|拿|送|经历|做了|一起|去哪|发生|玩了|去了|吃了/.test(q)?['经历']:undefined
    const oldest=/最早|最初|第一次/.test(q)
    const limit=oldest||/上次|最近一次|刚才/.test(q)?1:3
    const lookup=(filter:Partial<Query>)=>{
      const query={limit,oldest,kinds,...filter}
      const rows=roomOnly?[]:readNotes(this.db,this.scope,query)
      if(room) rows.push(...readNotes(this.db,room,query))
      return rows.sort(oldest?(a,b)=>b.score-a.score||a.id-b.id:newestRelevant).slice(0,limit)
    }
    let selected=lookup({match:q})
    if(!selected.length){
      // A named place that has no matching note must not silently become
      // the most recent unrelated outing.
      if(/(?:在|去过|去了)(?:[\p{Script=Han}A-Za-z]{2,16}?)(?:一起|那次|那天|那年|吃|玩|做|看|拍|发生|的事)/u.test(q)) return
      if(!prefs&&!target&&!roomOnly&&!this.profile()?.paused&&/记得|回忆|那次/.test(q)){
        const past=association(this.db,this.scope,q,link,false,0,this.verifiedRole())
        if(past) return '我联想到'+(past.fromRoom?'群里':'这里')+'你说过的「'+past.body+'」。你想的是这次吗？'
      }
      if(prefs&&!/(什么|啥|哪些|哪种)(?:东西|食物|好吃的)?(?:[呀啊吗呢？?！!。~～ ]*)$/.test(q)) return
      if(/(?:还)?记得.{1,40}(?:那件事|这件事|的事|吗|[?？])/.test(q)&&!/[哪什啥]|上次|之前|最近|刚才/.test(q)) return
      if(roomOnly&&!/什么|啥|哪|谁/.test(q)) return
      selected=lookup(prefs?{kinds:[/不喜欢|不吃|讨厌|忌口/.test(q)?'不喜欢':'喜欢']}:
        /带|拿|送/.test(q)?{shape:'gift'}:/一起/.test(q)?{shape:'together'}:{})
    }
    if(!selected.length) return
    const name=this.name()
    const lines=selected.map(r=>r.mine!==null?groupLine(r):r.kind==='话题'?'我们'+r.body:'你说过「'+r.body+'」')
    return (name?name+'，':'')+lines.join('。')+'。'
  }
  private browse(line:string){
    const list=/^((?:我的|查看)(?:自动记忆|共同回忆)|群聊回忆)(?:\s+(\d+))?$/.exec(line)
    const search=/^查(?:询|看|找)?(群聊)?回忆[：:\s]+(.+?)(?:\s+第(\d+)页)?$/.exec(line)
    if(!list&&!search) return '可以发「我的自动记忆」翻页，或发「查回忆 大阪」按关键词找。'
    const page=Math.max(1,Number(list?.[2]??search?.[3]??1))
    const offset=pageOffset(page)
    if(offset===undefined) return '页码太大，请换一个页码。'
    const shared=!!search?.[1]||list?.[1]==='群聊回忆'
    const link=shared&&!this.group?this.links().current():undefined
    if(shared&&!link) return this.group?'请到已关联的本人私聊查看群聊回忆。':'先在这里发「关联群身份 师傅猫」或「关联群身份 蛤蟆子」，完成群账号关联。'
    const rows=readNotes(this.db,link?{link}:this.scope,{contains:search?.[2],offset,limit:8})
    const next=search?'查'+(shared?'群聊':'')+'回忆 '+search[2]+' 第'+(page+1)+'页':list![1]+' '+(page+1)
    const more=rows.length>7?'\n下一页发「'+next+'」。':''
    const header=search?'查找回忆':shared?'群聊回忆':'自动记忆'+(this.profile()?.paused?'已暂停':'已开启')+'。'+(this.name()?'称呼为'+this.name()+'。':'')
    const summary=rows.slice(0,7).map(r=>(shared?'':'#'+r.id+' ')+new Date(r.at).toLocaleDateString('zh-CN')+' '+(shared?groupLine(r):r.body))
    if(!rows.length&&!search&&!shared&&page===1&&!this.profile()?.paused)
      return header+'还没有这页记录。平时聊到自己去过哪里、做过什么，我会挑一些记下来。'
    return header+(rows.length?'\n'+summary.join('\n')+more:search?'，没有找到匹配的记录。':'还没有这页记录。')
  }

  plan(raw:string,event:string,now:number,rule?:number):Action|undefined{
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
    if(noSave.test(line)){
      const session=this.listeningSession(now)
      if(!session?.waiting)return local('当前没有待保存的分段叙述。要关闭自动记忆，可以发「暂停自动记忆」。','manage')
      return {kind:'reported',run:()=>{
        session.temporaryOnly=true
        return '好，这次只听，不保存这段经历。'
      },valid:()=>this.listeningSession(now)===session}
    }
    const intro=introduction(line)
    if(intro) return intro.invalid?local('没有保存。请用简短的个人称呼。','manage'):
      write(()=>this.introduce(intro.name,!!intro.explicit,now),intro.explicit?'manage':'intro')
    if(line.startsWith('更正自动记忆')){
      const match=/^更正自动记忆\s*#?(\d{1,12})\s*[：:]\s*(.+)$/.exec(line)
      const body=trimReaction(match?.[2]??'')
      const confidential=!this.group&&privateSuffix.test(body)
      const detail=extract(confidential?body.replace(privateSuffix,''):body)
      if(!match||detail?.kind!=='经历')
        return local('没有改动。请写编号和一件亲身经历，例如「更正自动记忆 #3：昨天我们一起去了大阪」。','manage')
      const id=Number(match[1])
      return write(()=>{
        if(this.profile()?.paused)return '自动记忆已暂停，没有改动。'
        // Preserve the original position, privacy flag and ID. Derived indices,
        // cross-window story pointers and the note change in one transaction.
        const saved=this.db.prepare(`UPDATE friend_notes SET subject=?,body=?
          WHERE grant_id=? AND member=? AND id=? AND kind='经历'`).run(detail.subject,detail.body,...this.scope,id)
        if(!saved.changes)return '没有找到你在这个窗口的这条经历，没有改动。'
        if(confidential)this.db.prepare('INSERT OR IGNORE INTO note_privacy VALUES(?)').run(id)
        this.reindex(id,detail)
        this.db.prepare('UPDATE friends SET revision=revision+1 WHERE grant_id=? AND member=?').run(...this.scope)
        return '已更正经历 #'+id+'。原编号、记录时间和已有保密设置保留。'
      })
    }
    if(archiveCommand.test(line)) return local(this.browse(line),'manage')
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
      const id=Number(del[1]||readNotes(this.db,this.scope,{limit:1})[0]?.id||0)
      this.db.prepare('UPDATE friends SET revision=revision+1 WHERE grant_id=? AND member=?').run(...this.scope)
      return this.db.prepare('DELETE FROM friend_notes WHERE grant_id=? AND member=? AND id=?').run(...this.scope,id).changes?'已忘记这条自动记忆。':'没有找到这条自动记忆。'
    })
    const q=line.replace(/\s+/g,'').replace(/[呀吗呢啊？?！!。~～ ]+$/,'')
    if(!this.group&&/^(?:hi|hello|hey|你好|在吗|你在吗|嗨|哈喽)[呀啊！!。？?~～]*$/i.test(line)&&!this.listeningSession(now)){
      const role=this.verifiedRole()
      if(role)return local('Nie～'+role+'，我在呀！')
    }
    if(/^(?:我的记忆状态|自动记忆状态|我的记忆统计|你记了我多少件事|你记住了我多少件事|为什么没记住)$/.test(q)){
      const status=()=>{
        const rows=this.db.prepare('SELECT kind,count(*) AS n FROM friend_notes WHERE grant_id=? AND member=? GROUP BY kind').all(...this.scope)
        const count=(kind:string)=>Number(rows.find(r=>r.kind===kind)?.n??0)
        const summary='这个窗口里，你有 '+count('经历')+' 条经历、'+(count('喜欢')+count('不喜欢'))+' 条偏好和 '+count('话题')+' 个话题。'
        return summary+(this.profile()?.paused?'自动记忆已暂停。发「开启自动记忆」可恢复。':
          '自动记忆已开启。直接告诉我一件你做过的事，等我回复后发「我的自动记忆」查看。提问、计划和未接话的消息不会自动存为经历。')
      }
      return {kind:'recall',run:status}
    }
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
        if(pair&&(pair[1]==='我'||pair[2]==='我')){
          return local(this.verifiedRole()==='蛤蟆子'?
            '师傅猫是你的女朋友，也是我的好朋友。你嘛，是跟我一起长大的发小呀。':
            '蛤蟆子是你的男朋友，也是我的发小。你也是我的好朋友呀。')
        }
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
    if(!sensitive.test(q)){
      const read=()=>reflection(this.db,this.scope,this.group,this.group?undefined:this.links().current(),
        this.verifiedRole(),q,now,!!this.profile()?.paused)
      const current=read()
      if(current){
        const valid=()=>JSON.stringify(read())===JSON.stringify(current)
        return {kind:'recall',run:()=>valid()?current.answer:'可用记忆已变化，请再问一次。',valid,
          sent:()=>{
            if(current.story&&valid()){
              this.endStory()
              shown(this.db,this.scope,now,latestPointer(current.story))
            }
          }}
      }
    }
    const sharedRoom=this.group?this.scope[0]:this.links().current()?.room
    if(sharedRoom&&this.verifiedRole()&&!this.profile()?.paused&&(this.group||this.verifiedRole()!=='蛤蟆子')){
      const role=this.verifiedRole()
      const lookup=()=>recallLife(sharedScenes(this.db,sharedRoom,this.group),line,'',role)
      const hit=lookup()
      if(hit)return {...local(hit.text),valid:()=>{
        if(this.verifiedRole()!==role||this.profile()?.paused)return false
        // Re-render the whole reply, including earlier scenes that could
        // have been revoked after the final scene was selected.
        const current=lookup()
        return current?.id===hit.id&&current.text===hit.text
      }}
    }
    const memory=this.recallBook(line,now)
    if(memory)return memory
    if(asksAboutMemory(line)){
      if(this.profile()?.paused)return local('你让我暂停自动记忆了，我先不翻以前的事。')
      const role=this.verifiedRole()
      if(role)return local('记得呀，'+role+'！你想聊咱们哪次的事？')
      return local('我能记住一些聊过的事。你想问哪件呀？')
    }
    const linkedDM=!this.group&&link&&!this.profile()?.paused&&!/私聊|秘密|保密|单独|私下/.test(q)?link:undefined
    const follow=characterFollowUp(line)
    if(follow){
      const lookup=()=>{
        const thread=this.listeningSession(now)
        const turns=thread?.read(this.revision(),rule)??[]
        const part=turns.length||this.profile()?.paused?undefined:
          storyFocus(this.db,this.scope,this.group?undefined:this.links().current(),now)
        return {part,text:characterAnswer(follow,part,turns),temporary:turns.length>0}
      }
      const result=lookup()
      if(!result.text)return local('你指的是哪一次呀？告诉我一个地点或一件事，我再想想。','unresolved')
      const valid=()=>JSON.stringify(lookup())===JSON.stringify(result)
      return {kind:result.temporary?'reported':'story',run:()=>result.text!,valid,
        sent:()=>{if(result.part&&valid())shown(this.db,this.scope,now,result.part)}}
    }
    const relation=relationQuestion(q)
    if(relation&&(!relation.people.length||relation.people.some(s=>s==='我'||castNames.some(role=>role===s))||
      this.contacts().some(c=>c.member&&relation.people.some(s=>matches(c.alias,s))))){
      if(this.profile()?.paused)return local('自动记忆暂停了，我先不翻以前的事。')
      const lookup=()=>{
        const role=this.verifiedRole(),source=this.group?undefined:this.links().current()
        const result=relationReply(this.db,this.scope,source,relation,role,this.contacts())
        return {role,source,result}
      }
      const prepared=lookup(),{answer,part}=prepared.result
      const valid=()=>!this.profile()?.paused&&JSON.stringify(lookup())===JSON.stringify(prepared)
      return {kind:'recall',run:()=>answer,valid,sent:()=>{
        if(part&&valid())shown(this.db,this.scope,now,part)
        else this.endStory()
      }}
    }
    const detailRequest=eventQuestion(q)
    if(detailRequest){
      if(this.profile()?.paused&&!detailRequest.implicit)return local('自动记忆暂停了，我先不翻以前的事。')
      if(this.group)detailRequest.room=false
      const lookup=()=>this.profile()?.paused?undefined:recallEvent(this.db,this.scope,
        !this.group?this.links().current():undefined,detailRequest,now,detailRequest.trio||detailRequest.present?this.verifiedRole():undefined)
      const result=lookup()
      if(result){
        const valid=()=>{
          const current=lookup()
          return current?.answer===result.answer&&current.part?.story.id===result.part?.story.id&&
            current.part?.story.body===result.part?.story.body&&current.part?.anchor===result.part?.anchor
        }
        return {kind:result.follow?'story':'recall',run:()=>result.answer,valid,
          sent:()=>{
            if(!valid())return
            if(result.part)shown(this.db,this.scope,now,result.part)
            else this.endStory()
          }}
      }
    }
    if(bondQuestion.test(q)){
      if(this.profile()?.paused)return local('你已经暂停自动记忆，我先不翻以前的事。')
      const answer=()=>bondReply(this.db,this.scope,this.group?undefined:this.links().current(),q,this.verifiedRole())
      const text=answer()
      return {kind:'recall',run:()=>text,valid:()=>!this.profile()?.paused&&answer()===text}
    }
    if(/^(?:咱们|我们|咱俩|我们俩|我和你|你和我)(?:之间)?(?:有(?:没有|什么)默契|的默契是什么|有(?:什么|没有)小习惯|最常一起做什么|经常一起干什么|有什么共同爱好|有什么共同习惯)$/.test(q)){
      if(this.profile()?.paused) return local('你已经暂停自动记忆，我先不翻以前的事。')
      const recurring=()=>tradition(this.db,this.scope,this.group?undefined:this.links().current())
      const habit=recurring()
      if(!habit) return local('还没记下几次相似的经历，我先不乱猜咱俩的习惯。')
      const [recent,early]=habit.stories
      const lead=this.verifiedRole()==='蛤蟆子'?'老搭档，':this.verifiedRole()==='师傅猫'?'师傅猫，':''
      const answer=lead+'现在一说到'+habit.label+'，我就想到你。先是'+storyQuote(early)+'，后来'+storyQuote(recent)+'。下回还一起吗？Nie～'
      return {kind:'recall',run:()=>answer,valid:()=>{
        const again=recurring()
        return !this.profile()?.paused&&again?.stories[0].id===recent.id&&again?.stories[1].id===early.id
      }}
    }
    if(!this.profile()?.paused){
      const turn=storyTurn(this.db,this.scope,linkedDM,q,now)
      if(turn){
        const continuation=storyNext.test(q)
        return {kind:continuation?'story':'recall',run:()=>turn.answer,
          valid:()=>!this.profile()?.paused&&storyTurn(this.db,this.scope,!this.group?this.links().current():undefined,q,now)?.answer===turn.answer,
          sent:()=>{if(turn.part) shown(this.db,this.scope,now,turn.part)}}
      }
    }
    if(link&&this.group&&!this.profile()?.paused){
      const idea=suitablePreference(this.db,link,line)
      if(idea) return local(idea,'persona')
    }
    if(linkedDM&&/什么|哪|谁|啥|吗|[?？]/.test(line)&&/记得|喜欢|爱吃|上次|之前|群里|群聊|刚才|带了|送了|一起/.test(line)&&
      (/群里|群聊|群中/.test(q)||this.contacts().some(c=>q.includes(c.role)||q.toLowerCase().startsWith(c.alias.toLowerCase())))){
      const answer=this.recall(line,linkedDM)
      return answer?local(answer):local('这件事我还没记下来。','unresolved')
    }
    if(/^(?:我们|咱俩|我和你|你和我)(?:现在)?(?:有多熟|熟不熟|熟悉吗?|的?关系(?:怎么样|有什么变化|变了吗?|如何)|一起经历过什么|有哪些共同回忆|认识多久了?)$/.test(q)){
      if(this.profile()?.paused) return local('自动记忆暂停了，我先不翻过去的事。')
      const r=relationship(this.db,this.scope,linkedDM)
      const role=this.verifiedRole()
      const greet=role==='蛤蟆子'?'蛤蟆子，你是跟我一起长大的发小呀！':role==='师傅猫'?'师傅猫，你是我的好朋友呀！':''
      if(!r.count) return local(greet+'我还没有记下咱们的经历。')
      if(/一起经历过什么|有哪些共同回忆/.test(q)){
        const parts=readNotes(this.db,this.scope,{kinds:['经历'],limit:3})
        if(linkedDM) parts.push(...readNotes(this.db,{link:linkedDM,mineOnly:true},{kinds:['经历'],limit:3}))
        const recent=parts.sort(newestRelevant).slice(0,3)
        return local(greet+recent.map(p=>(p.mine===null?'你提过':'你在群里提过')+'「'+p.body+'」').join('。')+'。')
      }
      const date=new Date(r.first).toLocaleDateString('zh-CN')
      const start=greet+(r.familiar?'咱们越来越熟啦！':'')+'我从'+date+'开始记下你说的经历，一共有'+r.count+'条。'
      const {start:early,end:recent}=historyEnds(this.db,this.scope,linkedDM)
      const changes=q.includes('变化')&&early&&recent&&early.id!==recent.id&&early.body!==recent.body?
        '最早，'+storyQuote(early)+'。后来，'+storyQuote(recent)+'。':''
      return local(start+(r.frequent?'你提过好几回'+r.frequent+'。':'')+changes+'Nie～')
    }
    const role=this.verifiedRole()
    const tone=this.voice.current(this.scope,role,now)
    const choice=tone.listenUntil<=now?ownChoice(line,role,tone.turn):undefined
    const personal=choice?{text:choice,change:undefined}:personalReply(line,role,tone.turn)
    if(personal&&(personal.change||tone.listenUntil<=now)){
      let used=false
      const valid=()=>this.verifiedRole()===role
      return {kind:'persona',run:()=>{used=true;return personal.text},valid,
        sent:()=>{
          if(!used||!valid())return
          this.endStory()
          this.voice.delivered(this.scope,role,now,personal.change)
        }}
    }
    const food=duckReply(line)
    if(food) return local(food,'persona')
    // A conversational callback, never a replacement for a tool request.
    // In a group association() sees only the speaker's public episodes.
    if(tone.listenUntil<=now&&!this.profile()?.paused&&!sensitive.test(line)&&line.length<=70&&
      /^(?:哎|哎呀|唉|哈哈|突然|好|真|有点|我|咱|最近|今天|这几天|现在|又|想|好想|要不|好久|有空|好怀念|还想|看见|看到|一看到|每次|要是能)/.test(q)&&
      /想(?:和|跟|与)(?:师傅猫|蛤蟆子|鸭仔)|想吃|想喝|想去|想玩|想跑|想拍|想看|想念|馋|怀念|好久没|又想|再去|再来一次|好想|突然想起|让我想起|就想起|想再|想重温|想回|想坐|想逛|想打|想来点|想开|想尝|想做/.test(q)&&
      !/搜索|查|预订|价格|推荐|机票|航班|天气|最新|难过|生气|伤心|分手|不开心|受伤|好累|压力|委屈|生病|新闻|生成|画一|帮我|私下|秘密|保密|不要|别说|别提|不想|不喜欢|打算查|我是谁|https?:|[<>@]/.test(q)){
      const past=association(this.db,this.scope,line,linkedDM,true,now,role)
      if(past){
        const valid=()=>{
          if(this.profile()?.paused||this.verifiedRole()!==role||this.currentVoice(now)?.listen)return false
          const current=association(this.db,this.scope,line,this.group?undefined:this.links().current(),true,now,role)
          return current?.id===past.id&&current.body===past.body&&current.fromRoom===past.fromRoom
        }
        const lineOut=reminisce(past,role,tone.turn,q,followThrough(q,past.body,tone.turn))
        return {kind:'association',run:()=>lineOut,
          valid,
          sent:()=>{
            if(this.profile()?.paused||this.verifiedRole()!==role)return
            const current=visibleStory(this.db,this.scope,this.group?undefined:this.links().current(),past.id)
            if(current?.body!==past.body||current.fromRoom!==past.fromRoom)return
            this.voice.delivered(this.scope,role,now)
            rememberSuggestion(this.db,this.scope,past.id,now)
            shown(this.db,this.scope,now,latestPointer(past))
          }}
      }
    }
    if(/^(?:(?:那|你|你还|还)?记得|你记不记得|我(?:和|跟|与)(?:师傅猫|蛤蟆子)(?:第一次|以前|上次|那次|之前)|我们(?:上次|之前|一起|最早|第一次|以前|那次|那年|在)|咱(?:俩|们)(?:上次|之前|一起)|我(?:和你|跟你|第一次|最早|上次|之前|刚才|最喜欢|喜欢|偏好|不喜欢|不爱吃|爱吃|带了|拿了|送了))/.test(line)&&
      /什么|哪|谁|多少|啥|吗|[?？]/.test(line)){
      const answer=this.recall(line,linkedDM)
      if(answer) return local(answer)
      return local('这件事我还没有记下来，不敢乱猜。','unresolved')
    }
  }
}

function groupLine(row:Note){
  return '群里'+(row.mine?'你':row.role??'一位群友')+(row.kind==='话题'?row.body:'说过「'+row.body+'」')
}

function newestRelevant(a:Note,b:Note){return b.score-a.score||b.id-a.id}
