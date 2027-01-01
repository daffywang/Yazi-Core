import { randomUUID } from 'node:crypto'
import { airports, sensitive } from './gpt-route.ts'
import { planFlight, flightTitle, type Flight } from './flight.ts'
import type { Lookup } from './online-search.ts'

// Public city centres only. Never derive a user's position from their QQ profile.
const cities:Record<string,[number,number]>={
  旧金山:[37.77,-122.42],圣何塞:[37.34,-121.89],圣克拉拉:[37.35,-121.96],帕洛阿尔托:[37.44,-122.14],
  洛杉矶:[34.05,-118.24],纽约:[40.71,-74.01],西雅图:[47.61,-122.33],上海:[31.23,121.47],
  北京:[39.90,116.41],无锡:[31.49,120.31],长沙:[28.23,112.94],杭州:[30.27,120.15],
  香港:[22.32,114.17],深圳:[22.54,114.06],广州:[23.13,113.26],新加坡:[1.29,103.85],
  大阪:[34.69,135.5],东京:[35.68,139.69],台北:[25.03,121.57]
}

type Spec={kind:'fare',trip:Flight,below:number}|{kind:'news',topic:string}|{kind:'rain',city:string,atLeast:number}
export type Watch={spec:Spec,hours:number,label:string}
export type Progress={best?:number,seen?:string[],day?:string}
type Outcome={status:string,progress:Progress,notice?:string}
export const examples=[
  '订阅机票 SFO 到 PVG 2027-01-15 单程 低于600美元',
  '订阅新闻 Cloudflare 每6小时',
  '订阅天气 旧金山 降雨概率达到60%',
  '我的订阅 · 检查订阅 #1 · 取消订阅 #1 · 我的提醒',
  '首次立即检查，默认每6小时。QQ 回复窗口外通过 Mac 提醒。'
].join('\n')
export function parseWatch(text:string,now:number):Watch|string{
  const every=/\s*每\s*(\d+)\s*小时[。 ]*$/.exec(text)
  const hours=every?Number(every[1]):6
  if(hours<1||hours>168||(!every&&text.includes('每'))) return '请在末尾写「每1小时」到「每168小时」之间的整数周期。'
  const value=text.slice(0,every?.index??text.length).trim().replace(/^(?:订阅|追踪|监控)\s*/,'')
  if(sensitive.test(value)||/https?:|[<>\\]|[DG]-[0-9a-f]{12}/i.test(value)) return '请只输入公开查询条件。'
  if(value.startsWith('新闻')){
    const topic=value.slice(2).replace(/^[：: ]+/,'').trim()
    if(!/^[\p{L}\d &+.-]{2,48}$/u.test(topic)) return '请用简短公开名称，例如「订阅新闻 Cloudflare」。'
    return {hours,spec:{kind:'news',topic},label:'新闻 · '+topic}
  }
  if(value.startsWith('天气')){
    const m=/^天气[：: ]*([\u4e00-\u9fa5]{2,8}?)\s*(?:明天)?(?:降雨|降水)(?:概率)?(?:达到|≥|>=)\s*(\d{1,3})[%％]$/.exec(value)
    if(!m||!Object.hasOwn(cities,m[1])||Number(m[2])>100)
      return '例如「订阅天气 旧金山 降雨概率达到60%」。支持 '+Object.keys(cities).join('、')+'。'
    return {hours,spec:{kind:'rain',city:m[1],atLeast:+m[2]},label:m[1]+' · 明天降水概率 ≥ '+Number(m[2])+'%'}
  }
  if(value.startsWith('机票')){
    const match=/低于\s*(?:US\$|\$)?\s*(\d{1,6})(?:美元|美金|USD|刀)?[。 ]*$/i.exec(value)
    const route=airports(value)
    if(!match||!route||!Number(match[1])||/元人民币|人民币|欧元|日元|CNY|EUR/i.test(value))
      return '按美元行程总价提醒。示例「'+examples.split('\n')[0]+'」。'
    const plan=planFlight(route,value.slice(0,match.index),undefined,now)
    if('notice' in plan) return plan.notice+' 请补齐后重发整条订阅。'
    return {hours,spec:{kind:'fare',trip:plan.flight,below:+match[1]},label:flightTitle(plan.flight)+' < US$'+Number(match[1])}
  }
  return examples
}

export async function forecast(city:string,request:typeof fetch=fetch){
  if(!Object.hasOwn(cities,city)) throw Error('unknown city')
  const [lat,lon]=cities[city]
  const url='https://api.open-meteo.com/v1/forecast?latitude='+lat+'&longitude='+lon+
    '&daily=precipitation_probability_max,temperature_2m_min,temperature_2m_max&timezone=auto&forecast_days=2'
  const response=await request(url,{redirect:'error',signal:AbortSignal.timeout(12000)})
  if(!response.ok) throw Error('weather unavailable')
  const {daily,daily_units,timezone}=await response.json()
  const day=daily?.time?.[1],chance=daily?.precipitation_probability_max?.[1]
  if(!/^20\d\d-\d\d-\d\d$/.test(day)||daily_units?.precipitation_probability_max!=='%'||
    !Number.isInteger(chance)||chance<0||chance>100||typeof timezone!=='string') throw Error('bad forecast')
  return {day,chance,timezone}
}

export function today(now:number,timeZone='America/Los_Angeles'){
  return new Intl.DateTimeFormat('sv-SE',{timeZone}).format(now)
}
export async function evaluate(watch:Watch,progress:Progress,now:number,lookup:Lookup,
  allowed:()=>boolean,weather=forecast):Promise<Outcome>{
  const spec=watch.spec
  if(spec.kind==='rain'){
    const {day,chance,timezone}=await weather(spec.city)
    const tomorrow=new Date(Date.parse(today(now,timezone))+86400000).toISOString().slice(0,10)
    if(day!==tomorrow) throw Error('outdated forecast')
    const status=day+' 降水概率 '+chance+'%'
    if(chance<spec.atLeast||progress.day===day) return {progress,status}
    return {progress:{day},status,notice:spec.city+'当地 '+status+'，出门记得带伞呀。\n来源 Open-Meteo · https://open-meteo.com/'}
  }
  if(spec.kind==='fare'){
    const result=await lookup({kind:'flight',trip:spec.trip},allowed)
    if(!('fare' in result)||!result.fare) return {progress,status:'暂无可核实报价'}
    const {price,line}=result.fare
    const status='本次最低 US$'+price
    if(price>=spec.below||(progress.best!==undefined&&price>=progress.best)) return {progress,status}
    return {progress:{best:price},status,notice:flightTitle(spec.trip)+'\n'+line+'\nKiwi.com 行程总价，价格以预订页为准。'}
  }
  const result=await lookup({kind:'web',query:spec.topic+' 最新新闻 news '+today(now),session:randomUUID(),headlines:true},allowed)
  if(!('sources' in result)) return {progress,status:'暂无可核实新闻'}
  const seen=new Set(progress.seen)
  const matching=result.sources.filter(s=>s.published&&s.published>=today(now-2*86400000,'UTC')&&
    s.published<=today(now,'UTC')&&s.title.toLowerCase().includes(spec.topic.toLowerCase())&&!seen.has(s.url))
  if(!matching.length) return {progress,status:'暂无新增的近期报道'}
  const items=matching.slice(0,2)
  for(const item of items) seen.add(item.url)
  return {progress:{seen:[...seen].slice(-80)},status:'新增 '+items.length+' 条',
    notice:spec.topic+' · 近期报道\n'+items.map(s=>s.published+' '+s.title+'\n'+s.url).join('\n')}
}
