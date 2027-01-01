import { firstPerson, type Voice } from './character.ts'
import { listeningIntent, referent, type Focus } from './listening.ts'
import type { Explain } from './reply-reasons.ts'
import { elapsed } from './reply-timing.ts'
import { labelRequest } from './friend-signals.ts'
import type { LocalTurn, SocialCue } from './group-social.ts'
import { agreementReply, agreementTopic } from './group-agreements.ts'
import { commandText } from './personal.ts'
import type { Photo } from './qq-image.ts'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'

import { InvalidReply } from './ollama.ts'
import { GPTRouter, type Cloud } from './gpt-route.ts'

type Turn={question:string,reply:string}
export type ModelInput={voice?:Voice,question:string,facts:string[],friend?:string[],history?:Turn[],social?:SocialCue}
export type Model=(input:ModelInput)=>Promise<string>
export type Event=DirectEvent & {group:string,mentioned:boolean}
export type DirectEvent={bot:string,id:string,sender:string,text:string,photo?:Photo,allowListening?:boolean,claimListening?:()=>boolean}
type Options={listeningHistory?:(sender:string,person:boolean)=>{history:Turn[],verified?:string,focus?:Focus}|undefined,localContext?:(sender:string,query:string)=>{friend:string[],voice?:Voice},grantId?:number,rememberTurns?:boolean,peer?:string,path:string,role:string,bot:string,groups:string[],model:Model}
type LocalCommand=(text:string)=>string|undefined
type MediaReply=()=>Promise<'sent'|'unknown'|'ignored'|'duplicate'>
type Reply=(text:string)=>Promise<void>
const key=(...ids:string[])=>createHash('sha256').update(JSON.stringify(ids)).digest('hex')
const valid=(v:unknown)=>typeof v==='string' && v.trim().length>0 && v.length<=256

export class Core {
  private db:DatabaseSync
  private routers=new Map<string,GPTRouter>()
  private cfg:Options
  private tails=new Map<string,Promise<void>>()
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

  clearContext(sender:string,conversation:string){
    const scope=this.cfg.peer!==undefined?'c2c':'group'
    this.routers.delete(key(key('qq',scope,this.cfg.role,this.cfg.bot,conversation),sender))
    if(scope==='c2c') this.turns=[]
  }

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

  async handle(input:Event,send:Reply,cloud?:Cloud,stillAddressed?:()=>boolean,localTurn?:LocalTurn,media?:MediaReply,explain?:Explain){
    const e={...input}
    if(this.cfg.peer!==undefined) return 'ignored'
    if(![e.bot,e.group,e.sender,e.id].every(valid)||e.bot!==this.cfg.bot||
      e.sender===e.bot||(e.mentioned!==true&&stillAddressed?.()!==true)||!this.cfg.groups.includes(e.group)||
      typeof e.text!=='string') return 'ignored'
    return this.process(e,e.group,send,cloud,undefined,stillAddressed,localTurn,media,explain)
  }

  async direct(e:DirectEvent,send:Reply,cloud?:Cloud,command?:LocalCommand,media?:MediaReply){
    if(![e.bot,e.sender,e.id].every(valid)||e.sender!==this.cfg.peer||e.sender===e.bot||
      e.bot!==this.cfg.bot||typeof e.text!=='string') return 'ignored'
    return this.process({...e},e.sender,send,cloud,command,undefined,undefined,media)
  }

  private async process(e:DirectEvent,conversation:string,send:Reply,cloud?:Cloud,command?:LocalCommand,stillAddressed?:()=>boolean,localTurn?:LocalTurn,media?:MediaReply,explain?:Explain){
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
    // A replay must not append the last paragraph to a different session.
    // Capture it after the durable claim and before yielding to a model.
    if(e.claimListening&&!e.claimListening())return finish('ignored')
    if(media){
      try{return finish(await media())}catch{return finish('unknown')}
    }
    const model:Model=async input=>{
      const context=this.cfg.localContext?.(e.sender,input.question)
      const {friend,voice}=context??{}
      const answer=await this.cfg.model({...input,...(friend?.length?{friend}:{}),...(voice?{voice}:{})})
      return this.cfg.role==='yazi'?firstPerson(answer,input.question):answer
    }
    const ping=scope==='c2c'&&!e.photo&&e.text.trim()==='测试连接'
    if(localTurn){
      if(this.pending&&!localTurn.control){explain?.('busy');return finish('ignored')}
      if(scope!=='group'||!stillAddressed) return finish('ignored')
      let line:string|undefined
      try{
        if(!stillAddressed()){explain?.('expired');return finish('ignored')}
        line=await localTurn.answer(stillAddressed,model,()=>this.agreement(room,e.text))
        if(!stillAddressed()){explain?.('expired');return finish('ignored')}
        if(!line)return finish('ignored')
      }catch(e){
        explain?.(e instanceof Error&&e.message==='skip optional turn'?'busy':'local')
        return finish('ignored')
      }
      try{await send(line)}catch{return finish('unknown')}
      return finish('sent')
    }
    const rate=scope==='c2c'||cloud?.unlimited?'ok':this.limit(room,user)
    if(rate==='silent') return finish('limited')
    let answer='请求较多，请稍后再试。'
    let delivered:(()=>void)|undefined
    if(ping) answer='Nie～私聊已连接。'+(cloud?'云端已授权。':'当前使用本地模型。')
    else if(rate==='ok'&&scope==='group'&&!e.photo&&e.text==='你好鸭仔') answer='Nie～我在呀！'
    else if(rate==='ok'&&this.pending<10){
      this.pending++
      // Reply on queue expiry even while an earlier inference is still running.
      // The expired turn must never reach a model or mutate chat memory later.
      const queued=performance.now()
      const waiting=Promise.withResolvers<string>()
      let expired=false
      const timer=setTimeout(()=>{
        elapsed('queue',queued)
        expired=true
        waiting.resolve('前一条还在处理，这条排队超时了，请稍后重发。')
      },25000)
      // Preserve follow-up order without putting unrelated GPT users in one queue.
      const lane=cloud?user:'local'
      const job=(this.tails.get(lane)??Promise.resolve()).then(()=>{
        clearTimeout(timer)
        if(expired) return waiting.promise
        elapsed('queue',queued)
        if(stillAddressed&&!stillAddressed()) return '群聊接话设置已变更。'
        return this.answer(e,room,user,now,model,cloud,command)
      })
      // A following DM can depend on state committed by the send receipt.
      // Keep the queue ordered through delivery, even if a model is instant.
      const receipt=scope==='c2c'?Promise.withResolvers<void>():undefined
      delivered=receipt?.resolve
      const done=job.then(()=>receipt?.promise,()=>receipt?.promise)
      this.tails.set(lane,done)
      void done.then(()=>{if(this.tails.get(lane)===done) this.tails.delete(lane)})
      try{answer=await Promise.race([job,waiting.promise])}catch(error){
        answer=error instanceof InvalidReply?'这次没能生成完整答复，请再试一次。':'本地服务暂时不可用，请稍后再试。'
      }
      finally{this.pending--}
    }
    try{await send(answer)}catch{return finish('unknown')}
    finally{delivered?.()}
    return finish('sent')
  }

