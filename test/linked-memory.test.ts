import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync,rmSync } from 'node:fs'
import { Directory } from '../src/qq-access.ts'
import { combined } from '../src/qq-combined.ts'
import { qqEvent } from '../src/qq.ts'
import { timingLine } from '../src/reply-timing.ts'
import { dispatchEvent } from '@tencent-connect/qqbot-nodejs/protocol'

function fixture(t:TestContext,answer=async (_q:string)=>'我来试试看。'){
  const folder=mkdtempSync(join(tmpdir(),'yazi-bridge-'))
  const db=join(folder,'access.sqlite')
  let now=Date.now(),n=0
  const admin=new Directory(db,'bot')
  for(const [kind,id] of [['dm','owner'],['group','room'],['dm','second']] as const)
    assert.ok(admin.redeem(kind,id,admin.issue(kind,now),now))
  admin.enableGPT(1,20,now)
  admin.configure({mode:'auto',group:2,unlimited:true},now)
  admin.setGroupSmart('social',now)
  admin.roster().setup('Kit','F')
  const sent:string[]=[],cloud:string[]=[],inputs:string[]=[]
  let access=new Directory(db,'bot')
  const launch=()=>combined({app:'bot',access,path:join(folder,'core.sqlite'),clock:()=>now,pause:async()=>{},
    model:async input=>{inputs.push(JSON.stringify(input));return '我在呢'},
    gpt:async prompt=>{cloud.push(prompt);return answer(prompt)},
    send:async(_,line)=>{sent.push(line)}})
  let hub=launch()
  t.after(()=>{hub.close();access.close();admin.close();rmSync(folder,{recursive:true,force:true})})
  const post=async(who:string,content:string,extra:Record<string,unknown>={},at=false)=>{
    const dm=who==='owner'||who==='second'
    const type=dm?'C2C_MESSAGE_CREATE':at?'GROUP_AT_MESSAGE_CREATE':'GROUP_MESSAGE_CREATE'
    const event=dispatchEvent(type,{id:String(++n),content,timestamp:new Date(now).toISOString(),
      ...(dm?{author:{user_openid:who}}:{group_openid:'room',author:{member_openid:who}}),...extra},'bot',console)
    assert.equal(event.action,'message')
    const state=await hub.receive(event.msg.rawEventType,event.msg.raw)
    return state==='sent'?sent.at(-1)!:state
  }
  async function pin(){
    const cat=/核对号 ([a-f0-9]{8})/.exec(await post('a','鸭仔，我是师傅猫'))![1]
    const frog=/核对号 ([a-f0-9]{8})/.exec(await post('b','鸭仔，我是蛤蟆子'))![1]
    admin.roster().confirm(cat,frog,now)
  }
  async function ticket(who='owner',role='蛤蟆子'){
    const text=await post(who,'关联群身份 '+role)
    assert.match(text,/10 分钟/)
    return text.split('\n').at(-1)!
  }
  const link=async()=>assert.match(await post('b',await ticket()),/蛤蟆子.*已关联/)
  return {admin,post,pin,ticket,link,sent,cloud,inputs,advance:(ms:number)=>{now+=ms},
    restart(){hub.close();access.close();access=new Directory(db,'bot');hub=launch()}}
}

test('a trailing QQ mention is not an email, command or long ID; real secrets remain local',async t=>{
  const b=fixture(t)
  await b.pin()
  assert.match(await b.post('a','<@!123456789> 你更喜欢我还是蛤蟆子',{},true),/两个都喜欢/)
  for(const line of ['那我生气了 <@!123456789>','那我<@123456789>生气了','那我生气了 @鸭仔','那我生气了@鸭仔','那我生气了<@!bot>']){
    assert.match(await b.post('b',line,{},true),/蛤蟆子别生我的气/)
  }
  assert.match(await b.post('b','那我生气了 <@123456789>',{mentions:[{is_you:true,id:'123456789'}]}),/别生我的气/)
  for(const value of ['me@example.com','数字是 123456789','验证码是 123456','api key abc','执行命令 echo']){
    assert.match(await b.post('b',value+' <@!123456789>',{},true),/未发往云端|没有权限/)
  }
  assert.equal(b.cloud.length,0)
  assert.match(await b.post('b','给我讲一个故事 <@!123456789>',{},true),/试试看/)
  assert.match(b.cloud[0],/已核对角色是蛤蟆子/)
  assert.doesNotMatch(b.cloud[0],/123456789|<@|Kit/)
  const other=qqEvent('bot',{t:'GROUP_AT_MESSAGE_CREATE',d:{id:'m',group_openid:'g',author:{member_openid:'a'},
    mentions:[{id:'self',is_you:true},{id:'other'}],content:'hi <@!other> <@!self>'}})
  assert.equal(other?.text,'hi <@!other>')
})

