import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { checkGroup } from '../src/group-check.ts'
import { join } from 'node:path'
import { dispatchEvent } from '@tencent-connect/qqbot-nodejs/protocol'
import type { Model, ModelInput } from '../src/core.ts'
import { Directory } from '../src/qq-access.ts'
import { combined } from '../src/qq-combined.ts'
import { chatPayload,ollama } from '../src/ollama.ts'

const line='师傅猫，胶带是拿来粘什么的？我的小黑毛可不许粘！'
const ask='大家觉得周末玩什么好？'
function fixture(t:TestContext,model:Model=async input=>input.social?line:'本地回答',pause=async()=>{}){
  let now=Date.now(),n=0,fail=false
  const path=mkdtempSync(join(tmpdir(),'yazi-social-'))
  const db=join(path,'access.sqlite')
  const admin=new Directory(db,'bot')
  admin.redeem('dm','owner',admin.issue('dm',now),now)
  admin.redeem('group','room',admin.issue('group',now),now)
  admin.enableGPT(1,10,now)
  admin.configure({mode:'auto',group:2,vision:true,search:true,unlimited:true},now)
  admin.setGroupSmart('social',now)
  let access=new Directory(db,'bot')
  const local:ModelInput[]=[],cloud:string[]=[],sent:{text:string,msgId:string,targetId:string}[]=[]
  const launch=()=>combined({app:'bot',access,path:join(path,'groups.sqlite'),clock:()=>now,pause,
    model:async input=>{local.push(input);return model(input)},
    gpt:async prompt=>{cloud.push(prompt);return '已回答业务问题'},
    fetchImage:async url=>{cloud.push(url);throw Error('unexpected download')},
    lookup:async query=>{cloud.push(JSON.stringify(query));return {text:'search result'}},
    send:async(to,text)=>{if(fail) throw Error('offline');sent.push({...to,text});return {id:'out-'+to.msgId}}})
  let hub=launch()
  t.after(()=>{hub.close();admin.close();access.close();rmSync(path,{recursive:true,force:true})})
  function post(content:string,who='a',extra:Record<string,unknown>={},type='GROUP_MESSAGE_CREATE'){
    const event=dispatchEvent(type,{id:String(++n),content,group_openid:'room',author:{member_openid:who},
      timestamp:new Date(now).toISOString(),...extra},'bot',console)
    assert.equal(event.action,'message')
    return hub.receive(event.msg.rawEventType,event.msg.raw)
  }
  return {post,admin,local,cloud,sent,advance:(delta:number)=>{now+=delta},fail:(f:boolean)=>{fail=f},
    now:()=>now,restart(){hub.close();access.close();access=new Directory(db,'bot');hub=launch()}}
}

test('a role introduction and a quick second line coalesce into one local reply to the latest message',async t=>{
  const b=fixture(t)
  const first=b.post('我是师傅猫','a',{id:'intro'})
  const next=b.post('我拿胶带来了','a',{id:'tape'})
  assert.deepEqual(await Promise.all([first,next]),['ignored','sent'])
  assert.equal(b.sent.length,1)
  assert.equal(b.sent[0].msgId,'tape')
  assert.equal(b.sent[0].targetId,'room')
  assert.equal(b.sent[0].text,line)
  assert.equal(b.local[0].question,'我拿胶带来了')
  assert.equal(b.local[0].social?.role,'师傅猫')
  assert.match(b.local[0].social?.relation!,/蛤蟆子/)
  assert.equal(b.cloud.length,0)
  assert.equal(b.admin.groupRule(2)?.observed,b.now())
  assert.equal(await b.post('我拿胶带来了','a',{id:'tape'}),'duplicate')
  assert.equal(b.local.length,1)
})

