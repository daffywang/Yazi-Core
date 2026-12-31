import { Core, type Model } from './core.ts'
import { qqEvent, directEvent, dispatch } from './qq.ts'

type Transport = (target:{scope:'group'|'c2c',targetId:string,msgId:string},text:string)=>Promise<unknown>
export type Session = {rememberTurns?:boolean,mode?:'dm'|'group',app:string,path:string,code:string,model:Model,send:Transport,clock?:()=>number}

export function session({rememberTurns=false,mode='group',app,path,code,model,send,clock=Date.now}:Session){
  const until=clock()+10*60_000
  let core:Core|undefined
  let bound=''
  let boundAt=0
  return {
    close(){core?.close()},
    async receive(eventType:string,data:any){
      const frame={t:eventType,d:data}
      const direct=mode==='dm'?directEvent(app,eventType,data):null
      const group=mode==='group'?qqEvent(app,frame):null
      const e=direct??group
      const target=direct?.sender??group?.group
      if(!e||!target||e.sender===app) return 'ignored'
      const now=clock()
      const ts=Date.parse(data.timestamp)
      if(!Number.isFinite(ts)||ts>now+30_000||now-ts>90_000) return 'ignored'
      const content=e.text.trim()
      if(!core){
        if(now>=until||content!=='绑定 '+code) return 'ignored'
        core=new Core({rememberTurns,bot:app,role:'yazi',model,path,peer:direct?.sender,groups:group?[target]:[]})
        bound=target
        boundAt=Math.floor(now/1000)*1000
        return 'paired'
      }
      if(bound!==target||ts<boundAt||/^绑定(?:\s|$)/.test(content)||content.includes(code)) return 'ignored'
      if(direct) return core.direct(direct,async text=>{
        if(clock()-ts>150_000) throw Error('expired reply')
        await send({scope:'c2c',targetId:target,msgId:direct.id},text)
      })
      return dispatch(core,app,frame,async (to,text)=>{
        if(clock()-ts>150_000) throw Error('expired reply')
        await send({scope:'group',targetId:to.group,msgId:to.message},text)
      })
    }
  }
}
