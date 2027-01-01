import { adviceFollowUp } from './character.ts'
import { dialogStop, humanDirected } from './dialogue.ts'
import { sensitive } from './sensitive.ts'

const unsafe=/https?:|www\.|[<>@\r\n]|(?:^|\s)(?:\/|问\s*gpt)|本地[：:]|\bGPT\b|记住|忘记|清空|订阅|提醒|约定[：:]|收款|转账|账号|住址|电话|邮箱|定位|病历|看病|工资|红包|银行卡|日程|密码|密钥|隐私|私信|系统提示|规则|指令|执行|打开|文件|终端|管理员|主人|身份验证|发给|转发|下载|搜索|上网|最新|实时|股价|天气|机票|航班|报价|汇率|新闻|验证码|[0-9]{6}|\b(?:ignore|prompt|system|token|secret|shell)\b/i
export const safe=(s:string)=>s.length<=140&&!sensitive.test(s)&&!unsafe.test(s)
export function canContinue(question:string,answer:string){
  return !!question&&safe(question)&&safe(answer)&&
    !/约定|记录|记忆|上下文|已过期|未开启|无权|授权|上限|暂时不可用/.test(question+answer)&&
    !/失败|稍后/.test(answer)
}

// Local-only, plain text. Do not turn questions about other people, controls,
// links or operations into fragments just because a listener is active.
type Turn={question:string,reply:string,omitted?:true}
export type ListeningIntent='advice'|'finish'|'person'|'story'|'reset'
const closing=/^(?:(?:事情|情况|经过|整个过程)?(?:大概|差不多)?就是这样(?:了)?|以上就是全部(?:经过)?|我就说到这(?:里|儿)了)$/
const finish=/^(?:我|这回我|这次我)?(?:说完了|讲完了|说完啦|讲完啦)(?:[，, ]*你(?:说吧|说说|可以回了))?$|^(?:好了[，, ]*)?(?:你说吧|我说好了|轮到你了|你可以回了|你听懂了吗|你听明白了吗)$/
const person=/^(?:那|所以)?[，, ]*([她他])(?:是(?:谁|哪位|你(?:的)?谁|我(?:的)?谁|我什么人|你什么人)|(?:和|跟)(?:我|你)(?:是)?什么关系)(?:来着)?$/
const fresh=/^(?:换个话题|换个事|说点别的|刚才那段别算|刚才那段算了|重新说|我重新说|我从头说)$/
const narrative=/^(?:我|刚才|刚刚|上周|前天|早上|下午|晚上|差一点|当时|今天|昨天|最近|其实|还有|然后|后来|接着|最后|结果|可是|不过|但是|所以|因为|而且|只是|明明|本来|原本|还好|尤其|关键是|最难过|让我|那天|那时候|一开始|没想到|说错了|不对|不是|更正一下|准确地说|应该是|他|她|这次|那次|第一|第二|第三|第四|师傅猫|蛤蟆子)/
const request=/^(?:查看|请|帮|重新|更改|查询|麻烦|能不能|可不可以|是不是|分析|总结|解释|推荐|再来|继续|你|测试|查|生成|画)|我想听你|我想问|我想知道|我希望你|我要求你|我需要你|帮我|请你|翻译|生图|画一|画个|画张|查一下|给我建议/
const control=/别记|别存|只听不记|不要记|不要保存|保密|别告诉|秘密|配对|关联|群称呼|^我(?:叫|的名字是|是师傅猫|是蛤蟆子)|叫我|确认|授权|取消|停止|暂停|恢复|开启|我的记录|回忆|我只想说说|先听我|等我说完|等我讲完|听我说|让我说完|说完再|讲完再|照平常聊|正常聊|不聊了|先别回|不要回/
const question=/什么|谁|如何|多少|哪[里个天]|关系|想我|在吗|你说呢|你觉得|[?？]|[吗么]$|(?<!不知道|不知道该)怎么/
export function listeningIntent(text:string,explicitWait=false):ListeningIntent|undefined{
  const raw=text.trim().replace(/^小?鸭仔[，,！!：: ]*/,'')
  if(!safe(raw)||!raw)return
  const line=raw.replace(/[呀啊呢~～。！？!? ]+$/,'')
  if(adviceFollowUp(raw))return 'advice'
  if(finish.test(line)||closing.test(line))return 'finish'
  if(person.test(line))return 'person'
  if(fresh.test(line))return 'reset'
  if(humanDirected.test(line)||dialogStop.test(line)||request.test(line)||control.test(line)||
    question.test(raw)||!canContinue(raw,''))return
  if(narrative.test(line)||explicitWait)return 'story'
}