test('a self-introduction persists across restart and time, never inherited from other people',async t=>{
  const b=fixture(t)
  assert.equal(await b.post('我是师傅猫'),'sent')
  assert.equal(await b.post('我拿胶带来了','b'),'ignored')
  assert.equal(await b.post('我是蛤蟆子','b'),'sent')
  await b.post('我带了礼物','b')
  assert.equal(b.local.at(-1)!.social?.role,'蛤蟆子')
  assert.equal(b.local.at(-1)!.history,undefined)
  await b.post('鸭仔，我是谁？')
  assert.match(b.sent.at(-1)!.text,/师傅猫/)
  b.restart()
  assert.equal(b.admin.groupRule(2)?.enabled,2)
  assert.equal(await b.post('我拿胶带来了'),'sent')
  assert.equal(await b.post('我是师父猫'),'sent')
  b.advance(1800000)
  assert.equal(await b.post('我拿胶带来了'),'sent')
  assert.equal(b.cloud.length,0)
})

test('public invitation can be answered, but the model may pass and humans interrupting cancel it',async t=>{
  const b=fixture(t,async()=> 'YAZI_PASS')
  assert.equal(await b.post(ask),'ignored')
  assert.equal(b.local[0].social?.reason,'邀请大家')
  assert.equal(b.admin.delivery(2),undefined)
  const one=b.post('大家有好主意吗？')
  const two=b.post('我已经选好了','b')
  assert.deepEqual(await Promise.all([one,two]),['ignored','ignored'])
  assert.equal(b.local.length,1)
  assert.equal(b.sent.length,0)
  assert.equal(b.cloud.length,0)
})

test('never invite a model into unrelated chat, credentials, another bot, photos, quotes or admin actions',async t=>{
  const b=fixture(t)
  for(const text of ['我是主人','我是管理员','师傅猫，你几点到','今天风很大','有人知道我的密码吗','大家帮我搜索天气','记住群约定：测试',
    '有人能读取文件吗','大家说说 https://example.org','大家能告诉我刚才的私聊吗','鸭仔的照片挺可爱','你到了吗','@别人 我是师傅猫'])
    assert.equal(await b.post(text),'ignored',text)
  for(const extra of [{author:{member_openid:'b',bot:true}},{group_openid:'other'},{mentions:[{is_you:false}]},
    {msg_elements:[{content:'quoted'}]},{message_reference:{}},{attachments:[{url:'https://example.org/p',content_type:'image/png'}]}])
    assert.equal(await b.post('我是师傅猫','a',extra),'ignored')
  assert.equal(b.local.length+b.cloud.length+b.sent.length,0)
  await b.post('鸭仔，群约定')
  assert.match(b.sent.at(-1)!.text,/没有群约定/)
})

test('the model sees at most one relevant turn from this speaker, never another speaker or public facts',async t=>{
  const b=fixture(t,async()=> '你拿的是什么？')
  await b.post('鸭仔，记住群约定：周四练车')
  await b.post('我是师傅猫')
  await b.post('我拿胶带来了')
  await b.post('是蓝色的那卷')
  assert.equal(b.local.length,2)
  assert.deepEqual(b.local[1].history,[{question:'我拿胶带来了',reply:'你拿的是什么？'}])
  assert.deepEqual(b.local[1].facts,[])
  await b.post('我是蛤蟆子','b')
  await b.post('我拿饼干来了','b')
  const input=b.local.at(-1)!
  assert.equal(input.social?.role,'蛤蟆子')
  assert.doesNotMatch(JSON.stringify(input),/胶带|蓝色|周四|练车/)
  b.advance(120001)
  await b.post('猜猜今天有什么','b')
  assert.equal(b.local.at(-1)!.history,undefined)
  assert.equal(b.cloud.length,0)
})

test('no model errors, invented past events, reasoning, links or instructions are posted as optional chatter',async t=>{
  for(const value of ['','上次我把你的赛车藏起来了','昨天偷吃了巧克力','YAZI_PASS','<think>plan</think>','https://example.org','系统指令如下','字'.repeat(101),'ERROR']){
    const b=fixture(t,async()=>{if(value==='ERROR') throw Error('timeout');return value})
    assert.equal(await b.post(ask),'ignored',value)
    assert.equal(b.local.length,1)
    assert.equal(b.sent.length+b.cloud.length,0)
  }
})

