import { ListeningThread } from './listening.ts'
import type { Voice } from './character.ts'

type Scope=[number,string]
type State={turn:number,until:number,listenUntil:number,thread?:ListeningThread,role?:string}
export type ToneChange='listen'|'wait'|'normal'
const listening=600000
const rotation=86400000

// Process-local. Only the verified role and listening flag are public hints.
// The separate dialogue buffer is never returned by read().
export class VoiceTurns{
  private states=new Map<string,State>()
  close(){
    for(const state of this.states.values())state.thread?.close()
    this.states.clear()
  }
  pending([id,member]:Scope,now:number){
    return (this.states.get(id+':'+member)?.listenUntil??0)>now
  }
  current([id,member]:Scope,role:string|undefined,now:number){
    const state=this.states.get(id+':'+member)
    if(state&&state.role===role&&state.until>now&&state.until-now<=rotation)return state
    return {turn:0,until:0,listenUntil:0,role}
  }
  read(scope:Scope,verified:string|undefined,now:number):Voice|undefined{
    const listen=this.current(scope,verified,now).listenUntil>now
    if(verified||listen)return {...(verified?{verified}:{}),...(listen?{listen}:{})}
  }
  thread(scope:Scope,role:string|undefined,now:number){
    const state=this.current(scope,role,now)
    if(state.listenUntil>now)return state.thread
    state.thread?.clear()
  }
  delivered(scope:Scope,role:string|undefined,now:number,change?:ToneChange){
    const previous=this.current(scope,role,now)
    const key=scope.join(':')
    this.states.delete(key)
    if(this.states.size>=256){
      const oldest=this.states.keys().next().value!
      this.states.get(oldest)?.thread?.close()
      this.states.delete(oldest)
    }
    const start=change==='listen'||change==='wait'
    const keep=!change&&previous.listenUntil>now
    if(!keep)previous.thread?.close()
    this.states.set(key,{role,turn:previous.turn+1,until:now+rotation,
      thread:start?new ListeningThread(change==='wait',listening):keep?previous.thread:undefined,
      listenUntil:start?now+listening:keep?previous.listenUntil:0})
  }
}

// Match whole short turns only. A request for help, a quoted remark or a
// longer story is for the normal dialogue path, not a canned acknowledgement.
export function personalReply(q:string,role:string|undefined,turn:number):{text:string,change?:ToneChange}|undefined{
  const line=q.replace(/[，, ]/g,'').replace(/[呀吗呢啊？?！!。~～]+$/,'')
  const name=role==='蛤蟆子'?'老搭档，':role==='师傅猫'?'师傅猫，':''
  const pick=(a:string,b:string,c:string)=>[a,b,c][turn%3]
  const multipart=/^(?:(?:这件事|事情|这个故事)(?:有点长|说来话长)|说来话长)?我(?:想|要|得|先)?分(?:几|两|三|多)(?:条|段|次)(?:发|发给你|说|讲|说完|讲完)(?:你?先别(?:急着)?(?:回|回复|回答|插话))?$/
  const hearMeOut=/^(?:我有件事想(?:跟|和)你说)?你?先听我(?:把话)?(?:说|讲)完$/
  if(multipart.test(line)||hearMeOut.test(line)||/^(?:你)?(?:先听我说|先别回|先别回复|先别插话)?(?:等我|听我|让我)(?:把话)?(?:说|讲)完(?:了)?(?:你)?再(?:说|回|回复|回答|给建议)$/.test(line))
    return {text:'嗯，我先听。说「我说完了」或问「你怎么看」我再回。开着自动记忆时，我会记下讲清楚的经历。只想临时聊就说「这次别记」。',change:'wait'}
  const request=line.replace(/^(?:今天|最近|现在)?我(?:今天|最近|现在)?(?:有点|很|好|特别)?(?:难过|累了?|委屈|不开心|心情不好)/,'')
  if(/^(?:你)?(?:先|就)?听我(?:说|讲|说说|讲讲)(?:就好|就行)?(?:先?别(?:给(?:我)?建议|讲道理|分析|出主意))?$|^(?:我只想说说|先别给我建议|先别给建议|别给我建议|听我说完就好)$/.test(request))
    return {text:pick('好，'+name+'我听着。你慢慢说。','嗯，我先听，不急着出主意。','你说吧，我听着呢。'),change:'listen'}
  if(/^(?:我们|咱们)?(?:照平常聊|正常聊|恢复平常的语气|不用只听了)吧?$/.test(line))
    return {text:'好，咱们照平常聊。',change:'normal'}
  if(/^(?:我)?(?:今天|现在|最近)?(?:真的|有点|有些|好|很|太)?(?:累|累了|委屈|难过|不开心|心情不好)?(?:能不能|能|你能|可以|你可以)?(?:安静地)?陪我(?:一会儿?|一下|坐一会儿?|待一会儿?)(?:就好|吧)?$/.test(line))
    return {text:pick(name+'我在。咱们就这么待一会儿，什么都不用解释。',
      '嗯，挨着我坐吧。咱们安静一会儿也好。',
      name+'慢慢来。我把鸭嘴合上，听你说。')}
  if(!/[?？吗呢]/.test(q)&&/^(?:我今天|今天我|我刚刚|刚才我|我)(?:又|终于)?(?:卡丁车|赛车)(?:比赛)?(?:拿了第一名?|夺冠了)$/.test(line))
    return {text:pick(name+'冠军！我这两只翅膀都快拍出火星了，Nie～',
      '第一名！快说说，哪一圈最过瘾？',name+'这一场赢得漂亮！我想听听冲线那一刻。')}
  if(/^(?:你(?:有没有|有点|也|会)?想我了?|我(?:有点|好|很)?想你了?)$/.test(line))
    return {text:pick(role==='蛤蟆子'?'老搭档，你一喊我，头顶那撮毛就先翘起来了。想你了，行了吧，哼～':
      role==='师傅猫'?'师傅猫，想你啦。哼，这回算我先说的。':'想呀。刚想装一下酷，嘴角先翘起来了。',
      '想。就一点点……好吧，两只翅膀张开那么多。','嗯，想你了。这回不嘴硬，Nie～')}
}