  private agreement(room:string,text:string){
    const topic=agreementTopic(text)
    if(!topic) return
    return agreementReply(topic,this.db.prepare('SELECT id,body FROM facts WHERE room=? ORDER BY id DESC LIMIT 10').all(room))
  }

  private async answer(event:DirectEvent,room:string,user:string,now:number,model:Model,cloud?:Cloud,command?:LocalCommand){
    const {sender,photo}=event
    let text=event.text.trim()
    if(Date.now()-now>25000) return '请求已超时，请重试。'
    if(photo&&'error' in photo) return photo.error
    if(!text&&!photo) return '我没有收到文字或可识别的图片，请重新发送。'
    if(text.length>2000) return '请将问题缩短到 2000 字以内。'
    const dm=this.cfg.peer!==undefined
    if(!dm&&labelRequest(text)) return '更改群称呼需要先开启群成员模式，再直接喊我或 @ 我。'
    // A member's private chat and their mentions in a group have distinct keys.
    const router=this.routers.get(user)??new GPTRouter()
    this.routers.delete(user)
    if(commandText(text)&&(!command||photo)) return '请在已配对的常驻私聊中，用单独一条文字消息操作记忆或订阅。'
    if(command&&!photo){
      const local=command(text)
      if(local!==undefined) return local
    }
    // The listener never imports earlier DM history, saved facts or a
    // different GPT thread. Its short turns go only to the on-device model.
    const intent=event.allowListening&&!photo&&listeningIntent(text)
    const listening=intent&&this.cfg.listeningHistory?.(sender,intent==='person')
    if(event.claimListening&&!listening)return '这次倾听已结束。'
    if(listening){
      const {history,verified}=listening
      if(intent==='reset')return '好，从这里重新听。'
      if(intent==='person')return referent(text,history,verified,listening.focus)
      if(intent==='advice'&&!history.length)return '你想听我对哪件事的看法？给我一点线索就好。'
      if(intent==='finish'&&!history.length)return '我没接到前面的细节，能再说一句最想让我听到的吗？'
      const out=await model({question:text,history,facts:[]})
      if(!out?.trim())throw new InvalidReply()
      return out.trim().slice(0,1800)
    }
    if(cloud){
      if(this.routers.size>=100) this.routers.delete(this.routers.keys().next().value!)
      this.routers.set(user,router)
    }
    if(!dm&&!photo&&cloud?.mode==='auto'&&agreementTopic(text)){
      const found=this.agreement(room,text)
      if(found||/我们|咱们|这周|群里|约好|下次|群约定/.test(text)){
        this.routers.delete(user)
        return found??'本群还没有相关约定。'
      }
    }
    const reply=await router.respond(text,cloud,now,photo?.url)
    if(reply!==undefined) return reply
    if(/^本地[：:]/.test(text)){
      text=text.slice(3).trim()
      if(!text) return '请在「本地：」后面写上你的问题。'
    }
    if(dm && text==='我的授权编号'&&this.cfg.grantId) return '当前私聊授权编号 #'+this.cfg.grantId+'。'
    if(!dm&&text==='清空上下文') return '已清空你在本群的近期问答。'
    if(dm && text==='清空上下文'){
      this.turns=[]
      return '已清空近期对话。主动保存的临时记录仍可通过「我的记录」查看。'
    }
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
    const out=await model(input)
    if(typeof out!=='string'||!out.trim()) throw Error('empty model response')
    if(dm && this.cfg.rememberTurns){
      this.turns.push({at:now,question:text.slice(0,240),reply:out.trim().slice(0,240)})
      this.turns=this.turns.slice(-3)
    }
    return out.trim().slice(0,1800)
  }
}