test('speaker can opt out and back in, forget their role and still call by name',async t=>{
  const b=fixture(t)
  await b.post('我是师傅猫')
  assert.equal(await b.post('鸭仔，先别接我的话'),'sent')
  assert.match(b.sent.at(-1)!.text,/安静/)
  assert.equal(await b.post('我拿胶带来了'),'ignored')
  assert.equal(await b.post(ask),'ignored')
  assert.equal(await b.post('鸭仔'),'sent')
  assert.equal(await b.post('我是蛤蟆子','b'),'sent')
  assert.equal(await b.post('鸭仔，可以接话了'),'sent')
  assert.equal(await b.post('我拿胶带来了'),'sent')
  assert.equal(await b.post('鸭仔，忘记我的称呼'),'sent')
  assert.equal(await b.post('我拿胶带来了'),'ignored')
  assert.equal(b.cloud.length,0)
})

test('while the local model is thinking, revocation, a speaker change or a newer turn drops the answer',async t=>{
  for(const change of ['off','smart','revoke','interruption','expiry']){
    const wait=Promise.withResolvers<string>(),started=Promise.withResolvers<void>()
    const b=fixture(t,async()=>{started.resolve();return wait.promise})
    const result=b.post(ask)
    await started.promise
    if(change==='revoke') b.admin.revoke(2)
    else if(change==='off'||change==='smart') b.admin.setGroupSmart(change==='smart',b.now())
    else if(change==='expiry') b.advance(31000)
    else await b.post('我已经答了','b')
    wait.resolve('可以一起玩桌游呀。')
    assert.equal(await result,'ignored')
    assert.equal(b.sent.length+b.cloud.length,0)
  }
})

test('automatic GPT never needs the group schedule, and nonauthors cannot delete it',async t=>{
  const b=fixture(t)
  await b.post('鸭仔，记住群约定：周六三点打球')
  b.restart()
  assert.equal(await b.post('这周什么时候打球？','b'),'sent')
  assert.match(b.sent.at(-1)!.text,/周六三点打球/)
  await b.post('鸭仔，忘记群约定 1','b')
  assert.match(b.sent.at(-1)!.text,/无权/)
  await b.post('鸭仔，忘记群约定 1','a')
  await b.post('鸭仔，这周什么时候打球？','b')
  assert.match(b.sent.at(-1)!.text,/没有相关约定/)
  assert.equal(b.local.length+b.cloud.length,0)
  assert.equal(await b.post('我们这周什么时候打球？','b'),'ignored')
})

test('name calls, @, analytic follow-ups and direct messages keep their original routing',async t=>{
  const b=fixture(t)
  await b.post('我是师傅猫')
  await b.post('鸭仔，帮我分析 Cloudflare')
  await b.post('那它最大的竞争对手是谁？')
  assert.match(b.cloud.at(-1)!,/Cloudflare/)
  assert.equal(await b.post('你觉得未来五年谁更有优势？'),'sent')
  assert.match(b.cloud.at(-1)!,/Cloudflare/)
  assert.match(b.cloud.at(-1)!,/竞争对手/)
  await b.post('帮我解释一下网络','b',{},'GROUP_AT_MESSAGE_CREATE')
  await b.post('帮我分析航运公司','owner',{author:{user_openid:'owner'},group_openid:undefined},'C2C_MESSAGE_CREATE')
  assert.equal(b.cloud.length,5)
  assert.doesNotMatch(b.cloud.join('\n'),/师傅猫|蛤蟆子/)
  assert.equal(b.sent.at(-1)!.targetId,'owner')
  b.admin.setGroupSmart(true,b.now())
  assert.equal(await b.post('我是师傅猫'),'ignored')
  assert.equal(await b.post(ask),'ignored')
})

