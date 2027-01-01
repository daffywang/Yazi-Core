import { mergeEpisode } from './episode-merge.ts'
import { eventFacts,eventClauses } from './episode.ts'
import { castNames } from './participants.ts'
import type { Part } from './story.ts'
import { safe } from './listening.ts'

const ask=/^(?:那|所以)?[，, ]*(她|他|师傅猫|蛤蟆子|鸭仔)(?:当时|那时|那次|那天|后来|那时候|刚才)(?:又|还|是)?(怎么说的?|说了(?:什么|啥)|说过什么|怎么回答的?|怎么回的?|做了什么|干了什么|做了啥)$/
export function characterFollowUp(text:string){
  const q=text.trim().replace(/^小?鸭仔[，,！!：: ]*/,'').replace(/[啊呀呢~～。！？!? ]+$/,'')
  const m=ask.exec(q)
  if(m)return {target:m[1],action:/^[做干]/.test(m[2])}
}

// A mention in another person's notes, an inferred gender or a bot reply
// never identifies the speaker. Quotation evidence expires with the listener.
export function characterAnswer(request:NonNullable<ReturnType<typeof characterFollowUp>>,
  part:Part|undefined,turns:{question:string,omitted?:true}[]){
  const lines=turns.map(t=>t.question)
  const story=part?.story
  if(!lines.length&&!story)return
  if(!lines.length&&part?.direction==='choose')return '你指哪一次？可以说「第一件」或「第二件」。'
  const focus=lines.length?lines.join('\n'):story!.body
  const people=castNames.filter(n=>focus.includes(n))
  const pronoun=/^[她他]$/.test(request.target)
  const target=pronoun?people[0]:request.target
  if(!target||!people.some(n=>n===target)||turns.some(t=>t.omitted)||
    pronoun&&(people.length!==1||target!==(request.target==='她'?'师傅猫':'蛤蟆子')||
      /朋友|同事|同学|教练|老师|别人|队友|爸|妈|姐|妹|哥|弟|另一个|有人/.test(focus)))
    return '我不确定你指的是谁，能再说一下名字和那件事吗？'
  if(request.action){
    const body=lines.length?mergeEpisode(lines,true)?.body:story?.body
    const clause=body&&eventClauses(body).find(c=>{
      const facts=eventFacts(c)
      return facts?.who.includes(target)&&!facts.what.startsWith('的')
    })
    if(clause)return (story?.fromRoom?'你在群里说过':'你说过')+'「'+clause+'」。我只知道你们一起做的事。'
    return '我没记下'+target+'当时单独做了什么。'
  }
  const quotes:string[]=[]
  for(const line of lines){
    if(!safe(line)||/别告诉|保密|秘密/.test(line))continue
    const match=/^(?:我(?:今天|昨天|刚刚)?(?:去|在)[^，,。？！“”「」"说问]{1,20}[，,] *)?(?:当时|后来|那时|然后)?[，, ]*(师傅猫|蛤蟆子|鸭仔)(?:当时|后来)?(?:说|问我|对我说|回答|回我)[，,:： ]*(?:“([^“”]{1,80})”|「([^「」]{1,80})」|"([^"]{1,80})")[。！! ]*$/.exec(line)
    if(match?.[1]===target)quotes.push(match[2]??match[3]??match[4])
  }
  if(quotes.length===1)return '按你刚才的转述，'+target+'说的是「'+quotes[0]+'」。'
  if(quotes.length>1)return '你刚才转述了'+target+'的好几句话，指的是哪一句呀？'
  return target+'当时的原话我没记下来。你还记得哪几个字吗？'
}
