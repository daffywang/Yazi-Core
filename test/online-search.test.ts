import test from 'node:test'
import assert from 'node:assert/strict'
import { planFlight, formatFlights, kiwiArgs, type Flight } from '../src/flight.ts'
import { GPTRouter } from '../src/gpt-route.ts'
import { publicSearch, sourcesFrom, withSources } from '../src/online-search.ts'

const now=Date.parse('2026-12-31T20:10:00Z')
const route='SFO → PVG'
const single:Flight={route,adults:1,cabin:'M',direct:false,depart:'2027-01-15',round:false}
const leg={from:'SFO',to:'PVG',route:['SFO','ICN','PVG'],departureTime:'2027-01-15T10:40:00',
  segments:[{from:'SFO',to:'ICN',flightNumber:'XX1',cabinClass:'Economy'},
    {from:'ICN',to:'PVG',flightNumber:'XX2',cabinClass:'Economy'}]}
const offer={price:600,tripType:'oneway',outbound:leg,totalDurationSeconds:65400,baggage:{checkedBag:1},
  bookingUrl:'https://kiwi.com/u/testoffer'}
const response={currency:'USD',passengers:{adults:1},itineraries:[offer]}

test('flight planning requires exact dates, trip type, valid passenger count and coherent return',()=>{
  for(const text of ['查机票','单程','1月15日','2027-02-29 单程','2026/01/15 单程','明天往返','明天单程 10名成人','明天单程 带孩子',
    '2027-01-15 往返 2027-01-09']) assert.ok('notice' in planFlight(route,text,undefined,now),text)
  const first=planFlight(route,'1月15日往返，2人，商务舱，只看直飞',undefined,now)
  const second=planFlight(route,'1月25日回来',first.draft,now)
  assert.ok('flight' in second)
  assert.deepEqual(kiwiArgs(second.flight),{
    flyFrom:'SFO',flyTo:'PVG',departureDate:'15/01/2027',returnDate:'25/01/2027',adults:2,
    cabinClass:'C',currency:'USD',allow_self_transfer:false,allow_diff_airport_connection:false,max_sector_stopovers:0
  })
})

test('flight requests send structured parameters only; single-date follow-ups retain the route',async()=>{
  const router=new GPTRouter()
  const payloads:any[]=[]
  const lookup=publicSearch(async (url,init)=>{
    assert.equal(url,'https://mcp.kiwi.com')
    assert.equal(init?.redirect,'error')
    payloads.push(JSON.parse(String(init?.body)))
    const packet={id:1,jsonrpc:'2.0',result:{structuredContent:response}}
    return new Response('event: message\r\ndata: '+JSON.stringify(packet)+'\r\n\r\n')
  })
  const cloud={version:1,mode:'auto' as const,lookup,ask:async()=>{throw Error('unexpected model call')}}
  assert.match((await router.respond('请帮我查一下旧金山到上海浦东的机票',cloud,now))!,/哪天出发/)
  assert.match((await router.respond('2027-01-15',cloud,now))!,/单程还是往返/)
  const answer=(await router.respond('单程，经济舱',cloud,now))!
  assert.match(answer,/US\$600/)
  assert.match(answer,/18时10分/)
  assert.match(answer,/经 ICN/)
  assert.match(answer,/托运 1 件/)
  assert.doesNotMatch(answer,/https?:/)
  assert.match((await router.respond('给我购票链接',cloud,now))!,/kiwi\.com\/u\/testoffer/)
  assert.equal(payloads.length,1)
  assert.deepEqual(payloads[0].params,{name:'search-flight',arguments:kiwiArgs(single)})
  assert.match((await router.respond('只查直飞',cloud,now))!,/未返回/)
  assert.equal(payloads[1].params.arguments.max_sector_stopovers,0)
})

test('discard bogus prices, wrong airports, cabins, dates, connections, and external booking URLs',()=>{
  const bad=[
    {...offer,price:-1},{...offer,price:'300'},{...offer,tripType:'return'},
    {...offer,outbound:{...leg,from:'LAX'}},{...offer,outbound:{...leg,departureTime:'2027-01-16T01:00:00'}},
    {...offer,outbound:{...leg,segments:[{...leg.segments[0],cabinClass:'Business'},leg.segments[1]]}},
    {...offer,outbound:{...leg,segments:[{...leg.segments[0],to:'HKG'},leg.segments[1]]}}
  ]
  assert.doesNotMatch(formatFlights(single,{...response,itineraries:bad}),/US\$/)
  assert.throws(()=>formatFlights(single,{...response,currency:'EUR'}))
  assert.throws(()=>formatFlights(single,{...response,passengers:{adults:3}}))
  const output=formatFlights(single,{...response,itineraries:[{...offer,bookingUrl:'https://kiwi.com.evil.invalid/'},{...offer,price:455}]})
  assert.doesNotMatch(output,/evil/)
  assert.ok(output.indexOf('455')<output.indexOf('600'))
})

