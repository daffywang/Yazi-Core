import {randomUUID} from 'node:crypto'

// Offers contain only a nonce. The Mac cannot act until it receives the
// signed platform event. Never retry a committed event through another path.
export class Dispatch {
  pending=new Map()
  queues=new Map()
  constructor(wait=1800){this.wait=wait}
  serial(key,fn){
    const job=(this.queues.get(key)??Promise.resolve()).catch(()=>{}).then(fn)
    this.queues.set(key,job)
    return job.finally(()=>{if(this.queues.get(key)===job)this.queues.delete(key)})
  }
  offer(ws,packet){
    if(!ws||ws.readyState!==1) return Promise.resolve('offline')
    const id=randomUUID()
    return new Promise(resolve=>{
      const finish=state=>{
        if(!this.pending.delete(id))return
        clearTimeout(timer)
        resolve(state)
      }
      const timer=setTimeout(()=>finish('offline'),this.wait)
      this.pending.set(id,{ws,packet,finish})
      try{ws.send(JSON.stringify({type:'offer',id}))}catch{finish('offline')}
    })
  }
  message(ws,wire){
    if(typeof wire!=='string'||wire.length>256)return
    let reply
    try{reply=JSON.parse(wire)}catch{return}
    const job=this.pending.get(reply?.id)
    if(!job||job.ws!==ws)return
    if(reply.type==='skip'){job.finish('offline');return}
    if(reply.type==='deny'){job.finish('denied');return}
    if(reply.type!=='ready')return
    job.finish('mac')
    try{ws.send(JSON.stringify({type:'event',id:reply.id,...job.packet}))}catch{
      // Transmission may be ambiguous. Suppress a second reply.
    }
  }
  closed(ws){
    for(const job of this.pending.values())if(job.ws===ws) job.finish('offline')
  }
}