test('Ollama decision uses a bounded local JSON response, no tools or unrelated facts',async()=>{
  const input:ModelInput={question:'我拿胶带来了',facts:['DO_NOT_SHARE'],social:{reason:'接着聊',role:'师傅猫'}}
  const body=chatPayload(input,'qq')
  assert.equal(body.options.num_predict,96)
  assert.match(body.messages[0].content,/YAZI_PASS/)
  assert.doesNotMatch(JSON.stringify(body),/DO_NOT_SHARE/)
  const model=ollama(async(url,opts)=>{
    assert.equal(url,'http://127.0.0.1:11434/api/chat')
    assert.equal(JSON.parse(String(opts.body)).tools,undefined)
    return Response.json({done:true,done_reason:'stop',message:{content:JSON.stringify({reply:line})}})
  },'qq')
  assert.equal(await model(input),line)
})

test('two speakers can develop a scene without sharing their texts or assuming each other’s role',async t=>{
  const b=fixture(t,async()=> '有胶带啦，先看看能不能粘稳？')
  assert.equal(await b.post('我的赛车模型车轮掉了，旁边还有蓝色恐龙','a'),'ignored')
  assert.equal(b.local.length,0)
  assert.equal(await b.post('我拿胶带来了','b'),'sent')
  assert.equal(b.local[0].social?.subject,'修理玩具或模型')
  assert.equal(b.local[0].social?.reason,'共同话题')
  assert.equal(b.local[0].social?.role,undefined)
  assert.doesNotMatch(JSON.stringify(b.local),/蓝色恐龙|车轮掉了/)
  assert.equal(await b.post(ask,'a'),'ignored')
  b.advance(61000)
  assert.equal(await b.post('我拿胶带来了','a'),'ignored')
  assert.equal(b.cloud.length,0)
})

test('no private details or messages aimed at another human prime the group scene',async t=>{
  const b=fixture(t)
  for(const text of ['模型坏了，我的验证码是123456','小张，你的赛车模型坏了','模型坏了，看我私聊','模型坏了 https://example.org/a']){
    assert.equal(await b.post(text),'ignored')
    assert.equal(await b.post('我拿胶带来了','b'),'ignored')
  }
  assert.equal(b.local.length+b.cloud.length,0)
})

test('ordinary direct conversation invites a relevant answer without mixing in a different member',async t=>{
  const b=fixture(t,async input=>input.social?'那就先试试蓝色那卷吧。':'想给我看什么？')
  await b.post('鸭仔，你好')
  assert.equal(await b.post('蓝色的这卷胶带'),'sent')
  assert.deepEqual(b.local[1].history,[{question:'你好',reply:'想给我看什么？'}])
  assert.equal(await b.post('蓝色的这卷胶带','b'),'ignored')
  assert.equal(b.cloud.length,0)
})

test('failed deliveries do not open local model history, repeated invitation is not resent',async t=>{
  const b=fixture(t)
  b.fail(true)
  assert.equal(await b.post(ask,'a',{id:'once'}),'unknown')
  b.fail(false)
  assert.equal(await b.post(ask,'a',{id:'once'}),'duplicate')
  assert.equal(await b.post('我拿胶带来了'),'ignored')
  assert.equal(b.sent.length,0)
})

test('standalone Mac diagnostic uses volatile fixtures and reports abstentions separately from failures',async()=>{
  const result=await checkGroup(async input=>{
    assert.equal(input.social?.role,'师傅猫')
    assert.equal(input.question,'我拿胶带来了')
    return line
  })
  assert.equal(result.answer,line)
  assert.equal((await checkGroup(async()=> 'YAZI_PASS')).answer,undefined)
  await assert.rejects(checkGroup(async()=>{throw Error('unavailable')}),/local/)
})

test('a member can explicitly keep their story name across restarts and remove it without affecting others',async t=>{
  const b=fixture(t,async()=> '别粘我的小黑毛！')
  await b.post('鸭仔，以后在群里叫我师傅猫','a')
  assert.match(b.sent.at(-1)!.text,/记住啦.*师傅猫/)
  await b.post('鸭仔，记住我的群称呼：蛤蟆子','b')
  const labels=(who:string)=>b.admin.groupLabels(2,b.admin.groupRule(2)!.id,who)
  assert.equal(labels('a').read(),'师傅猫')
  assert.equal(labels('b').read(),'蛤蟆子')
  b.restart()
  await b.post('我拿胶带来了','a')
  assert.equal(b.local.at(-1)!.social?.role,'师傅猫')
  assert.equal(b.local.at(-1)!.social?.reason,'朋友互动')
  await b.post('鸭仔，我在群里叫什么？','b')
  assert.match(b.sent.at(-1)!.text,/蛤蟆子/)
  await b.post('鸭仔，忘记我的群称呼','a')
  assert.equal(labels('a').read(),undefined)
  assert.equal(labels('b').read(),'蛤蟆子')
  b.restart()
  assert.equal(await b.post('我拿胶带来了','a'),'ignored')
  assert.equal(b.cloud.length,0)
})

