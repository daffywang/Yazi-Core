import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Directory } from '../src/qq-access.ts'
import { combined } from '../src/qq-combined.ts'
import type { Lookup, SearchResult } from '../src/online-search.ts'
import { parseWatch } from '../src/watch.ts'

const start=Date.parse('2026-12-31T18:00:00Z')
const flight='订阅机票 SFO 到 PVG 2027-01-15 单程 低于600美元 每1小时'
const fare=(price:number):SearchResult=>({text:'offers',fare:{price,line:'US$'+price+' · 测试航班'}})
function bot(t:any,lookup:Lookup=async()=>fare(550)){
  const folder=mkdtempSync(join(tmpdir(),'yazi-personal-'))
  const file=join(folder,'access.sqlite')
  let now=start,n=0,fail=false
  const sent:{scope:string,targetId:string,text:string}[]=[],prompts:string[]=[],queries:string[]=[]
  const dir=new Directory(file,'bot')
  for(const who of ['alice','bob','room']){
    const kind=who==='room'?'group':'dm'
    dir.redeem(kind,who,dir.issue(kind,now),now)
  }
  dir.enableGPT(1,20,now)
  dir.configure({mode:'auto',group:3,search:true,unlimited:true},now)
  let access=new Directory(file,'bot')
  const launch=()=>combined({app:'bot',path:':memory:',access,clock:()=>now,
    gpt:async q=>{prompts.push(q);return 'GPT'},model:async()=> 'LOCAL',
    lookup:async(q,ok)=>{queries.push(JSON.stringify(q));return lookup(q,ok)},
    weather:async()=>({day:'2027-01-01',chance:60,timezone:'America/Los_Angeles'}),
    send:async(to,text)=>{
      if(fail) throw Error('unknown')
      sent.push({...to,text})
    }})
  let hub=launch()
  t.after(()=>{hub.close();dir.close();access.close();rmSync(folder,{force:true,recursive:true})})
  return {dir,sent,prompts,queries,fail:(flag:boolean)=>{fail=flag},
    advance:(hours:number)=>{now+=hours*3600000},tick:()=>hub.check(),
    restart(){hub.close();access.close();access=new Directory(file,'bot');hub=launch()},
    async post(content:string,user='alice',group=false,id=String(++n)){
      const before=sent.length
      await hub.receive(group?'GROUP_AT_MESSAGE_CREATE':'C2C_MESSAGE_CREATE',{
        content,id,timestamp:new Date(now).toISOString(),...(group?
          {group_openid:'room',author:{member_openid:user}}:{author:{user_openid:user}})})
      return sent.length===before?'':sent.at(-1)!.text
    }}
}

