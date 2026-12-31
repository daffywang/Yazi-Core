import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'

import { InvalidReply } from './ollama.ts'
import type { AskGPT } from './openclaw-gpt.ts'

type Turn={question:string,reply:string}
export type ModelInput={question:string,facts:string[],history?:Turn[]}
export type Model=(input:ModelInput)=>Promise<string>
export type Event={bot:string,id:string,group:string,sender:string,text:string,mentioned:boolean}
export type DirectEvent={bot:string,id:string,sender:string,text:string}
type Options={grantId?:number,rememberTurns?:boolean,peer?:string,path:string,role:string,bot:string,groups:string[],model:Model}
type Reply=(text:string)=>Promise<void>
const key=(...ids:string[])=>createHash('sha256').update(JSON.stringify(ids)).digest('hex')
const valid=(v:unknown)=>typeof v==='string' && v.trim().length>0 && v.length<=256

export class Core {
  private db:DatabaseSync
  private cfg:Options
  private tail=Promise.resolve()
  private pending=0
  private limits=new Map<string,number>()
  private minute=-1
  private turns: Array<Turn & {at:number}> = []

  constructor(cfg:Options){
    this.cfg=cfg
    this.db=new DatabaseSync(cfg.peer!==undefined?':memory:':cfg.path)
    this.db.exec(`
      PRAGMA busy_timeout=2000;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS events(
        id TEXT PRIMARY KEY, state TEXT NOT NULL, created INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS facts(
        id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL,
        author TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS by_room ON facts(room,id);
    `)
  }
  close(){this.db.close()}

  private limit(room:string,user:string){
    const minute=Math.floor(Date.now()/60000)
    if(this.minute!==minute){this.limits.clear();this.minute=minute}
    for(const [id,max] of [[room,20],[user,5]] as const){
      const n=(this.limits.get(id)??0)+1
      this.limits.set(id,n)
      if(n>max) return n===max+1?'warn':'silent'
    }
    return 'ok'
  }

  async handle(input:Event,send:Reply){
    const e={...input}
    if(this.cfg.peer!==undefined) return 'ignored'
    if(![e.bot,e.group,e.sender,e.id].every(valid)||e.bot!==this.cfg.bot||
      e.sender===e.bot||e.mentioned!==true||!this.cfg.groups.includes(e.group)||
      typeof e.text!=='string') return 'ignored'
    return this.process(e,e.group,send)
  }

  async direct(e:DirectEvent,send:Reply,cloud?:AskGPT){
    if(![e.bot,e.sender,e.id].every(valid)||e.sender!==this.cfg.peer||e.sender===e.bot||
      e.bot!==this.cfg.bot||typeof e.text!=='string') return 'ignored'
    return this.process({...e},e.sender,send,cloud)
  }

  private async process(e:DirectEvent,conversation:string,send:Reply,cloud?:AskGPT){
    const scope=this.cfg.peer!==undefined?'c2c':'group'
    const room=key('qq',scope,this.cfg.role,e.bot,conversation)
    const user=key(room,e.sender)
    const id=key('qq',e.bot,conversation,e.id)
    const now=Date.now()
    this.db.prepare('DELETE FROM events WHERE created<?').run(now-7*86400000)
    if(!this.db.prepare("INSERT OR IGNORE INTO events VALUES(?,'claimed',?)").run(id,now).changes)
      return 'duplicate'
    const finish=(state:string)=>{
      this.db.prepare('UPDATE events SET state=? WHERE id=?').run(state,id)
      return state
    }
    const rate=this.limit(room,user)
    if(rate==='silent') return finish('limited')
    let answer='请求较多，请稍后再试。'
    if(rate==='ok'&&this.pending<10){
      this.pending++
      const job=this.tail.then(()=>this.answer(e.text.trim(),room,user,now,cloud))
      this.tail=job.then(()=>{},()=>{})
      try{answer=await job}catch(error){
        answer=error instanceof InvalidReply?'这次没能生成完整答复，请再试一次。':'本地服务暂时不可用，请稍后再试。'
      }
      finally{this.pending--}
    }
    try{await send(answer)}catch{return finish('unknown')}
    return finish('sent')
  }

