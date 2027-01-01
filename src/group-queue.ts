// Follow-ups share the original freshness limit for starting a model call.
// Text and credentials stay with the caller. Only the current turn and two
// waiting receipts are live, even if the conversation runs for many turns.
export const messageAgeMs=90000
export type GroupTurn={id:string,grant:number,rule:number,sender:string,at:number,stamp:number}
type Outcome='ready'|'prior'|'switched'|'waitExpired'|'burstFull'
type Waiting={turn:GroupTurn,expires:number,timer:ReturnType<typeof setTimeout>,resolve:(result:Outcome)=>void}
export type QueueStatus={rule:number,count:number,at:number,expires:number}

export class GroupQueue {
  private active?:GroupTurn
  private waiting:Waiting[]=[]
  private recent=new Set<string>()
  private report:(status?:QueueStatus)=>void
  constructor(report:(status?:QueueStatus)=>void){
    this.report=report
    this.changed() // Clear a stale indicator after an unclean shutdown.
  }

  private changed(){
    const head=this.waiting[0]
    // A diagnostic write must never block or trigger a reply.
    try{this.report(head?{rule:head.turn.rule,count:this.waiting.length,at:head.turn.at,expires:head.expires}:undefined)}catch{}
  }

  duplicate(grant:number,id:string){
    return this.active?.grant===grant&&(this.active.id===id||this.recent.has(id)||
      this.waiting.some(w=>w.turn.id===id))
  }

  private remember(id:string){
    // Bound replay history as slots rotate. Core also checks durable receipts.
    if(this.recent.size>=16)this.recent.delete(this.recent.keys().next().value!)
    this.recent.add(id)
  }

  current(turn:GroupTurn){return this.active===turn}

  continues(turn:GroupTurn){
    const last=this.waiting.at(-1)?.turn??this.active
    return last&&last.grant===turn.grant&&last.rule===turn.rule&&last.sender===turn.sender&&
      turn.at>=last.at&&turn.stamp>=last.stamp
  }

  begin(turn:GroupTurn){
    this.cancel()
    this.active=turn
  }

  wait(turn:GroupTurn):Outcome|Promise<Outcome>{
    if(!this.continues(turn))return 'switched'
    if(this.waiting.length>=2){
      this.remember(turn.id)
      return 'burstFull'
    }
    const expires=Math.min(turn.stamp,turn.at)+messageAgeMs
    if(expires<=turn.at)return 'waitExpired'
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{
        const index=this.waiting.findIndex(w=>w.turn===turn)
        if(index<0)return
        // A later question must not skip a missing answer in the chain.
        for(const w of this.waiting.splice(index)){
          clearTimeout(w.timer)
          this.remember(w.turn.id)
          w.resolve(w.turn===turn?'waitExpired':'prior')
        }
        this.changed()
      },expires-turn.at)
      this.waiting.push({turn,expires,timer,resolve})
      this.changed()
    })
  }

  cancel(reason:'switched'|'prior'='switched'){
    this.active=undefined
    this.recent.clear()
    if(!this.waiting.length)return
    for(const w of this.waiting.splice(0)){
      clearTimeout(w.timer)
      w.resolve(reason)
    }
    this.changed()
  }

  finish(turn:GroupTurn,ok:boolean){
    if(!this.current(turn))return
    if(!ok||!this.waiting.length)return this.cancel('prior')
    const next=this.waiting.shift()!
    clearTimeout(next.timer)
    this.remember(turn.id)
    this.active=next.turn
    this.changed()
    next.resolve('ready')
  }
}