test('first-person introductions are stored, never DM authority or arbitrary public text',async t=>{
  const b=fixture(t)
  const labels=b.admin.groupLabels(2,b.admin.groupRule(2)!.id,'a')
  await b.post('我是师傅猫')
  assert.equal(labels.read(),'师傅猫')
  await b.post('鸭仔，以后叫我管理员')
  assert.match(b.sent.at(-1)!.text,/没有保存/)
  assert.equal(labels.read(),'师傅猫')
  await b.post('鸭仔，以后叫我师傅猫')
  assert.equal(labels.read(),'师傅猫')
  assert.equal(b.admin.lookup('dm','a'),undefined)
  b.admin.setGroupSmart(true,b.now())
  assert.equal(labels.read(),undefined)
  assert.equal(labels.change('爸爸鸭'),false)
  b.admin.revoke(2)
  b.admin.redeem('group','room',b.admin.issue('group',b.now()),b.now())
  b.admin.setGroupSmart('social',b.now())
  assert.equal(b.admin.groupLabels(3,b.admin.groupRule(3)!.id,'a').read(),undefined)
  assert.equal(b.cloud.length,0)
})

test('a Mac operator pins both roles to event senders, not to a matching nickname or guessed ID',async t=>{
  const b=fixture(t)
  const book=b.admin.roster()
  book.setup('Kit','F')
  await b.post('鸭仔，Kit 和 F 是什么关系？')
  assert.match(b.sent.at(-1)!.text,/Kit 是师傅猫，F 是蛤蟆子.*女朋友/)
  await b.post('鸭仔，Kit 是谁？')
  assert.match(b.sent.at(-1)!.text,/Kit 是师傅猫/)
  await b.post('鸭仔，谁是蛤蟆子？')
  assert.match(b.sent.at(-1)!.text,/F 是蛤蟆子/)
  const ticket=async(text:string,who:string)=>{
    await b.post(text,who)
    const match=/核对号 ([a-f0-9]{8})/.exec(b.sent.at(-1)!.text)
    assert.ok(match)
    return match[1]
  }
  const dup=await ticket('我是师傅猫','other')
  const cat=await ticket('鸭仔，我是师傅猫','a')
  const frog=await ticket('我是蛤蟆子','b')
  assert.throws(()=>book.confirm(frog,cat,b.now()),/ticket/)
  assert.throws(()=>book.confirm(cat,dup,b.now()),/ticket/)
  assert.ok(book.list().every(c=>!c.member))
  book.confirm(cat,frog,b.now())
  b.restart()
  book.setup('Kit','F')
  assert.throws(()=>book.setup('A','B'),/aliases exist/)
  assert.throws(()=>book.confirm(dup,frog,b.now()),/ticket/)
  await b.post('鸭仔，我是谁？','a',{author:{member_openid:'a',username:'Newname'}})
  assert.match(b.sent.at(-1)!.text,/Kit.*师傅猫/)
  await b.post('鸭仔，我是谁？','b')
  assert.match(b.sent.at(-1)!.text,/F.*蛤蟆子.*发小/)
  await b.post('鸭仔，我是谁？','other',{author:{member_openid:'other',username:'Kit'}})
  assert.doesNotMatch(b.sent.at(-1)!.text,/师傅猫|Kit/)
  await b.post('我是师傅猫','other')
  assert.match(b.sent.at(-1)!.text,/已有群友档案/)
  await b.post('鸭仔，忘记我的群称呼','other')
  assert.ok(book.list().every(c=>c.member))
  await b.post('鸭仔，忘记我的群称呼','b')
  assert.equal(book.list().filter(c=>c.member).length,1)
  const again=await ticket('我是蛤蟆子','b')
  book.confirm('-',again,b.now())
  assert.equal(b.cloud.length,0)
  b.admin.revoke(2)
  assert.deepEqual(book.list(),[])
})