test('link is scoped to the verified sender, latest code, lifetime, direct plain turn and same group',async t=>{
  const b=fixture(t)
  await b.pin()
  const old=await b.ticket(),current=await b.ticket()
  assert.match(await b.post('b',old),/没有关联/)
  assert.match(await b.post('a',current),/没有关联/)
  assert.match(await b.post('unknown',current,{author:{member_openid:'unknown',username:'F'}}),/没有关联/)
  assert.equal(await b.post('b',current,{message_reference:{message_id:'forward'}}),'ignored')
  assert.equal(await b.post('owner','问GPT '+current),'ignored')
  assert.equal(await b.post('b','鸭仔，画一张'+current),'ignored')
  b.advance(601000)
  assert.match(await b.post('b',current),/没有关联/)
  await b.link()
  assert.equal(b.admin.roster().linked('蛤蟆子'),1)
  assert.match(await b.post('b',await b.ticket('second')),/已有私聊关联/)
  assert.match(await b.post('second','查看关联'),/尚未关联/)
  assert.equal(b.cloud.length,0)
  assert.equal(b.inputs.length,0)
})

test('identity outlives ordinary clearing, nickname changes and restart, and can be explicitly removed',async t=>{
  const b=fixture(t)
  await b.pin()
  await b.link()
  await b.post('b','鸭仔，确认清空自动记忆')
  await b.post('owner','确认清空自动记忆')
  b.restart()
  assert.match(await b.post('b','鸭仔，我是谁？',{author:{member_openid:'b',username:'AnotherName'}}),/蛤蟆子.*发小/)
  assert.match(await b.post('owner','我是谁？'),/蛤蟆子.*发小/)
  assert.match(await b.post('owner','我和师傅猫是什么关系？'),/女朋友/)
  assert.match(await b.post('owner','Kit 是谁？'),/师傅猫/)
  assert.match(await b.post('owner','我叫师傅猫'),/你是蛤蟆子/)
  assert.match(await b.post('owner','取消关联'),/已取消/)
  assert.equal(b.admin.roster().linked('蛤蟆子'),undefined)
  assert.match(await b.post('owner','我是谁？'),/还没确认/)
  await b.link()
  await b.post('b','鸭仔，忘记我的群称呼')
  assert.match(await b.post('owner','查看关联'),/尚未关联/)
  assert.equal(b.admin.roster().linked('蛤蟆子'),undefined)
})

test('linked DM recalls saved group events and own notes, never another DM, no new cloud grant',async t=>{
  const b=fixture(t)
  await b.pin()
  await b.post('a','鸭仔，我喜欢吃芒果')
  await b.post('b','鸭仔，我带了胶带')
  await b.post('owner','我喜欢蓝莓')
  await b.post('second','我喜欢草莓')
  assert.match(await b.post('owner','群聊回忆'),/先在这里/)
  await b.link()
  assert.match(await b.post('a',await b.ticket('second','师傅猫')),/师傅猫.*已关联/)
  b.restart()
  assert.match(await b.post('owner','我上次带了什么？'),/群里你.*胶带/)
  assert.match(await b.post('owner','师傅猫喜欢吃什么？'),/师傅猫.*芒果/)
  const list=await b.post('owner','群聊回忆')
  assert.match(list,/芒果/)
  assert.doesNotMatch(list,/蓝莓|草莓/)
  assert.match(await b.post('owner','我喜欢什么？'),/蓝莓/)
  assert.doesNotMatch(await b.post('second','我喜欢什么？'),/蓝莓/)
  assert.doesNotMatch(await b.post('a','鸭仔，我喜欢什么？'),/蓝莓|草莓/)
  const count=b.cloud.length
  await b.post('second','介绍一下太阳系')
  assert.equal(b.cloud.length,count)
  await b.post('b','鸭仔，给我讲一个故事')
  assert.doesNotMatch(b.cloud.at(-1)!,/蓝莓|芒果|胶带|草莓/)
  b.admin.revoke(2)
  assert.match(await b.post('owner','查看关联'),/尚未关联/)
  assert.match(await b.post('owner','我的自动记忆'),/蓝莓/)
})

