import { managed,resolved,forgetPair } from './mac-pair.mjs'
import { createHash } from 'node:crypto'
import { StandbyMemory } from './continuity.mjs'
import { DurableObject } from 'cloudflare:workers'
import { configuration,deliver,BotToken } from './standby.mjs'
import { Dispatch } from './dispatch.mjs'
import { Conversation } from './conversation.mjs'
export {default} from './standby.mjs'

// One coordinator per exported bot policy. Only the authenticated Worker can
// reach this object. Hibernation preserves the socket, not raw QQ payloads.
export class QQCoordinator extends DurableObject {
  dispatches=new Dispatch()
  #tokens=new BotToken()
  revoked=false
  constructor(ctx,env){
    super(ctx,env)
    if(managed(env)){
      ctx.blockConcurrencyWhile(async()=>{
        const active=await resolved(env)
        const p=configuration(active)
        if(!p)return
        const name=createHash('sha256').update(JSON.stringify(['router',p.appId,p.route])).digest('hex')
        if(!ctx.id.equals(env.HUB.idFromName(name)))return
        this.#setup(active)
      })
    }else this.#setup(env)
  }
  #setup(env){
    const ctx=this.ctx
    this.active=env
    const p=configuration(env)
    this.policy=p
    if(p?.memory)this.memory=new StandbyMemory(ctx.storage,env.QQ_APP_SECRET,p)
    if(p) this.sessions=new Conversation(ctx.storage,env.QQ_APP_SECRET,p.route)
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping','pong'))
  }
  async validated(){
    await this.ctx.storage.put('callback',true)
  }
  async exchange(input){
    if(!this.memory||await this.ctx.storage.get('revoked')||this.revoked)return
    return this.memory.exchange(input)
  }
  async health(){
    const flags=await this.ctx.storage.get(['callback','revoked'])
    return {...(this.memory?{memory:this.memory.stats()}:{}),callback:!!flags.get('callback'),revoked:!!flags.get('revoked'),
      connected:this.ctx.getWebSockets('mac').some(ws=>ws.readyState===1)}
  }
  async fetch(req){
    if(!this.policy||req.headers.get('Upgrade')?.toLowerCase()!=='websocket'||!await this.ctx.storage.get('callback'))
      return new Response('callback required',{status:409})
    if(await this.ctx.storage.get('revoked'))return new Response('export required',{status:403})
    const [client,mac]=Object.values(new WebSocketPair())
    const probe=new URL(req.url).pathname==='/probe'
    if(!probe)for(const old of this.ctx.getWebSockets('mac'))old.close(1000,'new connection')
    this.ctx.acceptWebSocket(mac,[probe?'probe':'mac'])
    mac.send('connected')
    return new Response(null,{status:101,webSocket:client,headers:{'Sec-WebSocket-Protocol':'yazi22'}})
  }
  async revoke(){
    this.revoked=true
    this.#tokens.clear()
    await this.ctx.storage.put('revoked',true)
    for(const mac of this.ctx.getWebSockets('mac'))mac.close(1008,'policy changed')
    this.memory?.clear()
    this.ctx.storage.sql.exec('DELETE FROM turns')
    if(this.active)await forgetPair(this.active)
  }
  async webSocketMessage(ws,data){
    if(this.revoked||!this.ctx.getTags(ws).includes('mac'))return
    if(data==='revoke')return this.revoke()
    this.dispatches.message(ws,data)
  }
  webSocketClose(ws){this.dispatches.closed(ws)}
  webSocketError(ws){this.dispatches.closed(ws)}
  async eligible(group,peer,hello){
    return !!this.memory?.route(group,peer,hello)
  }
  async dispatch(msg,packet){
    if(!this.policy||!this.sessions)return 'denied'
    return this.dispatches.serial(msg.bucket,async()=>{
      if(await this.ctx.storage.get('revoked'))return 'denied'
      if(msg.extra){
        const target=this.memory?.route(msg.group,msg.extra,msg.hello)
        if(!target)return 'denied'
        if(target==='cat'){
          msg.slot='dm:'+msg.extra
          msg.role='师傅猫'
        }
      }
      const mac=this.ctx.getWebSockets('mac').find(ws=>ws.readyState===1)
      const result=await this.dispatches.offer(mac,packet)
      if(result==='denied'){await this.revoke();return 'denied'}
      if(result==='mac')this.sessions.clear(msg.bucket)
      if(result!=='offline')return result
      if(await this.ctx.storage.get('revoked'))return 'denied'
      return deliver(this.active,this.policy,msg,fetch,this.sessions,()=>this.revoked,this.memory,this.#tokens)
    })
  }
  async alarm(){
    if(this.sessions)await this.sessions.schedule()
    else if(this.ctx.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name='turns'").toArray().length)
      this.ctx.storage.sql.exec('DELETE FROM turns')
  }
}
