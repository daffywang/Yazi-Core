import { Core, type Model } from './core.ts'
import { qqEvent, dispatch } from './qq.ts'

type Transport = (target:{scope:'group',targetId:string,msgId:string},text:string)=>Promise<unknown>
type Session = {app:string,path:string,code:string,model:Model,send:Transport,clock?:()=>number}

export function session({app,path,code,model,send,clock=Date.now}:Session){
  const until=clock()+10*60_000
  let core:Core|undefined
  let group=''
  let boundAt=0
  return {
    close(){core?.close()},
    async receive(eventType:string,data:any){
      const frame={t:eventType,d:data}
      const e=qqEvent(app,frame)
      if(!e||e.sender===app) return 'ignored'
      const now=clock()
      const ts=Date.parse(data.timestamp)
      if(!Number.isFinite(ts)||ts>now+30_000||now-ts>90_000) return 'ignored'
      const content=e.text.trim()
      if(!core){
        if(now>until||content!=='绑定 '+code) return 'ignored'
        core=new Core({bot:app,role:'yazi',groups:[e.group],model,path})
        group=e.group
        boundAt=Math.floor(now/1000)*1000
        return 'paired'
      }
      if(group!==e.group||ts<boundAt||content.startsWith('绑定 ')) return 'ignored'
      return dispatch(core,app,frame,async (to,text)=>{
        if(clock()-ts>150_000) throw Error('expired reply')
        await send({scope:'group',targetId:to.group,msgId:to.message},text)
      })
    }
  }
}