test('web search is fixed-host and results cannot replace source links with invented URLs',async()=>{
  const lookup=publicSearch(async(url,init)=>{
    assert.equal(url,'https://search.parallel.ai/mcp')
    const body=JSON.parse(String(init?.body))
    assert.equal(body.params.name,'web_search')
    const data={results:[{url:'https://example.com/doc',title:'Source',excerpts:['Excerpt']}]}
    return Response.json({id:1,result:{content:[{type:'text',text:JSON.stringify(data)}]}})
  })
  const r=await lookup({kind:'web',query:'查一下资料',session:'test-session'})
  assert.ok('sources' in r)
  assert.equal(r.sources.length,1)
  assert.equal(withSources('结果 [1] https://fake.invalid/',r.sources),'结果')
  const output=withSources('结果 [1] https://fake.invalid/',r.sources,true)
  assert.match(output,/example.com/)
  assert.doesNotMatch(output,/fake/)
  const unsafe=['javascript:alert(1)','https://localhost/','http://example.org','https://127.0.0.1/','https://user:pass@example.com/']
  assert.deepEqual(sourcesFrom({results:unsafe.map(url=>({url,title:'test',excerpts:['text']}))}),[])
})

test('search errors and oversized untrusted output never become a model prompt',async()=>{
  const input={kind:'web' as const,query:'最新消息',session:'test'}
  for(const body of ['bad JSON','x'.repeat(2000001),'{"id":1,"result":{"isError":true,"content":[]}}']){
    await assert.rejects(publicSearch(async()=>new Response(body))(input))
  }
})

test('retry a transient Kiwi HTTP 200 error once and finish without waiting for SSE disconnect',async()=>{
  let count=0,closed=false
  const lookup=publicSearch(async(_url,init)=>{
    assert.deepEqual(JSON.parse(String(init?.body)).params.arguments,kiwiArgs(single))
    count++
    if(count===1) return Response.json({id:1,result:{structuredContent:{error:'Something went wrong.'}}})
    return new Response(new ReadableStream({
      start(controller){
        const frame='event: message\r\ndata: '+JSON.stringify({id:1,result:{structuredContent:response}})+'\r\n\r\n'
        controller.enqueue(Buffer.from(frame.slice(0,36)))
        controller.enqueue(Buffer.from(frame.slice(36)))
      },cancel(){closed=true}
    }))
  })
  const answer=await new GPTRouter().respond('鸭仔，帮我查一下明年1月15日SFO到PVG的单程经济舱机票。',
    {version:1,mode:'auto',lookup,ask:async()=>{throw Error('no GPT')}},now)
  assert.equal(count,2)
  assert.equal(closed,true)
  assert.match(answer!,/US\$600/)
})

test('flight fallback preserves the exact trip, supports another try and never fabricates a quote',async()=>{
  let count=0
  const lookup=publicSearch(async()=>{
    count++
    return count===1?new Response(null,{status:429}):Response.json({id:1,result:{structuredContent:response}})
  })
  const router=new GPTRouter()
  const cloud={version:1,mode:'auto' as const,lookup,ask:async()=>{throw Error('no GPT')}}
  const answer=(await router.respond('明年1月15日SFO到PVG的单程经济舱机票',cloud,now))!
  assert.match(answer,/未取得可核实的票价/)
  assert.doesNotMatch(answer,/US\$/)
  assert.doesNotMatch(answer,/https?:|www\./i)
  const link=new URL((await router.respond('发我链接',cloud,now))!.split(' ').at(-1)!)
  assert.equal(link.origin,'https://www.google.com')
  assert.equal(link.searchParams.get('q'),'Flights from SFO to PVG on 2027-01-15 one way for 1 adult economy')
  assert.equal(count,1)
  assert.match((await router.respond('再查一次',cloud,now))!,/US\$600/)
  assert.equal(count,2)
})

test('a revoked search never performs a second flight request',async()=>{
  let calls=0
  const lookup=publicSearch(async()=>{calls++;return new Response(null,{status:503})})
  await assert.rejects(lookup({kind:'flight',trip:single},()=>false))
  assert.equal(calls,1)
})
