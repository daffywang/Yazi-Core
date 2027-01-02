import {summaryText,wantsLinks} from './search-reply.ts'
import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { sensitive } from './gpt-route.ts'
import { examples, parseWatch, today, type Watch, type Progress } from './watch.ts'

type Decision={answer:string,ack?:number}
type Note={id:number,body:string}
type Row={id:number,task:string,progress:string,due:number,status:string,revision:number}
const time=(n:number)=>new Date(n).toLocaleString('zh-CN',{hour12:false})
const subscriptions=/^(?:订阅|追踪|监控|取消订阅|停止追踪|检查订阅|我的订阅|我的提醒|查看提醒|订阅结果|查看订阅结果|我的追踪)/
const longTerm=/^(?:(?:请|帮我|请帮我)?(?:长期|永久)记住|我的长期记忆|查看长期记忆|查询?记忆|忘记长期记忆|删除长期记忆|清空长期记忆|确认清空长期记忆)/
export const commandText=(text:string)=>longTerm.test(text)||subscriptions.test(text)

// Only explicit records survive a restart. Foreign keys bind everything to a
// single DM grant. No reversibly stored QQ identity or conversation transcript.
export class Personal {
  private db:DatabaseSync
  private app:string
  constructor(db:DatabaseSync,app:string){
    this.db=db
    this.app=app
    db.exec(`
      CREATE TABLE IF NOT EXISTS personal_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
        body TEXT NOT NULL, UNIQUE(owner,body));
      CREATE TABLE IF NOT EXISTS personal_actions (
        digest TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS watches (
        id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
        task TEXT NOT NULL, due INTEGER NOT NULL, progress TEXT NOT NULL DEFAULT '{}',
        revision INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '待检查', UNIQUE(owner,task));
      CREATE TABLE IF NOT EXISTS alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, watch INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
        at INTEGER NOT NULL, body TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 1);
    `)
  }
  private valid(owner:number){
    return !!this.db.prepare("SELECT id FROM grants WHERE app=? AND kind='dm' AND id=?").get(this.app,owner)
  }
  private list(owner:number){
    return this.db.prepare('SELECT * FROM watches WHERE owner=? ORDER BY id').all(owner) as Row[]
  }
  stats(owner:number){
    if(!this.valid(owner)) return {count:0,unread:0}
    const unread=this.db.prepare('SELECT count(*) AS n FROM alerts a JOIN watches w ON w.id=a.watch WHERE owner=? AND unread=1').get(owner)
    return {count:this.list(owner).length,unread:Number(unread?.n)}
  }
  markRead(owner:number,id:number){
    if(this.valid(owner)) this.db.prepare(`UPDATE alerts SET unread=0 WHERE id<=?
      AND watch IN (SELECT id FROM watches WHERE owner=?)`).run(id,owner)
  }
  private memories(owner:number,text:string,explicit:boolean):Decision|undefined{
    const save=/^(?:请|帮我|请帮我)?(?:长期|永久)记住[：:\s]*([\s\S]*)$/.exec(text)
    if(save){
      const body=save[1].trim()
      if(!body||body.length>180||sensitive.test(body)||/住址|地址|电话|证件|@|https?:|[\r\n]|(?:\d[- .]?){7}|[DG]-[a-f0-9]{12}/i.test(body))
        return {answer:'请给我一条不含敏感信息的简短记录，最多 180 字。没有保存。'}
      const row=this.db.prepare('INSERT OR IGNORE INTO personal_notes(owner,body) VALUES(?,?)').run(owner,body)
      const id=this.db.prepare('SELECT id FROM personal_notes WHERE owner=? AND body=?').get(owner,body)!.id
      return {answer:(row.changes?'Nie～已在这段私聊长期记住':'这条已保存')+' #'+id+'。重启后仍在，删除请发「忘记长期记忆 #'+id+'」。'}
    }
    const remove=/^(?:忘记|删除)长期记忆\s*#?(\d+)$/.exec(text)
    if(remove){
      const changed=this.db.prepare('DELETE FROM personal_notes WHERE owner=? AND id=?').run(owner,remove[1])
      return {answer:changed.changes?'已删除这条长期记忆。':'没有找到这条长期记忆。'}
    }
    if(text==='清空长期记忆') return {answer:'这会删除本私聊所有长期记忆。确定请发「确认清空长期记忆」。'}
    if(text==='确认清空长期记忆'){
      this.db.prepare('DELETE FROM personal_notes WHERE owner=?').run(owner)
      return {answer:'已清空本私聊的长期记忆。'}
    }
    const browse=/^(?:我的|查看)长期记忆(?:\s+(\d{1,5}))?$/.exec(text)
    const find=/^查询?记忆[：:\s]+(.+)$/.exec(text)
    if(browse||find){
      const page=Math.max(1,Number(browse?.[1]??1))
      const rows=this.db.prepare('SELECT id,body FROM personal_notes WHERE owner=? AND instr(lower(body),lower(?))>0 ORDER BY id DESC LIMIT 8 OFFSET ?')
        .all(owner,find?.[1]??'',(page-1)*7) as Note[]
      const more=rows.length>7?(browse?'\n下一页发「我的长期记忆 '+(page+1)+'」。':'\n仅显示最近 7 条，可缩小关键词范围。'):''
      return {answer:rows.length?rows.slice(0,7).map(r=>'#'+r.id+' '+r.body).join('\n')+more:'没有找到对应的长期记忆。'}
    }
    if(explicit) return {answer:'可发「长期记住：内容」「我的长期记忆」「查记忆：关键词」「忘记长期记忆 #1」。'}
    // A personal question is answered from local text only. Stored text never
    // becomes a model prompt, search query, action, or another user's evidence.
    const terms=text.match(/[\p{L}\d]+/gu)??[]
    const tokens=new Set(terms.flatMap(word=>Array.from({length:Math.max(0,word.length-1)},(_,i)=>word.slice(i,i+2))))
    for(const stop of ['鸭仔','记得','你还','得我','什么','么吗','我的','我是','之前','我曾','上次','哪里','一下']) tokens.delete(stop)
    const notes=this.db.prepare('SELECT id,body FROM personal_notes WHERE owner=? ORDER BY id DESC').all(owner) as Note[]
    const ranked=notes.map(n=>({...n,score:[...tokens].filter(k=>n.body.includes(k)).length})).filter(r=>r.score>0)
      .sort((a,b)=>b.score-a.score).slice(0,3)
    if(ranked.length) return {answer:'Nie～你之前让我记住了这些\n'+ranked.map(n=>'#'+n.id+' '+n.body).join('\n')}
    if(/我(?:喜欢|偏好|最喜欢|习惯).*(?:什么|哪)/.test(text)) return {answer:'我的长期记忆里还没有相关记录。可以发「长期记住：内容」。'}
  }
  command(owner:number,text:string,eventId:string,now:number,canStart:boolean):Decision|undefined{
    const explicit=commandText(text)
    if(!explicit&&!/^(?:鸭仔[，, ]*)?(?:你还记得|你记得|还记得|我(?:叫|喜欢|偏好|最喜欢|上次|之前|通常|的|习惯)).{0,65}(?:什么|哪|多少|谁|吗|[?？])/.test(text)) return
    this.db.exec('BEGIN IMMEDIATE')
    try{
      if(!this.valid(owner)) throw Error('revoked')
      if(explicit){
        this.db.prepare('DELETE FROM personal_actions WHERE at<?').run(now-7*86400000)
        const digest=createHash('sha256').update(JSON.stringify([this.app,owner,eventId])).digest('hex')
        if(!this.db.prepare('INSERT OR IGNORE INTO personal_actions VALUES(?,?,?)').run(digest,owner,now).changes)
          return {answer:'这条指令已处理，没有重复执行。'}
      }
      const decision=subscriptions.test(text)?this.subscription(owner,text,now,canStart):this.memories(owner,text,explicit)
      this.db.exec('COMMIT')
      return decision
    }finally{
      if(this.db.isTransaction) this.db.exec('ROLLBACK')
    }
  }
  private subscription(owner:number,text:string,now:number,canStart:boolean):Decision{
    const ownerPolicy=this.db.prepare('SELECT grant_id FROM gpt_policy WHERE app=?').get(this.app)
    if(ownerPolicy?.grant_id!==owner&&!this.list(owner).length)
      return {answer:'订阅和结果仅供已开启搜索的本人私聊使用。'}
    if(/^(?:(?:我的|查看)提醒|(?:查看)?订阅结果)(?:[，, ]*(?:请)?(?:附上?|带上?|给我|提供)(?:网页)?链接)?$/.test(text)){
      const rows=this.db.prepare(`SELECT a.id,a.at,a.body,a.watch FROM alerts a JOIN watches w ON a.watch=w.id
        WHERE w.owner=? ORDER BY unread DESC, CASE WHEN unread THEN a.id ELSE -a.id END LIMIT 3`).all(owner) as
        {id:number,at:number,body:string,watch:number}[]
      if(!rows.length) return {answer:'暂时没有符合条件的结果。发「我的订阅」查看进度。'}
      const include=wantsLinks(text)
      return {answer:rows.map(r=>'#'+r.watch+' · '+time(r.at)+'\n'+(include?r.body:summaryText(r.body.replaceAll('Kiwi.com','Kiwi')))).join('\n\n'),ack:Math.max(...rows.map(r=>r.id))}
    }
    const rows=this.list(owner)
    if(/^(?:我的订阅|我的追踪)$/.test(text))
      return {answer:rows.length?rows.map(row=>{
        const w:Watch=JSON.parse(row.task)
        return '#'+row.id+' '+w.label+' · 每'+w.hours+'小时\n'+row.status+' · '+(row.due<0?'已结束':!canStart?'已暂停':'下次 '+time(row.due))
      }).join('\n'):examples}
    const action=/^(取消订阅|停止追踪|检查订阅)\s*#?(\d+)$/.exec(text)
    if(action){
      const row=rows.find(r=>r.id===Number(action[2]))
      if(!row) return {answer:'没有找到这个订阅。'}
      if(action[1]!=='检查订阅'){
        this.db.prepare('DELETE FROM watches WHERE owner=? AND id=?').run(owner,row.id)
        return {answer:'已取消订阅 #'+row.id+'，并删除相关结果。'}
      }
      if(!canStart) return {answer:'当前私聊的搜索授权未开启，无法检查。'}
      this.db.prepare("UPDATE watches SET due=?,revision=revision+1,status='待检查' WHERE id=?").run(now,row.id)
      return {answer:'已安排检查 #'+row.id+'。发「我的订阅」看进度，发「订阅结果」看符合条件的记录。'}
    }
    if(text==='订阅帮助') return {answer:examples}
    if(!canStart) return {answer:'只有已开启搜索的本人私聊可创建订阅。'}
    const w=parseWatch(text,now)
    if(typeof w==='string') return {answer:w}
    const duplicate=rows.find(r=>r.task===JSON.stringify(w))
    if(duplicate) return {answer:'该订阅已存在 #'+duplicate.id+'。'}
    if(rows.length>=10) return {answer:'已有 10 个订阅，请先取消不用的订阅。'}
    const id=Number(this.db.prepare('INSERT INTO watches(owner,task,due) VALUES(?,?,?)').run(owner,JSON.stringify(w),now).lastInsertRowid)
    return {answer:'已订阅 #'+id+' '+w.label+'。首次马上检查，以后每'+w.hours+'小时查一次。\n'+
      '只在本机记录，不推送。发「订阅结果」查看，取消请发「取消订阅 #'+id+'」。'}
  }

