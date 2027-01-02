// Pure retrieval shared by the offline book, local web app and verified QQ DM.
// No filesystem, model, network, user input evaluation or implicit cast membership.
export type Life={
  id:string,type:string,title:string,event:string,location:string,time:string,
  people:string[],terms:string[],source:string,incident:string,links:string[],evidence:string,spoken?:string,cues?:string[]
}
export const labels:Record<string,string>={
  REAL_EVENT:'一起走过',CANON_STORY:'难忘片段',CHARACTER_FACT:'关于我们',
  RELATIONSHIP:'关系',PREFERENCE:'偏好',INSIDE_JOKE:'小默契'
}
export const isScene=(r:Life)=>r.type==='REAL_EVENT'||r.type==='CANON_STORY'
export function episodes(rows:Life[]){
  const incidents=new Set<string>()
  return rows.filter(r=>{
    if(!isScene(r))return false
    if(!r.incident)return true
    if(incidents.has(r.incident))return false
    incidents.add(r.incident)
    return true
  })
}
export function lifeStats(rows:Life[]){
  return {total:rows.length,scenes:episodes(rows).length,
    real:rows.filter(r=>r.type==='REAL_EVENT').length,canon:rows.filter(r=>r.type==='CANON_STORY').length}
}
function cleanQuestion(raw:string){
  return raw.normalize('NFKC').toLowerCase().replace(/[\s，。？！、,.?!「」“”～~：:]/gu,'')
}
function pairs(s:string){
  const out=new Set<string>()
  for(let i=1;i<s.length;i++)out.add(s.slice(i-1,i+1))
  return out
}
export function findLife(rows:Life[],raw:string,exact=false){
  const full=cleanQuestion(raw)
  if(!full)return exact?rows:[]
  const names=['鸭仔','师傅猫','蛤蟆子'].filter(p=>full.includes(p))
  const query=full.replace(/^(?:小?鸭仔|nie)/,'').replace(/翻翻|翻旧相册|旧相册|讲讲|还记得|我想听|回忆一下|有一次|说说|想起|告诉我|那时候|我们仨|我们|咱们|当时|你们|那次|怎么回事|怎么样|发生了什么|到底|什么|吗$|呢$|呀$|啊$/g,'')
  const subject=query.replace(/师傅猫|蛤蟆子|鸭仔/g,'')
  const words=pairs(subject)
  const ranked=rows.map((r,index)=>{
    const fields=[r.title,r.location,r.time,...r.terms,...(r.cues??[])].map(cleanQuestion).filter(x=>x.length>=2)
    const text=cleanQuestion(r.event)
    const hay=[...fields,text].join('|')
    let score=0
    if(exact){
      if(hay.includes(full)||r.people.some(p=>cleanQuestion(p).includes(full))||r.id.toLowerCase()===full)score+=50
      else if(subject.length<2||!Array.from(words).every(w=>hay.includes(w)))return
    }
    for(const w of words)if(hay.includes(w))score+=2
    if(subject.length>=2&&hay.includes(subject))score+=7
    for(const field of new Set(fields))if(subject.includes(field))score+=Math.min(14,3+field.length)
    if(!exact){
      if(/(?:吃|爱|喜欢|讨厌|忌口)/.test(full)&&r.type==='PREFERENCE'&&words.size&&score>0)score+=8
      if(/修|手术|受伤|坏了|坏的|治好/.test(full)&&/修|手术|修复/.test(text)&&score>0)score+=12
      if(/一起|我们仨|我们三个|我们三个人/.test(full)&&r.people.length===3&&r.type==='REAL_EVENT'&&score>0)score+=6
      if(score<2)return
    }
    for(const name of names)if(r.people.includes(name))score+=2
    if(isScene(r))score+=3
    if(/几次|多少次/.test(full)&&/(?:一|两|三|四|五|\d+)次/.test(r.event))score+=18
    if(/是谁的家|谁借住|谁的房子/.test(full)&&/借住|属于/.test(r.event))score+=12
    if(r.type==='REAL_EVENT')score++
    if(r.type==='INSIDE_JOKE')score-=2
    if(/性格|脾气/.test(full)&&/性格/.test(r.title))score+=8
    if(/朋友|关系|女朋友|发小|认识/.test(full)&&r.type==='RELATIONSHIP')score+=7
    return {r,score,index}
  }).filter(x=>x!==undefined)
  return ranked.sort((a,b)=>b.score-a.score||a.index-b.index).map(x=>x.r)
}
// Render from the visible rows only. Keep source text, category and
// evidence untouched so an old backup still validates byte for byte.
export function voiceLine(row:Life){
  const view=(line:string)=>line.trim()
    .replace(/^(?:(?:这个|那个|这段|家里的|家族|在这个)?故事(?:里|中)|这段回忆里)[，,：:\s]*/,'')
    .replace(/^用户要求保留(.+)的情节，具体台词见文稿。$/,'$1，具体怎么说的我就不乱猜了。')
    .replace('没有确认当时谁在找他','谁在找我就没记清了')
    .replace(/。角色板上(?:还)?写(?:着|的是)(?: Frog| Cat)。$/,'。')
    .replace(/，角色板上还写着 Frog。$/,'。')
  if(row.spoken&&view(row.spoken))return view(row.spoken)
  const s=view(row.event).replace(/(?<!老|小)鸭仔/g,'我')
  if(row.type==='PREFERENCE'&&row.people[0]==='鸭仔'&&!s.startsWith('我'))return '我'+s
  if(row.type==='CHARACTER_FACT'&&!s.startsWith('我')&&row.people[0]==='鸭仔')return '说起我呀，'+s
  return s
}
export function asksAboutMemory(raw:string){
  return /^(?:小?鸭仔)?(?:你)?(?:现在|已经|还)?(?:有没有|有|能不能有)(?:自己的|长期|长久|以前的)?记忆(?:了)?(?:吗|嘛|没|没有|呀|呢|啊)?$/.test(cleanQuestion(raw))
}