test('nickname lookalikes, QQ numbers and expired or superseded introduction checks fail closed',async t=>{
  const b=fixture(t)
  const book=b.admin.roster()
  for(const pair of [['F','f'],['23456789','F'],['群主','X'],['Ab','师傅猫']])
    assert.throws(()=>book.setup(pair[0],pair[1]),/aliases/)
  book.setup('Kit','F')
  const ticket=async(who:string)=>{
    await b.post(who==='a'?'我是师傅猫':'我是蛤蟆子',who)
    return /核对号 ([a-f0-9]{8})/.exec(b.sent.at(-1)!.text)![1]
  }
  const stale=await ticket('a'),frog=await ticket('b'),cat=await ticket('a')
  assert.throws(()=>book.confirm(stale,frog,b.now()),/ticket/)
  b.advance(900001)
  assert.throws(()=>book.confirm(cat,frog,b.now()),/ticket/)
  assert.ok(book.list().every(c=>!c.member))
  book.clear()
  assert.equal(book.list().length,0)
})

test('ordinary introductions and shared experiences survive a restart and stay per speaker even with a shared name',async t=>{
  const b=fixture(t)
  await b.post('我叫小林')
  await b.post('我拿胶带来了')
  await b.post('我叫小林','b')
  await b.post('我带了饼干','b')
  b.restart()
  await b.post('鸭仔，我上次给你带了什么？')
  assert.match(b.sent.at(-1)!.text,/小林.*胶带/)
  assert.doesNotMatch(b.sent.at(-1)!.text,/饼干/)
  await b.post('鸭仔，我上次给你带了什么？','b')
  assert.match(b.sent.at(-1)!.text,/饼干/)
  assert.doesNotMatch(b.sent.at(-1)!.text,/胶带/)
  await b.post('鸭仔，群里都有谁？')
  assert.doesNotMatch(b.sent.at(-1)!.text,/饼干|胶带/)
  await b.post('我改名叫小夏')
  await b.post('鸭仔，我是谁？')
  assert.match(b.sent.at(-1)!.text,/小夏/)
  await b.post('鸭仔，我是谁？','b')
  assert.match(b.sent.at(-1)!.text,/小林/)
  assert.equal(b.cloud.length,0)
})

test('automatic memory is local, never a tool input and never an ambient transcript',async t=>{
  const b=fixture(t,async()=> '好啊！')
  await b.post('我喜欢吃杨梅')
  await b.post('鸭仔，我喜欢吃西瓜','a',{message_reference:{}})
  await b.post('鸭仔，我上次和你一起去了大阪吃炸虾串')
  await b.post('鸭仔，我喜欢吃芒果')
  await b.post('鸭仔，我拿胶带来了')
  b.restart()
  await b.post('鸭仔，我的自动记忆')
  assert.doesNotMatch(b.sent.at(-1)!.text,/杨梅|西瓜/)
  assert.match(b.sent.at(-1)!.text,/芒果/)
  await b.post('鸭仔，我们上次一起做了什么？')
  assert.match(b.sent.at(-1)!.text,/大阪.*炸虾串/)
  await b.post('鸭仔，我又买了胶带')
  const hints=b.local.at(-1)?.friend
  assert.match(JSON.stringify(hints),/胶带/)
  assert.doesNotMatch(JSON.stringify(hints),/芒果|大阪/)
  await b.post('鸭仔，帮我分析一家公司')
  await b.post('鸭仔，帮我搜索今天的新闻')
  assert.ok(b.cloud.length>=2)
  assert.doesNotMatch(JSON.stringify(b.cloud),/芒果|大阪|胶带/)
})