  due(owner:number,now:number){
    if(!this.valid(owner)) return []
    return this.list(owner).filter(r=>r.due>=0&&r.due<=now)
  }
  interrupt(owner:number,id:number,revision:number,now:number){
    if(this.valid(owner)) this.db.prepare(`UPDATE watches SET status='授权变更，等待重新检查',due=?
      WHERE id=? AND owner=? AND revision=?`).run(now,id,owner,revision)
  }
  claim(owner:number,row:Row,now:number){
    if(!this.valid(owner)) return
    const watch:Watch=JSON.parse(row.task)
    const expired=watch.spec.kind==='fare'&&watch.spec.trip.depart<today(now)
    const change=this.db.prepare(`UPDATE watches SET revision=revision+1,due=?,status=?
      WHERE id=? AND owner=? AND revision=? AND due=?`).run(expired?-1:now+watch.hours*3600000,
        expired?'已过出发日期':'检查中',row.id,owner,row.revision,row.due)
    if(!change.changes||expired) return
    return {watch,progress:JSON.parse(row.progress) as Progress,revision:row.revision+1}
  }
  current(owner:number,id:number,revision:number){
    return this.valid(owner)&&!!this.db.prepare('SELECT id FROM watches WHERE id=? AND owner=? AND revision=?').get(id,owner,revision)
  }
  finish(owner:number,id:number,revision:number,now:number,result:{status:string,progress:Progress,notice?:string}){
    this.db.exec('BEGIN IMMEDIATE')
    try{
      if(!this.current(owner,id,revision)) return
      this.db.prepare('UPDATE watches SET progress=?,status=? WHERE id=?').run(JSON.stringify(result.progress),time(now)+' '+result.status,id)
      if(result.notice){
        this.db.prepare('INSERT INTO alerts(watch,at,body) VALUES(?,?,?)').run(id,now,result.notice.slice(0,520))
        this.db.prepare('DELETE FROM alerts WHERE watch=? AND id NOT IN (SELECT id FROM alerts WHERE watch=? ORDER BY id DESC LIMIT 20)').run(id,id)
      }
      this.db.exec('COMMIT')
    }finally{if(this.db.isTransaction) this.db.exec('ROLLBACK')}
  }
}