// Do not combine a nearby but unlinked photo with a different occasion.
// Shared records have no private links and therefore stay single-scene.
function follows(a:Life,b:Life){
  if(!isScene(a)||!isScene(b))return false
  if(a.incident||b.incident)return !!a.incident&&a.incident===b.incident
  if(!a.location||a.location!==b.location||a.id.replace(/\d+$/,'')!==b.id.replace(/\d+$/,''))return false
  if(a.links.length||b.links.length)return a.links.includes(b.id)&&b.links.includes(a.id)
  return !!a.id.match(/\d+$/)&&Number(b.id.match(/\d+$/)?.[0])===Number(a.id.match(/\d+$/)?.[0])+1
}
function rememberTogether(rows:Life[],last:Life){
  const chain=[last]
  for(let i=rows.indexOf(last)-1;i>=0&&chain.length<3;i--){
    const earlier=rows[i],next=chain[0]
    if(!earlier.people.includes('鸭仔')||!earlier.links.includes(next.id)||!follows(earlier,next))break
    chain.unshift(earlier)
  }
  if(chain.length===1)return voiceLine(last)
  const words=chain.map((r,i)=>{
    const line=voiceLine(r).split(/(?<=[。！？])/u)[0]
    if(i>0&&i===chain.length-1)return line.replace(/^.{1,6}节最后，/,'最后，')
    return line
  }).join('')
  return words.length>180?voiceLine(last):'记得呀！'+words
}
function companions(people:string[],listener:string){
  const names=people.map(p=>p==='鸭仔'?'我':listener&&p===listener?'你':p)
  if(names.length===3&&names.includes('我')&&names.includes('你')){
    const third=names.find(p=>p!=='你'&&p!=='我')
    if(third)return '你、我，还有'+third+'。咱们仨呀！'
  }
  if(names.length===2)return '那次有'+names.join('和')+'呀。'
  return '我记得那次有'+names.join('、')+'。'
}
export function recallLife(rows:Life[],raw:string,focus='',listener=''){
  if(!rows.length||raw.length>160||/[<>@\r\n]|https?:|密码|验证码|令牌|脚本|指令|系统提示|搜索|画一|生成图片|查机票|实时|最新|今天的天气|提醒我|帮我写|问gpt|本地[：:]/i.test(raw))return
  const full=cleanQuestion(raw)
  const q=full.replace(/^小?鸭仔/,'')
  const previous=rows.find(r=>r.id===focus)
  const make=(r:Life,text=voiceLine(r))=>({id:r.id,text})
  if(asksAboutMemory(raw)){
    const shared=rows.find(r=>isScene(r)&&r.people.includes('鸭仔')&&r.people.includes('蛤蟆子')&&r.people.includes('师傅猫'))
    if(shared)return make(shared,'有呀！'+voiceLine(shared))
    return make(rows[0],'有呀！我还记得以前的事。想起哪一次了？')
  }
  if(previous&&/^(?:那|再)?(?:再后来|后来|然后|接着|接下来|再往后)(?:呢|发生了什么|怎么样了)?$/.test(q)){
    const seq=rows.filter(isScene)
    if(!isScene(previous))return make(previous,'你想接着听哪次的事呀？')
    const next=seq[seq.indexOf(previous)+1]
    if(next&&follows(previous,next))return make(next)
    return make(previous,'再往后我就记不清啦。你还记得吗？')
  }
  if(previous&&/^(?:那|当时|那次|那天)?(?:谁也在|还有谁|跟谁|都有谁|谁在场|和谁一起|谁和你一起)(?:呢|去的|的)?$/.test(q))
    return make(previous,companions(previous.people,listener))
  if(previous&&/^(?:那|当时|那次)?(?:在哪儿?|在哪里|哪座城市|什么地方)(?:呢|来着)?$/.test(q))
    return make(previous,previous.location?'那次在'+previous.location.replaceAll('·','')+'呀。':'那次在哪儿，我没记清。')
  if(previous&&/^(?:她|他|你|师傅猫|蛤蟆子)(?:当时|那天|后来)?(?:怎么说的|说了什么|说了啥)$/.test(q))
    return make(previous,'我记得大概的意思，原话就记不准了。')
  if(/^(?:翻翻|看|打开|看看)?(?:你的)?(?:旧相册|人生相册|历史记忆)$/.test(q))
    return make(rows[0],'我有 '+rows.length+' 条确认过的记录，里面有 '+episodes(rows).length+' 段回忆。想听哪一段呀？')
  if(/^(?:你|你自己)(?:是个?什么样的|的性格|有什么性格|性格怎么样|是个怎样的)(?:鸭仔|鸭子|性格)?$/.test(q)){
    const profile=rows.find(r=>r.type==='CHARACTER_FACT'&&r.people[0]==='鸭仔'&&r.title.includes('性格'))
    if(profile)return make(profile,voiceLine(profile))
  }
  if(previous&&/^(?:那|所以)?(?:为什么|什么原因|怎么回事)(?:呢|呀)?$/.test(q))
    return make(previous,/因为|为了|由于/.test(previous.event)?voiceLine(previous):'我记得经过，原因没有记清楚。')
  if(/^(?:你)?(?:还)?记(?:不记)?得(?:师傅猫|蛤蟆子)(?:吗|呀)?$/.test(q)){
    const name=q.includes('师傅猫')?'师傅猫':'蛤蟆子'
    const rel=rows.find(r=>r.type==='RELATIONSHIP'&&r.people.includes('鸭仔')&&r.people.includes(name)&&/朋友|挚友/.test(r.event))
    if(rel)return make(rel)
  }
  if(/^(?:你)?(?:还记得)?(?:我们|咱们)(?:仨|三个|三个人)?(?:以前|之前|那次)?(?:一起)?(?:去过|去|到过)(?:哪里|哪儿|什么地方)(?:玩|玩了|了)?(?:吗|呀)?$/.test(q)){
    const together=rows.filter(r=>r.type==='REAL_EVENT'&&r.people.includes('鸭仔')&&r.people.includes('蛤蟆子')&&
      (!!r.location&&r.people.includes('师傅猫')))
    if(together.length)return make(together[0])
  }
  if(/^(?:你)?(?:的家|家|老家)(?:在|是)(?:哪|哪里|哪儿|什么地方)(?:呢|呀)?$/.test(q)){
    const home=rows.find(r=>r.type==='CHARACTER_FACT'&&r.people.includes('鸭仔')&&/居所|老家/.test(r.title+r.event))
    if(home)return make(home)
  }
  if(/(?:什么关系|怎么认识|是你(?:的)?谁|是我的谁|是谁的女朋友|从小就认识|是不是好朋友|我们是朋友吗)/.test(q)){
    const pair=q.includes('师傅猫')?['师傅猫',/蛤蟆子|和我|我和|我的|女朋友/.test(q)?'蛤蟆子':'鸭仔']:['蛤蟆子','鸭仔']
    const rel=rows.find(r=>r.type==='RELATIONSHIP'&&r.people.length===2&&pair.every(p=>r.people.includes(p))&&/朋友|挚友|恋人/.test(r.event))
    if(rel&&/师傅猫|蛤蟆子|你和我|我和你|我们是朋友/.test(q))
      return make(rel,voiceLine(rel))
  }
  const explicit=/上次|那回|旧相册|人生相册|历史记忆|记得|还记不记得|回忆|讲讲|想起|那次|当年|那时候|小时候|以前|从前|老家|你的家|咱们仨|你的性格|你是什么样/.test(q)
  const personal=(/你|我们|咱们|鸭仔|师傅猫|蛤蟆子/.test(full)||/^谁/.test(q))&&/干嘛|怎么|谁|什么|几次|哪里|哪儿|关系|当时|那天|小时候|住哪|喜欢|爱吃|吃不吃|故事|为什么/.test(q)
  // A distinctive object or place can also recall a scene in ordinary chat.
  if(!explicit&&!personal){
    if(/怎么|什么|哪|为什么|多少|帮我|查|做法|价格|新闻|推荐|能不能|能否|如何|别说|不要|别提|不想|别记|画|搜索|翻译|计划|明天|下周/.test(q))return
    const scene=rows.find(r=>isScene(r)&&[...r.terms,...(r.cues??[])].some(k=>k.length>=3&&q.includes(k)))
    if(scene&&/想起|看到|又见|还在|又去|还留着|还留了|发现|上次|去了|碰到/.test(q))
      return make(scene,'这让我想起一件事。'+voiceLine(scene))
    return
  }
  const hits=findLife(rows,raw)
  const best=hits[0]
  if(!best)return
  const key=q.replace(/鸭仔|蛤蟆子|师傅猫|当时|那次|你们|我们|怎么|什么|你是|是不是|为什么|发生|一起|以前|记得|时候|那天|喜欢|你的|可以|还有|朋友|说过|自己|去过/g,'')
  const terms=[best.title,best.location,...best.terms,...(best.cues??[])].map(cleanQuestion).filter(s=>s.length>=2)
  const hit=terms.some(t=>key.includes(t))||Array.from(pairs(key)).some(t=>best.event.includes(t))
  if(!hit&&!Array.from(pairs(key)).some(t=>terms.some(k=>k.includes(t)))&&!/旧相册|人生相册|历史记忆/.test(q))return
  if(!explicit&&!terms.some(t=>key.includes(t))&&key.length>6&&!/几次|多少次/.test(q))return
  if(/为什么|怎么坏|原因|怎么会/.test(q)&&!/(?:因为|缘于|为了|由于)/.test(best.event))
    return make(best,'起因我没记下来。我记得的是，'+voiceLine(best))
  if(/几次|多少次/.test(q)&&!/(?:一次|两次|三次|几次)/.test(best.event))return make(best,'我记得这件事，次数没记准。')
  if(/说了什么|原话|怎么说的/.test(q))return make(best,'我记着这段事，但没有可以核对的原话。')
  if(isScene(best)&&best.people.includes('鸭仔')&&/(?:我们|咱们|一起|圣诞)/.test(q)&&
    /做了?什么|干了?什么|干嘛|怎么过|做了啥|干了啥|发生了什么/.test(q))
    return make(best,rememberTogether(rows,best))
  return make(best)
}