test('persistent opt-in notes survive a restart, never enter web or GPT and revoke with DM grant',async t=>{
  const b=bot(t)
  assert.match(await b.post('长期记住：我喜欢靠窗座位'),/长期记住 #1/)
  await b.post('记住：临时内容')
  b.restart()
  assert.match(await b.post('我喜欢什么座位？'),/靠窗座位/)
  assert.doesNotMatch(await b.post('我的记录'),/临时内容/)
  assert.doesNotMatch(await b.post('我的长期记忆','bob'),/靠窗/)
  assert.doesNotMatch(await b.post('我的长期记忆','alice',true),/靠窗/)
  assert.match(await b.post('忘记长期记忆 #1','bob'),/没有找到/)
  assert.match(await b.post('查记忆：座位'),/靠窗/)
  await b.post('帮我解释一种飞机')
  await b.post('帮我搜索飞机的最新新闻')
  assert.doesNotMatch(JSON.stringify([b.prompts,b.queries]),/靠窗/)
  assert.match(await b.post('忘记长期记忆 #1'),/已删除/)
  b.restart()
  assert.doesNotMatch(await b.post('我的长期记忆'),/靠窗/)
  await b.post('长期记住：新记录')
  b.dir.revoke(1)
  b.dir.redeem('dm','alice',b.dir.issue('dm',start),start)
  assert.doesNotMatch(await b.post('我的长期记忆'),/新记录/)
})

test('sensitive notes refused, replay after deletion cannot restore deleted data',async t=>{
  const b=bot(t)
  assert.match(await b.post('长期记住：我的密码 55261'),/没有保存/)
  await b.post('长期记住：我偏爱蓝色','alice',false,'initial')
  await b.post('忘记长期记忆 #1')
  b.restart()
  await b.post('长期记住：我偏爱蓝色','alice',false,'initial')
  assert.doesNotMatch(await b.post('我的长期记忆'),/蓝色/)
  assert.equal(b.prompts.length,0)
})

test('subscription restricted to authorized search-enabled owner, persisted and no duplicate results',async t=>{
  let price=610
  const b=bot(t,async()=>fare(price))
  assert.match(await b.post(flight,'bob'),/本人私聊/)
  assert.match(await b.post(flight,'bob',true),/常驻私聊/)
  assert.match(await b.post(flight),/已订阅 #1/)
  assert.match(await b.post(flight),/已存在/)
  await Promise.all([b.tick(),b.tick()])
  assert.equal(b.queries.length,1)
  assert.equal(b.dir.personal.stats(1).unread,0)
  assert.match(await b.post('我的订阅'),/610/)
  assert.doesNotMatch(await b.post('我的订阅','bob'),/610|SFO/)
  b.restart()
  const count=b.sent.length
  price=560
  b.advance(1)
  await b.tick()
  assert.equal(b.sent.length,count)
  assert.equal(b.dir.personal.stats(1).unread,1)
  assert.doesNotMatch(await b.post('测试连接'),/未读|订阅|560/)
  assert.doesNotMatch(await b.post('我的提醒','bob'),/560/)
  assert.match(await b.post('我的提醒'),/560/)
  assert.equal(b.dir.personal.stats(1).unread,0)
  b.advance(1)
  await b.tick()
  assert.equal(b.dir.personal.stats(1).unread,0)
  price=540
  b.advance(1)
  await b.tick()
  assert.equal(b.dir.personal.stats(1).unread,1)
  assert.match(await b.post('取消订阅 #1'),/已取消/)
  assert.deepEqual(b.dir.personal.stats(1),{count:0,unread:0})
  b.advance(1)
  await b.tick()
  assert.equal(b.queries.length,4)
})

test('checks never send to QQ even inside the reply window or after a restart',async t=>{
  let price=550
  const b=bot(t,async()=>fare(price))
  await b.post(flight)
  await b.tick()
  assert.equal(b.sent.length,1)
  assert.doesNotMatch(b.sent[0].text,/550/)
  assert.equal(b.dir.personal.stats(1).unread,1)
  price=525
  await b.post('检查订阅 #1')
  await b.tick()
  b.restart()
  b.advance(1)
  await b.tick()
  assert.equal(b.sent.length,2)
  assert.doesNotMatch(await b.post('你好'),/订阅|提醒|550|525/)
  const results=await b.post('订阅结果')
  assert.match(results,/550/)
  assert.match(results,/525/)
  assert.equal(b.sent.at(-1)!.targetId,'alice')
  assert.equal(b.sent.at(-1)!.scope,'c2c')
  assert.equal(b.dir.personal.stats(1).unread,0)
})

test('QQ send failure leaves alert available without retries or lost acknowledgments',async t=>{
  const b=bot(t)
  await b.post(flight)
  b.fail(true)
  await b.tick()
  await b.tick()
  assert.equal(b.sent.length,1)
  await b.post('我的提醒')
  assert.equal(b.dir.personal.stats(1).unread,1)
  b.fail(false)
  assert.match(await b.post('我的提醒'),/550/)
  assert.equal(b.dir.personal.stats(1).unread,0)
})

test('cancel and search revocation suppress in-flight subscription results',async t=>{
  for(const cancel of [true,false]){
    const wait=Promise.withResolvers<SearchResult>()
    const b=bot(t,()=>wait.promise)
    await b.post(flight)
    const tick=b.tick()
    if(cancel) await b.post('取消订阅 #1')
    else b.dir.configure({search:false},start)
    wait.resolve(fare(520))
    await tick
    assert.equal(b.dir.personal.stats(1).unread,0)
    assert.doesNotMatch(JSON.stringify(b.sent),/520/)
    b.advance(2)
    await b.tick()
    assert.equal(b.queries.length,1)
  }
})

test('news uses dated matching results only, de-duplicates URLs and supports stopping',async t=>{
  const b=bot(t,async()=>({sources:[
    {title:'Cloudflare TODAY',excerpt:'a',published:'2026-12-31',url:'https://news.example.org/1'},
    {title:'Cloudflare OLD',excerpt:'old',published:'2026-11-01',url:'https://news.example.org/2'},
    {title:'Other unrelated',excerpt:'a',published:'2026-12-31',url:'https://news.example.org/3'}
  ]}))
  await b.post('订阅新闻 Cloudflare 每2小时')
  await b.tick()
  assert.equal(b.sent.length,1)
  assert.match(await b.post('订阅结果'),/TODAY/)
  assert.doesNotMatch(b.sent.at(-1)!.text,/OLD|unrelated|https:/)
  assert.match(await b.post('订阅结果，附链接'),/news\.example\.org\/1/)
  b.advance(2)
  await b.tick()
  assert.equal(b.queries.length,2)
  assert.equal(b.dir.personal.stats(1).unread,0)
  b.dir.disableGPT()
  b.advance(6)
  await b.tick()
  assert.equal(b.queries.length,2)
  assert.equal(b.dir.personal.stats(1).count,1)
  assert.match(await b.post('取消订阅 #1'),/已取消/)
  assert.equal(b.dir.personal.stats(1).count,0)
})

test('weather threshold includes equality and repeated forecasts produce one update per local date',async t=>{
  const b=bot(t)
  assert.match(await b.post('订阅天气 旧金山 降雨概率达到60% 每1小时'),/已订阅/)
  await b.tick()
  assert.equal(b.sent.length,1)
  assert.match(await b.post('订阅结果'),/旧金山当地 2027-01-01 降水概率 60%/)
  b.advance(1)
  await b.tick()
  assert.equal(b.dir.personal.stats(1).unread,0)
  assert.equal(b.dir.policy(start+3600000)?.searches,2)
  assert.equal(b.dir.policy(start+3600000)?.used,0)
})

test('invalid criteria are rejected, expired flights do not query providers',async t=>{
  for(const text of ['订阅新闻 https://invalid','订阅新闻 token','订阅天气 旧金山 降雨概率达到101%',
    '订阅机票 SFO 到 PVG 低于100元','订阅新闻 Cloudflare 每0小时','订阅新闻 Cloudflare 每250小时'])
    assert.equal(typeof parseWatch(text,start),'string',text)
  const b=bot(t)
  await b.post(flight)
  b.advance(24*20)
  await b.tick()
  assert.equal(b.queries.length,0)
  assert.match(await b.post('我的订阅'),/已结束/)
})

test('automatic notes and corrections are private to a DM, while duck preferences are shared',async t=>{
  const b=bot(t)
  await b.post('我叫小文')
  await b.post('我喜欢吃香菜')
  await b.post('我今天跑了卡丁车')
  b.restart()
  assert.match(await b.post('你还记得我叫什么吗？'),/小文/)
  assert.match(await b.post('我喜欢吃什么？'),/我喜欢香菜/)
  assert.match(await b.post('我上次做了什么？'),/卡丁车/)
  assert.match(await b.post('你喜欢吃香菜吗？'),/我不喜欢吃香菜/)
  assert.match(await b.post('你有什么忌口？','bob'),/不喜欢吃香菜/)
  assert.match(await b.post('给你加点香菜吧！','bob',true),/不喜欢吃香菜/)
  assert.doesNotMatch(await b.post('我的自动记忆','bob'),/小文|卡丁车|香菜/)
  assert.doesNotMatch(await b.post('我的自动记忆','alice',true),/小文|卡丁车|香菜/)
  await b.post('我现在不喜欢吃香菜了')
  assert.doesNotMatch(await b.post('我的自动记忆'),/我喜欢香菜/)
  assert.match(await b.post('我的自动记忆'),/我不喜欢香菜/)
  assert.doesNotMatch(JSON.stringify([b.prompts,b.queries]),/小文|卡丁车|香菜/)
})

test('deleting and replaying automatic events cannot restore them or clear manual notes',async t=>{
  const b=bot(t)
  await b.post('长期记住：靠窗座位')
  await b.post('我喜欢青提','alice',false,'first')
  await b.post('忘记自动记忆 #1')
  b.restart()
  await b.post('我喜欢青提','alice',false,'first')
  assert.doesNotMatch(await b.post('我的自动记忆'),/青提/)
  await b.post('我喜欢草莓')
  assert.match(await b.post('清空自动记忆'),/确认清空/)
  assert.match(await b.post('我的自动记忆'),/草莓/)
  await b.post('确认清空自动记忆')
  assert.doesNotMatch(await b.post('我的自动记忆'),/草莓/)
  assert.match(await b.post('我的长期记忆'),/靠窗/)
  await b.post('我喜欢吃西瓜')
  b.dir.revoke(1)
  b.dir.redeem('dm','alice',b.dir.issue('dm',start),start)
  assert.doesNotMatch(await b.post('我的自动记忆'),/西瓜/)
})