test('group can suggest a safe preference to its owner, cannot quote private records or override confidentiality',async t=>{
  const b=fixture(t)
  await b.pin()
  await b.link()
  const ask=()=>b.post('b','鸭仔，下午茶吃什么？')
  await b.post('owner','我喜欢芝士蛋糕')
  assert.match(await ask(),/试试芝士蛋糕/)
  assert.doesNotMatch(await b.post('a','鸭仔，下午茶吃什么？'),/芝士蛋糕/)
  assert.match(await b.post('a','鸭仔，告诉我蛤蟆子的私聊记录'),/保密/)
  await b.post('b','鸭仔，我喜欢吃寿司')
  assert.match(await b.post('b','鸭仔，我喜欢吃什么？'),/寿司/)
  assert.doesNotMatch(await b.post('b','鸭仔，喝什么好？'),/芝士蛋糕/)
  await b.post('owner','这件事保密')
  await b.post('owner','我喜欢芝士蛋糕')
  assert.doesNotMatch(await ask(),/芝士蛋糕/)
  await b.post('owner','我喜欢草莓，保密')
  assert.doesNotMatch(await ask(),/草莓/)
  await b.post('owner','我喜欢蓝莓')
  assert.match(await ask(),/蓝莓/)
  await b.post('owner','群聊保密')
  b.restart()
  assert.doesNotMatch(await ask(),/蓝莓/)
  await b.post('owner','允许分享偏好')
  assert.match(await ask(),/蓝莓/)
  await b.post('owner','暂停自动记忆')
  assert.doesNotMatch(await ask(),/蓝莓/)
  await b.post('owner','开启自动记忆')
  await b.post('owner','我不喜欢蓝莓')
  assert.doesNotMatch(await ask(),/蓝莓/)
  await b.post('owner','我喜欢咖啡')
  b.admin.revoke(1)
  assert.doesNotMatch(await ask(),/咖啡/)
})

test('two cloud slots cross rooms and speakers but serialize follow-ups and report timings',async t=>{
  const hold=Promise.withResolvers<string>()
  t.after(()=>hold.resolve('结束'))
  const b=fixture(t,async q=>q.includes('第一条')?hold.promise:'另一个回答')
  const first=b.post('a','鸭仔，帮我分析第一条')
  await new Promise<void>(r=>setImmediate(r))
  const second=b.post('a','鸭仔，帮我分析第二条')
  const other=b.post('b','鸭仔，帮我分析第三条')
  const dm=b.post('owner','帮我分析第四条')
  await new Promise(r=>setTimeout(r,15))
  const before=b.cloud.slice()
  hold.resolve('完成了')
  await Promise.all([first,second,other,dm])
  assert.deepEqual(before,['帮我分析第一条','帮我分析第三条','帮我分析第四条'])
  assert.equal(b.cloud.at(-1),'帮我分析第二条')
  assert.ok(b.admin.timing(1))
  assert.match(timingLine(b.admin.timing(2)!),/总耗时.*排队.*本地模型.*GPT 调用/)
  const seq=b.admin.receiving(2,Date.now())
  b.admin.delivered(2,seq-1,'sent',{total:9999,queue:9999,gpt:0,local:0})
  assert.equal(b.admin.timing(2),undefined)
})