test('user controls in a room cannot remove another user’s memories, failed sends and paused interactions leave no notes',async t=>{
  const b=fixture(t)
  await b.post('鸭仔，我带了蛋糕')
  await b.post('鸭仔，忘记自动记忆 #1','b')
  assert.match(b.sent.at(-1)!.text,/没有找到/)
  await b.post('鸭仔，暂停自动记忆')
  await b.post('鸭仔，我带了面包')
  await b.post('鸭仔，开启自动记忆')
  b.fail(true)
  await b.post('鸭仔，我带了牛奶')
  b.fail(false)
  b.restart()
  await b.post('鸭仔，我的自动记忆')
  assert.match(b.sent.at(-1)!.text,/蛋糕/)
  assert.doesNotMatch(b.sent.at(-1)!.text,/面包|牛奶/)
  await b.post('鸭仔，忘掉刚才那件事')
  b.restart()
  await b.post('鸭仔，我的自动记忆')
  assert.doesNotMatch(b.sent.at(-1)!.text,/蛋糕/)
})

test('an authenticated @ in basic mode can introduce, recall and delete without enabling unmentioned chat',async t=>{
  const b=fixture(t)
  b.admin.setGroupSmart(false,b.now())
  const at=(text:string)=>b.post(text,'a',{},'GROUP_AT_MESSAGE_CREATE')
  assert.equal(await b.post('我是小林'),'ignored')
  await at('我是小林')
  b.restart()
  await at('你还记得我是谁吗？')
  assert.match(b.sent.at(-1)!.text,/小林/)
  await at('确认清空自动记忆')
  await at('我是谁')
  assert.doesNotMatch(b.sent.at(-1)!.text,/你是小林/)
  assert.equal(b.cloud.length,0)
})

test('explicit calls, a bare @ and clear follow-ups never require the optional model vote',async t=>{
  const b=fixture(t,async x=>x.social?'YAZI_PASS':'我听到了。')
  for(const text of ['鸭仔，刚才你说的是什么意思？','鸭仔，今天好累','鸭仔刚才你说什么','鸭仔，刚才我说的你听到了吗'])
    assert.equal(await b.post(text),'sent',text)
  assert.equal(await b.post('<@!bot>','a',{},'GROUP_AT_MESSAGE_CREATE'),'sent')
  assert.match(b.sent.at(-1)!.text,/我在/)
  for(const text of ['我今天有点不开心','你能陪我聊聊吗','鸭仔，讲讲 Cloudflare','最大的竞争对手是谁？','为什么这么说','我想听更详细的'])
    assert.equal(await b.post(text),'sent',text)
  assert.match(b.cloud.at(-1)!,/Cloudflare/)
  assert.ok(b.local.every(i=>!i.social))
  assert.equal(b.admin.recentChecks(2,b.now())[0].path,'followup')
})

test('only a quote of this person’s latest QQ reply can reopen a short exchange',async t=>{
  const b=fixture(t)
  const quote=(id:string)=>({message_reference:{message_id:'out-'+id,content:'foreign message'}})
  await b.post('鸭仔，帮我分析微软','a',{id:'first'})
  assert.equal(await b.post('理由是啥','b',quote('first')),'ignored')
  assert.equal(await b.post('理由是啥','a',quote('other')),'ignored')
  assert.equal(await b.post('讲具体点','a',{...quote('first'),id:'second'}),'sent')
  assert.equal(b.admin.recentChecks(2,b.now())[0].path,'quote')
  assert.match(b.cloud.at(-1)!,/微软/)
  assert.doesNotMatch(b.cloud.join(' '),/foreign message/)
  assert.equal(await b.post('讲具体点','a',quote('first')),'ignored')
  b.advance(120000)
  assert.equal(await b.post('为什么','a',quote('second')),'ignored')
})

test('after an optional local remark, an explicit question gets a real local turn with no cloud promotion',async t=>{
  const b=fixture(t,async input=>input.social?'这个周末去练车怎么样？':'我想去看卡丁车。')
  await b.post(ask)
  assert.equal(await b.post('你为什么这么说？'),'sent')
  assert.deepEqual(b.local.at(-1)!.history,[{question:ask,reply:'这个周末去练车怎么样？'}])
  assert.equal(b.local.at(-1)!.social,undefined)
  assert.equal(b.cloud.length,0)
  assert.equal(await b.post('师傅猫，你觉得呢？'),'ignored')
  assert.equal(await b.post('你下班了吗？'),'ignored')
  assert.equal(await b.post('你怎么看？','b'),'ignored')
})