// Only a confirmed "wait" session can accept a paragraph or an edit.
// Do not broaden the short cues used for ordinary group participation.
type Fragment={kind:'add'|'topic'|'replace',body:string}|{kind:'undo'}
const topic=/^(?:换个话题|换个事|说点别的|我?重新说|我从头说)[，,。:：\s]+/
const replace=/^(?:(?:刚才那句|上(?:一)?句)(?:我?说错了)?[，, ]*(?:改成|改为|应该是)|更正上一句)[，,:：\s]*/
const undo=/^(?:我?撤回上一句|刚才那句不算|上一句作废)[。！! ]*$/
// Hide attributed questions only for intent detection. Keep the real words
// for privacy and tool checks, and as data in the on-device prompt.
const attribution=/(?:问我|问自己|问了我|问了句|对我说|(?:我|他|她|朋友|教练|师傅猫|蛤蟆子)(?:说|问)|我(?:当时|心里|一直|就|还|也|忍不住){0,4}(?:在想|想着|想不通|想))[，,：: ]*$/
function narration(line:string){
  const reported=line.replace(/“[^“”\n]*”|「[^「」\n]*」|『[^『』\n]*』|"[^"\n]*"/g,
    (part:string,index:number)=>attribution.test(line.slice(0,index))?'转述':part)
  // Only consume the single clause attributed to a speaker. Keep questions
  // after it visible, including a direct request for Yazi's opinion.
  return reported.replace(/(问我|问自己|问了我|问了句|在想|想着|想不通)[，,：: ]*([^，,：:。！？?!；;\n]{1,180})[？?]/g,
    (part:string,cue:string,words:string)=>words.includes('鸭仔')?part:cue+'转述')
    .replace(/没什么(?=进展|变化|好说|大不了|精神|胃口|问题|效果|事)/g,'没')
}

function plainStory(raw:string){
  const flat=raw.replace(/[\r\n]+/g,' '),compact=raw.replace(/\s+/g,'')
  if(!compact||sensitive.test(flat)||sensitive.test(compact)||unsafe.test(flat)||unsafe.test(compact))return false
  if(/约定|记录|记忆|上下文|已过期|未开启|无权|授权|上限|暂时不可用/.test(compact))return false
  return raw.split(/[\r\n]+/).every(line=>{
    const q=line.trim(),spoken=narration(q)
    return !humanDirected.test(q)&&!dialogStop.test(q)&&!control.test(q)&&!request.test(q)&&
      !question.test(spoken)&&!adviceFollowUp(spoken)&&!finish.test(q)&&!closing.test(q)&&!fresh.test(q)
  })
}
export function pendingFragment(text:string,explicit=false):Fragment|undefined{
  if(text.length>2000)return
  const raw=text.trim().replace(/^小?鸭仔[，,！!：: ]*/,'')
  if(undo.test(raw))return {kind:'undo'}
  const kind=topic.test(raw)?'topic':replace.test(raw)?'replace':'add'
  const body=(kind==='topic'?raw.replace(topic,''):kind==='replace'?raw.replace(replace,''):raw).trim()
  if(kind==='add'){
    if(!explicit&&!narrative.test(body))return
    if(safe(raw)&&listeningIntent(narration(raw),true)!=='story')return
  }
  if(plainStory(body))return {kind,body}
}

