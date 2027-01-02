const cabinNames={M:'经济舱',W:'超级经济舱',C:'商务舱',F:'头等舱'}
type Cabin=keyof typeof cabinNames
export type Draft={
  route:string,depart?:string,back?:string,round?:boolean,
  adults:number,cabin:Cabin,direct:boolean
}
export type Flight=Draft & {depart:string,round:boolean}
type Plan={draft:Draft,notice:string}|{draft:Draft,flight:Flight}

function iso(y:number,m:number,d:number){
  const date=new Date(Date.UTC(y,m-1,d))
  if(date.getUTCMonth()!==m-1||date.getUTCDate()!==d) return ''
  return date.toISOString().slice(0,10)
}
function dates(text:string,now:number){
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Los_Angeles'}).format(now)
  text=text.replace(/明年\s*(?=\d{1,2}\s*月)/g,String(Number(today.slice(0,4))+1)+'年')
  const re=/(?:(20\d\d)[年/-])?(\d{1,2})[月/-](\d{1,2})(?:日|号)?|今天|明天|后天/g
  const found:string[]=[]
  for(const [token,y,m,d] of text.replace(/\s*([年月日号/\-])\s*/g,'$1').matchAll(re)){
    if(!m){
      const offset=token==='今天'?0:token==='明天'?1:2
      found.push(new Date(Date.parse(today)+offset*86400000).toISOString().slice(0,10))
      continue
    }
    const year=Number(y||today.slice(0,4))
    let date=iso(year,+m,+d)
    if(!y&&date&&date<today) date=iso(year+1,+m,+d)
    if(!y&&found.length&&date&&date<found[0]&&+m<Number(found[0].slice(5,7))) date=iso(Number(found[0].slice(0,4))+1,+m,+d)
    found.push(date<today?'':date)
  }
  return found
}

export function planFlight(route:string,text:string,previous:Draft|undefined,now:number):Plan{
  const draft:Draft=previous?.route===route?{...previous}:{route,adults:1,cabin:'M',direct:false}
  const ask=(s:string)=>({draft,notice:route+' · '+s})
  if(/儿童|小孩|婴儿|孩子|小朋友|\d大\d小/.test(text)) return ask('暂时只查成人票，不能按成人票代算儿童价格。')
  const count=/(\d+|[一二两三四五六七八九])\s*(?:名|个|位)?\s*(?:成人|大人|人|adults?)/i.exec(text)?.[1]
  if(count){
    const adults=Number(count)||'一二三四五六七八九'.indexOf(count.replace('两','二'))+1
    if(adults<1||adults>9) return ask('请提供 1 至 9 名成人的人数。')
    draft.adults=adults
  }
  if(/头等|first class/i.test(text)) draft.cabin='F'
  else if(/商务|公务舱|business/i.test(text)) draft.cabin='C'
  else if(/超经|高端经济|豪华经济|premium economy/i.test(text)) draft.cabin='W'
  else if(/经济|economy/i.test(text)) draft.cabin='M'
  if(/直飞|直达|non[- ]?stop/i.test(text)) draft.direct=true
  if(/可以转|接受转|不限|不要求直飞|含转机/.test(text)) draft.direct=false
  const days=dates(text,now)
  if(days.includes('')||days.length>2) return ask('日期无效或已经过去，请写清出发日期和可选的返程日期，例如 2027-01-15。')
  const oneWay=/单程|one[ -]?way/i.test(text)
  if(oneWay&&days.length>1) return ask('单程请只给一个出发日期。')
  if(oneWay){draft.round=false;delete draft.back}
  else if(days.length===2||/来回|往返|返程|回程|回来|round[ -]?trip|return/i.test(text)) draft.round=true
  if(days.length===2) [draft.depart,draft.back]=days
  else if(days.length===1){
    if(draft.depart&&draft.round&&(!draft.back||/返程|回程|回来/.test(text))&&!/出发|去程/.test(text)) draft.back=days[0]
    else draft.depart=days[0]
  }
  if(!draft.depart) return ask('哪天出发？'+(draft.round===undefined?'单程还是往返？':draft.round?'往返也请给返程日期。':'')+' 按 '+draft.adults+' 名成人、'+cabinNames[draft.cabin]+'查询。')
  if(draft.round===undefined) return ask('单程还是往返？如果是往返，也请告诉我返程日期。')
  if(draft.round&&!draft.back) return ask('哪天返程？')
  if(draft.back&&draft.back<draft.depart){delete draft.back;return ask('返程不能早于出发日，请重新发返程日期。')}
  return {draft,flight:{...draft,depart:draft.depart,round:draft.round}}
}

export function kiwiArgs(trip:Flight){
  const [flyFrom,flyTo]=trip.route.split(' → ')
  const format=(date:string)=>date.split('-').reverse().join('/')
  if(!/^[A-Z]{3}$/.test(flyFrom)||!/^[A-Z]{3}$/.test(flyTo)||flyFrom===flyTo||
    (trip.round&&!trip.back)) throw Error('invalid route')
  return {flyFrom,flyTo,departureDate:format(trip.depart),
    ...(trip.round?{returnDate:format(trip.back!)}:{}),
    adults:trip.adults,cabinClass:trip.cabin,currency:'USD',allow_self_transfer:false,
    allow_diff_airport_connection:false,...(trip.direct?{max_sector_stopovers:0}:{})}
}