  private async answer(text:string,room:string,user:string,now:number,cloud?:AskGPT){
    if(Date.now()-now>25000) return '请求已超时，请重试。'
    if(!text) return '目前只支持文字。'
    if(text.length>2000) return '请将问题缩短到 2000 字以内。'
    const dm=this.cfg.peer!==undefined
    if(dm && text==='我的授权编号'&&this.cfg.grantId) return '当前私聊授权编号 #'+this.cfg.grantId+'。'
    const command=/^(?:(?:问\s*gpt|\/gpt)(?=\s|[：:]|$)|gpt(?=[：:]))[：:\s]*/i.exec(text)
    if(command){
      if(!dm||!cloud) return '这个会话未开启 GPT，普通聊天仍可用。'
      const question=text.slice(command[0].length).trim()
      if(!question) return '请发「问GPT 你的问题」。只会发送本次问题给云端。'
      if(/密码|密钥|验证码|身份证|手机号|私聊|私人|令牌|api[ _-]?key|bearer\s|sk-|token|secret|\/auth\/callback|\d{8}|\S+@\S+|-----BEGIN|[\u0000-\u0008\u000e-\u001f]/i.test(question))
        return '这条消息可能含敏感信息，未发往云端。请去掉相关内容后重试。'
      if(/实时|最新|天气|联网|查一下|查.{0,10}(票价|机票|航班)|搜索|今日.{0,6}价格/.test(question))
        return '目前没有实时搜索，无法核实最新信息。可以问我如何查询。'
      try{return await cloud(question)}catch{return 'GPT 暂时不可用，未重试。普通聊天仍可使用本地模型。'}
    }
    if(dm && text==='清空上下文'){
      this.turns=[]
      return '已清空近期对话。主动保存的临时记录仍可通过「我的记录」查看。'
    }
    if(dm && text==='测试连接') return '私聊已连接。发一句「你好」试试本地模型吧。'
    if(dm && /^(记住群约定|群约定|忘记群约定)/.test(text)) return '私聊测试不能访问群约定。用「记住：内容」和「我的记录」测试临时记忆。'
    const save=(dm?/^记住[：:]([\s\S]*)$/:/^记住群约定[：:]([\s\S]*)$/).exec(text)
    if(save){
      const body=save[1].trim()
      if(!body||body.length>240||/密码|私人|身份证|密钥|手机号|token|secret|api.?key|\d{8}|@|[\r\n]/i.test(body))
        return dm?'拒绝保存，请使用简短的虚构测试资料。':'拒绝保存，请只提供简短、可公开的群事项。'
      const row=this.db.prepare('INSERT INTO facts(room,author,body,created) VALUES(?,?,?,?)').run(room,user,body,now)
      if(dm) return '已临时记住 #'+row.lastInsertRowid+'，停止本次运行后清除。'
      return '已保存群约定 #'+row.lastInsertRowid+'，本群成员均可查看。'
    }
    const del=(dm?/^忘记\s+#?(\d+)$/:/^忘记群约定\s+#?(\d+)$/).exec(text)
    if(del){
      const deleted=this.db.prepare('DELETE FROM facts WHERE room=? AND author=? AND id=?').run(room,user,del[1]).changes
      if(deleted) this.turns=[]
      return deleted?'已删除。':'记录不存在或无权删除。'
    }
    if(/私人|私聊|执行命令|读[取]?文件|转发到|shell|终端/.test(text)) return '我没有权限访问私人信息或操作设备。'
    if(/实时|最新|天气|联网|查一下|搜索/.test(text)) return '当前未联网搜索，无法核实实时信息。'
    const rows=this.db.prepare('SELECT id,body FROM facts WHERE room=? ORDER BY id DESC LIMIT 10').all(room)
    if(text===(dm?'我的记录':'群约定')) return rows.map(r=>'#'+r.id+' '+r.body).join('\n')||(dm?'还没有临时记录。':'还没有群约定。')
    const input:ModelInput={question:text,facts:rows.map(r=>String(r.body))}
    if(dm && this.cfg.rememberTurns){
      this.turns=this.turns.filter(turn=>now-turn.at<30*60_000)
      if(this.turns.length) input.history=this.turns.map(({question,reply})=>({question,reply}))
    }
    const out=await this.cfg.model(input)
    if(typeof out!=='string'||!out.trim()) throw Error('empty model response')
    if(dm && this.cfg.rememberTurns){
      this.turns.push({at:now,question:text.slice(0,240),reply:out.trim().slice(0,240)})
      this.turns=this.turns.slice(-3)
    }
    return out.trim().slice(0,1800)
  }
}