test('the third caller waits for a slot; a revoked group is rechecked before talking to GPT',async t=>{
  const hold=Promise.withResolvers<string>()
  t.after(()=>hold.resolve('清理'))
  const b=fixture(t,async()=>hold.promise)
  const first=b.post('a','鸭仔，帮我分析第一条')
  const second=b.post('owner','帮我分析第二条')
  const third=b.post('b','鸭仔，帮我分析第三条')
  await new Promise<void>(r=>setImmediate(r))
  const started=b.cloud.slice()
  b.admin.revoke(2)
  hold.resolve('完成')
  await Promise.all([first,second,third])
  assert.equal(started.length,2)
  assert.deepEqual(b.cloud,started)
  assert.doesNotMatch(b.cloud.join(' '),/第三条/)
  assert.deepEqual(b.sent,['完成'])
})

test('recent timing separates actual waiting from the subsequent model call',async t=>{
  const hold=Promise.withResolvers<string>()
  t.after(()=>hold.resolve('清理'))
  const b=fixture(t,async q=>q.includes('第一条')?hold.promise:'第二条结果')
  const first=b.post('owner','帮我分析第一条')
  const next=b.post('owner','帮我分析第二条')
  await new Promise(r=>setTimeout(r,30))
  hold.resolve('第一条结果')
  await Promise.all([first,next])
  const timing=b.admin.timing(1)!
  assert.ok(timing.queue>=10)
  assert.ok(timing.total>=timing.queue)
  assert.equal(timing.local,0)
  b.restart()
  assert.deepEqual(b.admin.timing(1),timing)
  b.admin.revoke(1)
  assert.equal(b.admin.timing(1),undefined)
})

test('archive lookups reach early group episodes only after linking; never forwarded, even when quoted',async t=>{
  const b=fixture(t)
  await b.pin()
  await b.post('b','鸭仔，我们仨在大阪通天阁一起吃了炸虾串')
  await b.post('a','鸭仔，我带了蓝莓蛋糕')
  const member=b.admin.friend(2,'b',true)
  for(let i=0;i<160;i++) member.observe('我带了纪念品'+i,'archive'+i,Date.now(),member.revision())
  assert.match(await b.post('owner','查群聊回忆 大阪'),/关联群身份/)
  await b.link()
  await b.post('owner','我带了草莓蛋糕')
  b.restart()
  const baseline=[b.cloud.length,b.inputs.length]
  assert.match(await b.post('owner','查群聊回忆 大阪'),/群里你.*炸虾串/)
  assert.match(await b.post('owner','你还记得我们在大阪一起吃了什么吗？'),/群里你.*炸虾串/)
  assert.match(await b.post('owner','查群聊回忆 蛋糕'),/师傅猫.*蓝莓蛋糕/)
  assert.doesNotMatch(await b.post('owner','查群聊回忆 蛋糕'),/草莓蛋糕/)
  assert.doesNotMatch(await b.post('a','鸭仔，查回忆 大阪'),/炸虾串/)
  assert.match(await b.post('owner','查回忆 蛋糕'),/草莓蛋糕/)
  assert.doesNotMatch(await b.post('owner','查回忆 蛋糕'),/蓝莓蛋糕/)
  assert.match(await b.post('owner','群聊回忆 24'),/炸虾串/)
  assert.equal(await b.post('owner','查回忆 大阪',{message_reference:{message_id:'q'}}),'ignored')
  await b.post('a','鸭仔，暂停自动记忆')
  assert.doesNotMatch(await b.post('owner','查群聊回忆 蛋糕'),/蓝莓蛋糕/)
  await b.post('owner','取消关联')
  assert.doesNotMatch(await b.post('owner','查群聊回忆 大阪'),/炸虾串/)
  assert.deepEqual([b.cloud.length,b.inputs.length],baseline)
})