const cabinLabels={M:'economy',W:'premiumeconomy',C:'business',F:'first'}
function legText(leg:any,from:string,to:string,date:string,trip:Flight){
  if(!leg||leg.from!==from||leg.to!==to||!Array.isArray(leg.route)||leg.route[0]!==from||
    leg.route.at(-1)!==to||leg.route.length<2||leg.route.length>6||
    !leg.route.every((s:unknown)=>typeof s==='string'&&/^[A-Z]{3}$/.test(s))||
    (trip.direct&&leg.route.length!==2)||!Array.isArray(leg.segments)||leg.segments.length!==leg.route.length-1||
    typeof leg.departureTime!=='string'||!leg.departureTime.startsWith(date+'T')||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(leg.departureTime)) return
  const flights:string[]=[]
  for(const [i,s] of leg.segments.entries()){
    if(s?.from!==leg.route[i]||s?.to!==leg.route[i+1]||typeof s?.flightNumber!=='string'||
      !/^[A-Za-z0-9 ]{2,12}$/.test(s.flightNumber)||
      String(s.cabinClass??leg.cabinClass).toLowerCase().replace(/[\s_-]/g,'')!==cabinLabels[trip.cabin]) return
    flights.push(s.flightNumber)
  }
  return leg.departureTime.slice(11,16)+' '+flights.join(' / ')+' '+(leg.route.length===2?'直飞':'经 '+leg.route.slice(1,-1).join('、'))
}
export function formatFlights(trip:Flight,data:any){
  return flightReport(trip,data).text
}
export function flightReport(trip:Flight,data:any){
  const [from,to]=trip.route.split(' → ')
  if(data?.currency!=='USD'||data?.passengers?.adults!==trip.adults||data.passengers.children||
    data.passengers.infants||!Array.isArray(data.itineraries)) throw Error('inconsistent flight results')
  const offers:{price:number,line:string,url:string}[]=[]
  for(const item of data.itineraries){
    if(!Number.isFinite(item?.price)||item.price<=0||item.tripType!==(trip.round?'return':'oneway')) continue
    const out=legText(item.outbound,from,to,trip.depart,trip)
    const back=trip.round?legText(item.inbound,to,from,trip.back!,trip):undefined
    if(!out||(trip.round&&!back)) continue
    const link=typeof item.bookingUrl==='string'&&/^https:\/\/(?:www\.)?kiwi\.com\/u\/[a-z0-9_-]{1,80}$/i.test(item.bookingUrl)?'\n'+item.bookingUrl:''
    const minutes=Math.round(item.totalDurationSeconds/60)
    const duration=Number.isSafeInteger(minutes)&&minutes>0?' · '+Math.floor(minutes/60)+'时'+minutes%60+'分':''
    const bags=Number.isInteger(item.baggage?.checkedBag)?' · 托运 '+item.baggage.checkedBag+' 件':''
    const line='US$'+item.price+' · '+out+(back?'\n返 '+back:'')+duration+bags+link
    offers.push({price:item.price,line,url:link.trim()})
  }
  const title=flightTitle(trip)
  if(!offers.length) return flightFallback(trip)
  const selected=offers.sort((a,b)=>a.price-b.price).slice(0,3)
  const results=selected.map((t,i)=>(i+1)+'. '+t.line)
  const time=new Intl.DateTimeFormat('zh-CN',{timeZone:'America/Los_Angeles',dateStyle:'short',timeStyle:'short'}).format()
  return {fare:selected[0],links:selected.map(t=>t.url),text:[title,...results,'Kiwi.com · 美西时间 '+time+' 查询，均为行程总价。起飞为当地时间，以预订页为准。'].join('\n')}
}

export function flightTitle(trip:Flight){
  return trip.route+' · '+trip.depart+(trip.round?' 至 '+trip.back+' 往返':' 单程')+
    ' · '+trip.adults+' 名成人 · '+cabinNames[trip.cabin]+(trip.direct?' · 只看直飞':'')
}

// A hand-off for the user to open. The bot never sends the conversation to Google.
export function flightFallback(trip:Flight){
  const [from,to]=trip.route.split(' → ')
  const cabin={M:'economy',W:'premium economy',C:'business',F:'first class'}[trip.cabin]
  const query=[trip.direct?'Nonstop flights':'Flights','from',from,'to',to,'on',trip.depart,
    trip.round?'returning '+trip.back:'one way','for',trip.adults,trip.adults===1?'adult':'adults',cabin].join(' ')
  const url='https://www.google.com/travel/flights?curr=USD&q='+encodeURIComponent(query)
  return {links:[url],text:flightTitle(trip)+'\nKiwi.com 暂未返回匹配的报价，未取得可核实的票价。可打开 Google 机票核对条件和现价，或回复「再查一次」。\n'+url}
}