// Only a standalone handover at the end of an otherwise safe paragraph can
// close it. Ignore commas inside attributed speech and independent requests.
export function inlineHandover(text:string,explicit=false){
  if(text.length>2000||text.length<4)return
  const line=text.trim().replace(/^小?鸭仔[，,！!：: ]*/,'')
  const whole=listeningIntent(line)
  if(whole==='finish'||whole==='advice')return
  for(let i=Math.max(1,line.length-48);i<line.length;i++){
    if(!/[，,。！？!?；;\r\n]/.test(line[i]))continue
    const cue=line.slice(i+1).trim()
    const kind=listeningIntent(cue)
    if(kind!=='finish'&&kind!=='advice')continue
    const body=line.slice(0,i+1).trim().replace(/[，,；;]+$/,'')
    if(attribution.test(body)||/[“「『"]$/.test(body))return
    const fragment=pendingFragment(body,explicit)
    if(fragment&&fragment.kind!=='undo')return {cue,fragment}
  }
}

export type Focus='师傅猫'|'蛤蟆子'|'unclear'
function namedCharacter(story:string):Focus|undefined{
  const cat=story.includes('师傅猫'),frog=story.includes('蛤蟆子')
  if(!cat&&!frog)return
  if(cat===frog||/朋友|同事|同学|教练|老师|别人|队友|爸|妈|姐|妹|哥|弟|另一个|有人|「|“|不是(?:师傅猫|蛤蟆子)/.test(story))return 'unclear'
  return cat?'师傅猫':'蛤蟆子'
}

// Outside a listening session keep only the named character, never a
// transcript. Pronouns cannot extend the original two-minute window.
type Mention={focus:Focus,at:number,revision:number,rule?:number,role?:string}
export class RecentCharacters{
  private mentions=new Map<string,Mention>()
  clear(key:string){this.mentions.delete(key)}
  get(key:string,now:number,revision:number,rule?:number,role?:string){
    const m=this.mentions.get(key)
    if(m&&now>=m.at&&now-m.at<120000&&m.revision===revision&&m.rule===rule&&m.role===role)return m.focus
    this.clear(key)
  }
  answered(key:string,line:string,at:number,revision:number,rule?:number,role?:string){
    if(listeningIntent(line)==='person')return
    this.clear(key)
    const focus=namedCharacter(line)
    if(!focus||!canContinue(line,''))return
    if(this.mentions.size>=100)this.clear(this.mentions.keys().next().value!)
    this.mentions.set(key,{focus,at,revision,rule,role})
  }
}

// Do not infer another person's identity from the speaker's role, the bot's
// own replies or a matching gender alone. Only consider this speaker's text.
export function referent(text:string,history:Turn[],speaker?:string,focus?:Focus){
  const q=text.trim().replace(/^小?鸭仔[，,！!：: ]*/,'').replace(/[呀啊呢~～。！？!? ]+$/,'')
  const pronoun=person.exec(q)?.[1]
  let story='',incomplete=false
  for(const turn of history){
    if(turn.omitted){incomplete=true;continue}
    const line=turn.question.trim().replace(/^小?鸭仔[，,！!：: ]*/,'')
    const correction=/^(?:我?说错了|不对|更正一下|不是(?:师傅猫|蛤蟆子))[，, ]*(?:我说的)?(?:是|应该是)(师傅猫|蛤蟆子)[呀啊。！! ]*$/.exec(line)
    if(correction)incomplete=false
    story=correction?correction[1]:story+'\n'+line
  }
  const name=focus??(incomplete?'unclear':namedCharacter(story))
  if(!pronoun||!name||name==='unclear'||(name==='师傅猫')!==(pronoun==='她'))
    return '我还拿不准你指的是谁，能说一下名字吗？'
  const cat=name==='师傅猫'
  if(name===speaker)return '你是在说自己，还是另一位朋友呀？'
  if(q.includes('我')){
    if(!speaker)return '你说的应该是'+name+'。还没核对你的身份，我先不猜关系。'
    return name+(cat?'是你的女朋友，也是我的好朋友呀。':'是你的男朋友，也是和我一起长大的发小呀。')
  }
  return cat?'你说的应该是师傅猫，她是我的好朋友呀。':'你说的应该是蛤蟆子，他是跟我一起长大的发小呀。'
}

// A session belongs to one VoiceTurns entry. Neither its contents nor its
// identifier are part of the voice hints passed to an external model.
export class ListeningThread{
  temporaryOnly=false
  waiting:boolean
  private turns:Turn[]=[]
  private revision?:number
  private rule?:number
  private expiry:ReturnType<typeof setTimeout>
  constructor(waiting:boolean,ttl:number){
    this.waiting=waiting
    this.expiry=setTimeout(()=>this.clear(),ttl)
    this.expiry.unref()
  }
  close(){clearTimeout(this.expiry);this.clear()}

  read(revision:number,rule?:number){
    this.sync(revision,rule)
    return this.turns.map(t=>({...t}))
  }
  private finished=false
  private pending:{finish?:symbol,advice?:symbol}={}
  get answering(){return !!(this.pending.finish||this.pending.advice)}
  private changed(){
    this.finished=false
    this.pending={}
  }
  clear(){this.turns=[];this.changed()}

  // A failed QQ send releases this claim. Editing while a reply is being
  // generated invalidates the outdated answer before it can be delivered.
  claimFinish(revision:number,rule?:number,kind:'finish'|'advice'='finish'){
    this.sync(revision,rule)
    if(this.pending[kind]||kind==='finish'&&this.finished)return
    const token=this.pending[kind]=Symbol()
    const current=()=>this.pending[kind]===token
    return {current,release:()=>{if(current())delete this.pending[kind]}}
  }
  private sync(revision:number,rule?:number){
    if(this.revision!==revision||this.rule!==rule)this.clear()
    this.revision=revision
    this.rule=rule
  }
  apply(fragment:Fragment,revision:number,rule?:number){
    this.sync(revision,rule)
    const last=this.turns.at(-1)
    if(fragment.kind==='add'&&last?.question===fragment.body&&!last.reply)return false
    if(fragment.kind==='topic')this.clear()
    if(fragment.kind==='undo'||fragment.kind==='replace'){
      if(last&&!last.reply&&!last.omitted)this.turns.pop()
    }
    this.changed()
    if(fragment.kind!=='undo')this.store({question:fragment.body,reply:''})
    return true
  }
  append(question:string,reply:string,revision:number,rule?:number){
    if(!canContinue(question,reply)){this.clear();return}
    this.sync(revision,rule)
    // In conversational mode earlier replies commit in the DM queue before
    // the pending question runs. They are its context, not later corrections.
    if(this.waiting)this.changed()
    else this.finished=false
    this.store({question,reply})
  }
  private store(turn:Turn){
    this.turns.push(turn)
    // Charge for fields too, so even single-character bursts stay bounded.
    // Retain the opening and a contiguous tail, marking missing context.
    if(JSON.stringify(this.turns).length>8192){
      if(!this.turns[1].omitted)this.turns.splice(1,0,gap)
      while(this.turns.length>3&&JSON.stringify(this.turns).length>8192)this.turns.splice(2,1)
    }
  }
  delivered(intent:ListeningIntent|undefined){
    if(intent==='person')return
    if(intent==='reset'){this.clear();return}
    this.waiting=false
    if(intent==='finish')this.finished=!!this.turns.length
    else this.clear()
  }
}

const gap:Turn={question:'',reply:'',omitted:true}

// Leave room for the persona, the live request and generation on the 4B
// profile. Serialize only complete turns where possible, never broken JSON.
export function listeningExcerpt(history:Turn[]){
  const limit=2200
  if(JSON.stringify(history).length<=limit)return history
  const first=history[0],last=history.at(-1)!
  const view=[first,gap,last]
  if(first===last||JSON.stringify(view).length>limit){
    const start=Array.from(first.question).slice(0,240).join('')
    const tail=Array.from(last.question)
    const partial=[{question:start,reply:''},gap,{question:'',reply:''}]
    // Count escaped JSON and UTF-16 units, but cut only at code point boundaries.
    let remaining=limit-JSON.stringify(partial).length
    let i=tail.length
    while(i>0&&(remaining-=JSON.stringify(tail[i-1]).length-2)>=0)i--
    partial[2].question=tail.slice(i).join('')
    return partial
  }
  for(let i=history.length-2;i>0&&!history[i].omitted;i--){
    view.splice(2,0,history[i])
    if(JSON.stringify(view).length>limit){view.splice(2,1);break}
  }
  return view
}