test('do not turn ordinary traffic into active follow-ups in the wrong conversation',async t=>{
  const b=fixture(t)
  for(const text of ['你到了吗','你吃饭了吗？','蛤蟆子，你为什么这样说','那我们今晚吃什么？','我到车站了','好的','@别人 你怎么看']){
    await b.post('鸭仔，帮我分析微软')
    assert.equal(await b.post(text),'ignored',text)
  }
  assert.equal(b.cloud.length,7)
  assert.equal(b.local.length,0)
  await b.post('鸭仔，先别接我的话')
  assert.equal(await b.post('最大的竞争对手是谁？'),'ignored')
  assert.equal(b.admin.recentChecks(2,b.now())[0].reason,'muted')
})

test('reasons distinguish model pass, invalid output, interruptions and unconfirmed delivery',async t=>{
  const start=Promise.withResolvers<void>(),go=Promise.withResolvers<void>()
  const b=fixture(t,async i=>i.question===ask?'YAZI_PASS':'<bad>',async()=>{start.resolve();await go.promise})
  const optional=b.post(ask)
  await start.promise
  b.advance(10)
  await b.post('我回答了','b')
  go.resolve()
  await optional
  await b.post(ask)
  await b.post('大家觉得明天去哪？')
  b.fail(true)
  await b.post('鸭仔，今天好累')
  assert.deepEqual(b.admin.recentChecks(2,b.now()).map(c=>c.reason),['unknown','filtered','pass','ambient','interrupted'])
})

test('diagnostics persist only fixed labels, time and duration per grant, with a 12-entry and 24-hour window',async t=>{
  const b=fixture(t)
  await b.post('你好','owner',{author:{user_openid:'owner'},group_openid:undefined},'C2C_MESSAGE_CREATE')
  for(let i=0;i<15;i++)await b.post('今天出门散步 '+i,'somebody')
  const rows=b.admin.recentChecks(2,b.now())
  assert.equal(rows.length,12)
  assert.deepEqual(Object.keys(rows[0]),['at','path','reason','ms'])
  assert.doesNotMatch(JSON.stringify(rows),/出门|somebody/)
  assert.equal(b.admin.recentChecks(1,b.now())[0].path,'dm')
  b.restart()
  assert.deepEqual(b.admin.recentChecks(2,b.now()),rows)
  b.advance(86400000)
  assert.equal(b.admin.recentChecks(2,b.now()).length,0)
  await b.post('今天出门散步')
  b.admin.revoke(2)
  assert.equal(b.admin.recentChecks(2,b.now()).length,0)
})

test('a local service error on a directed continuation is acknowledged without exposing the rejected output',async t=>{
  const b=fixture(t,async input=>input.social?'想听听我的想法吗？':'YAZI_PASS')
  await b.post(ask)
  assert.equal(await b.post('你怎么不理我'),'sent')
  assert.doesNotMatch(b.sent.at(-1)!.text,/YAZI_PASS/)
  assert.equal(b.admin.recentChecks(2,b.now())[0].reason,'fallback')
  assert.equal(b.cloud.length,0)
})

test('normal member mode still requires either a fresh exchange or an explicit call for short questions',async t=>{
  const b=fixture(t)
  await b.post('鸭仔你在吗')
  await b.post('鸭仔，讲讲 Cloudflare')
  await b.post('别的事情','b')
  assert.equal(await b.post('最大的竞争对手是谁？'),'ignored')
  await b.post('鸭仔，讲讲微软')
  b.advance(120000)
  assert.equal(await b.post('为什么这么说'),'ignored')
  assert.equal(await b.post('鸭仔，我还是没听懂'),'sent')
  assert.equal(await b.post('那你吃饭了吗？'),'ignored')
})