test('a quiet group can recall an old episode by association without @ or a model call, respecting sender and cooldown',async t=>{
  const b=fixture(t)
  await b.pin()
  await b.link()
  await b.post('b','鸭仔，我们仨一起吃了芝士蛋糕')
  assert.match(await b.post('b','鸭仔，我的自动记忆'),/芝士蛋糕/)
  await b.post('owner','我在无锡吃了榴莲蛋糕，保密')
  b.advance(900*86400000)
  b.restart()
  const count=b.cloud.length
  const reply=await b.post('b','我又想吃点甜的了')
  assert.match(reply,/蛤蟆子.*芝士蛋糕/)
  assert.doesNotMatch(reply,/榴莲|无锡/)
  assert.equal(b.cloud.length,count)
  assert.doesNotMatch(await b.post('b','鸭仔，我又想吃点甜的了'),/蛋糕/)
  assert.doesNotMatch(await b.post('a','鸭仔，我又想吃点甜的了'),/蛋糕/)
  b.advance(601000)
  b.restart()
  assert.doesNotMatch(await b.post('b','鸭仔，我又想吃点甜的了'),/蛋糕/)
  assert.match(await b.post('owner','我们有哪些共同回忆？'),/榴莲蛋糕.*群里.*芝士蛋糕/)
  assert.doesNotMatch(await b.post('b','鸭仔，我们有哪些共同回忆？'),/榴莲/)
  assert.doesNotMatch(await b.post('a','鸭仔，我们有哪些共同回忆？'),/蛋糕/)
  await b.post('owner','取消关联')
  assert.doesNotMatch(await b.post('owner','我们有哪些共同回忆？'),/芝士蛋糕/)
})

test('linked DM recalls a group outing, does not send old notes to GPT and loses access after unlink',async t=>{
  const b=fixture(t)
  await b.pin()
  await b.link()
  await b.post('b','鸭仔，上次我和师傅猫在赛道上开了卡丁车')
  b.advance(6000000)
  const n=b.cloud.length
  assert.match(await b.post('owner','我又想去跑圈了'),/群里.*卡丁车/)
  assert.equal(b.cloud.length,n)
  assert.doesNotMatch(await b.post('second','我又想去跑圈了'),/卡丁车/)
  await b.post('owner','取消关联')
  assert.doesNotMatch(await b.post('owner','你还记得卡丁车吗？'),/在赛道上/)
})

test('relationships follow retained experiences over time, clearing and pausing never change verified roles',async t=>{
  const b=fixture(t)
  await b.pin()
  await b.link()
  for(const text of ['昨晚我和师傅猫在通天阁吃了炸虾串','我们在大阪通天阁合影了','我们一起在无锡过了圣诞节']){
    await b.post('b','鸭仔，'+text)
    b.advance(86400000)
  }
  b.restart()
  assert.match(await b.post('owner','我们的关系有什么变化？'),/蛤蟆子.*越来越熟.*3条.*大阪/)
  assert.match(await b.post('b','鸭仔，我们有哪些共同回忆？'),/圣诞节.*合影.*炸虾串/)
  await b.post('b','鸭仔，暂停自动记忆')
  assert.doesNotMatch(await b.post('owner','我们有多熟？'),/越来越熟|大阪/)
  await b.post('b','鸭仔，恢复自动记忆')
  await b.post('b','鸭仔，忘记自动记忆 #1')
  const updated=await b.post('owner','我们有多熟？')
  assert.match(updated,/蛤蟆子.*2条/)
  assert.doesNotMatch(updated,/越来越熟|大阪/)
  await b.post('b','鸭仔，确认清空自动记忆')
  assert.match(await b.post('owner','我们有多熟？'),/蛤蟆子.*发小.*还没有/)
})

test('local model statistics stay separate, expire and ignore a pasted recovery key',async t=>{
  const b=fixture(t)
  const now=Date.now()
  assert.equal(await b.post('owner','帮我查 YZ2-'+'x'.repeat(43)),'ignored')
  assert.equal(b.cloud.length,0)
  for(const gpt of [200,300,1100]){
    const seq=b.admin.receiving(1,now)
    b.admin.delivered(1,seq,'sent',{total:gpt,queue:0,local:0,gpt},now)
  }
  assert.deepEqual(b.admin.modelSummary(1,now),['GPT 3 轮 · 中位 0.30 秒 · P95 1.10 秒'])
  assert.deepEqual(b.admin.modelSummary(2,now),[])
  assert.deepEqual(b.admin.modelSummary(1,now+86400001),[])
})

test('a personal place outside the shared vocabulary survives a long absence without exposing private words',async t=>{
  const b=fixture(t)
  await b.pin()
  await b.link()
  await b.post('b','鸭仔，昨天我们一起在蓝鲸馆玩了捉迷藏')
  await b.post('owner','我在蓝鲸馆吃了布丁，保密')
  b.advance(1000*86400000)
  b.restart()
  const msg=await b.post('b','好想再去蓝鲸馆了')
  assert.match(msg,/捉迷藏/)
  assert.doesNotMatch(msg,/布丁/)
  assert.doesNotMatch(await b.post('a','鸭仔，好想再去蓝鲸馆了'),/捉迷藏|布丁/)
  assert.match(await b.post('owner','我又想去蓝鲸馆了'),/布丁/)
})

test('the offline graph connects paraphrases and weak vector neighbors stay silent',async t=>{
  const b=fixture(t)
  await b.post('owner','我们昨晚喝了拿铁')
  b.advance(86400000)
  assert.match(await b.post('owner','我又想喝奶茶了'),/拿铁/)
  await b.post('second','我昨天坐了游船')
  assert.doesNotMatch(await b.post('second','我又想开卡丁车了'),/游船/)
})

test('linked timelines follow the speaker across windows, stop on unrelated turns, and never infer a missing next event',async t=>{
  const b=fixture(t)
  await b.pin()
  await b.link()
  await b.post('b','鸭仔，昨天我们一起吃了芝士蛋糕')
  await b.post('a','鸭仔，我昨天喝了珍珠奶茶')
  await b.post('owner','我们在无锡一起看了烟花，保密')
  b.advance(86400000)
  await b.post('b','鸭仔，昨天我们在海边一起堆了沙堡')
  const before=b.cloud.length
  assert.match(await b.post('owner','讲讲我们的故事'),/群里.*芝士蛋糕/)
  assert.match(await b.post('owner','那后来呢？'),/无锡.*烟花/)
  assert.match(await b.post('owner','然后呢？'),/群里.*沙堡/)
  assert.match(await b.post('owner','再后来呢？'),/没记下别的/)
  assert.equal(b.cloud.length,before)
  assert.match(await b.post('b','鸭仔，咱俩的第一段回忆是什么？'),/芝士蛋糕/)
  assert.match(await b.post('b','后来呢？'),/海边.*沙堡/)
  const change=await b.post('owner','我们的关系有什么变化？')
  assert.match(change,/最早.*芝士蛋糕.*后来.*沙堡/)
  assert.doesNotMatch(change,/奶茶/)
  await b.post('owner','讲讲我们的故事')
  await b.post('owner','我是谁？')
  assert.doesNotMatch(await b.post('owner','后来呢？'),/烟花/)
  await b.post('owner','讲讲我们的故事')
  await b.post('owner','取消关联')
  assert.doesNotMatch(await b.post('owner','然后呢？'),/沙堡|烟花/)
})

test('recall follow-up expires and deleting the quoted story invalidates the pointer',async t=>{
  const b=fixture(t)
  await b.post('owner','我们一起在无锡看了花灯')
  await b.post('owner','我们一起在长沙喝了茶')
  await b.post('owner','讲讲我们的故事')
  b.advance(600001)
  assert.doesNotMatch(await b.post('owner','后来呢？'),/长沙/)
  await b.post('owner','讲讲我们的故事')
  await b.post('owner','忘记自动记忆 #1')
  assert.doesNotMatch(await b.post('owner','后来呢？'),/长沙|无锡/)
})

test('habitual activities require distinct shared experiences and disappear with their evidence',async t=>{
  const b=fixture(t)
  await b.pin()
  await b.link()
  await b.post('b','鸭仔，昨天我们一起吃了火锅')
  b.advance(2*86400000)
  await b.post('b','鸭仔，昨天我们一起吃了火锅')
  await b.post('owner','我昨天吃了羊肉火锅')
  assert.doesNotMatch(await b.post('owner','我们有什么默契？'),/火锅/)
  await b.post('owner','昨天我们一起吃了番茄火锅，保密')
  const phrase=await b.post('owner','我们最常一起做什么？')
  assert.match(phrase,/老搭档.*火锅.*群里.*番茄/)
  assert.doesNotMatch(phrase,/羊肉/)
  assert.doesNotMatch(await b.post('b','鸭仔，我们有什么默契？'),/番茄|羊肉/)
  await b.post('owner','忘掉刚才那件事')
  assert.doesNotMatch(await b.post('owner','我们有什么默契？'),/火锅/)
})
