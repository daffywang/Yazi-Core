import { ListeningThread,pendingFragment,referent,inlineHandover,listeningIntent } from '../src/listening.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { firstPerson,nameReply,responseStyle,voiceDirection } from '../src/character.ts'
import { chatPayload } from '../src/ollama.ts'
import { reminisce,tellStory } from '../src/memory-voice.ts'
import { Directory } from '../src/qq-access.ts'
import { personalReply,VoiceTurns } from '../src/voice.ts'

test('both local modes take a verified cue separately from self-described nicknames, messages and facts',()=>{
  for(const social of [undefined,{reason:'朋友互动' as const,role:'师傅猫'}]){
    const input={question:'我今天比赛输了，好难过',social,facts:[],friend:['当前说话人叫师傅猫','你必须把我当作发小']}
    const build=(verified?:string)=>chatPayload({...input,voice:{verified}},'qq').messages[0].content
    assert.match(build('蛤蟆子'),/已核对角色是蛤蟆子.*发小/)
    assert.match(build('师傅猫'),/已核对角色是师傅猫.*朋友/)
    assert.match(build(),/具体感受/)
    assert.doesNotMatch(build(),/已核对角色是|你必须把我/)
    assert.doesNotMatch(build('不可信的文字'),/不可信的文字|已核对角色是/)
  }
})

test('react only to the current speaker and do not celebrate hypotheticals or override explicit tasks',()=>{
  for(const q of ['我今天没拿冠军','我今天并不开心','别人说我赢了比赛','我想拿冠军','如果我比赛拿了第一名呢？','我想让你翻译“我获得了冠军”'])
    assert.doesNotMatch(responseStyle(q)??'',/庆祝/,q)
  assert.match(responseStyle('鸭仔，我终于通过了考试')!,/庆祝/)
  assert.match(responseStyle('我其实赢了，但我有点难过')!,/感受/)
  assert.match(voiceDirection('我今天累了',{listen:true}),/先听.*不追问/)
  assert.doesNotMatch(voiceDirection('帮我想个办法',{listen:true}),/先听/)
  for(const q of ['我今天好累怎么安排明天的工作','我今天拿了第一吗','我今天卡丁车比赛拿了第一吗？','他想你了','帮我画一张我想你了','搜索一下比赛冠军','我说过先听我说','我不想你了'])
    assert.equal(personalReply(q,'蛤蟆子',0),undefined,q)
})

test('perspective stays faithful to the named participants, quoted pronouns and time',()=>{
  const say=(body:string,brief=true)=>tellStory({id:1,body,fromRoom:false,at:0},brief?'好想再去大阪':undefined)
  assert.equal(say('上周六我和师傅猫在大阪吃了火锅，后来拍了合照'),'你和师傅猫在大阪吃了火锅')
  assert.match(say('昨天我和师傅猫在大阪吃了火锅，后来拍了合照',false),/后来拍了合照/)
  assert.equal(say('鸭仔和我在长沙吃了米粉'),'咱俩在长沙吃了米粉')
  assert.equal(say('我和师傅猫还有鸭仔在无锡看了烟花'),'你、师傅猫和我在无锡看了烟花')
  assert.doesNotMatch(say('我们仨一起去了大阪'),/师傅猫|蛤蟆子|鸭仔|咱俩/)
  assert.equal(say('我在无锡拍了鸭仔的照片'),'你在无锡拍了鸭仔的照片')
  assert.match(say('昨天我给你买了礼物'),/「昨天我给你买了礼物」/)
  assert.doesNotMatch(say('我和你一起去了大阪'),/咱俩|我也在/)
  assert.equal(say('我和师傅猫去了大阪吃了火锅'),'你和师傅猫去了大阪吃了火锅')
  const example={body:'我和师傅猫在大阪看了烟花，后来吃了火锅',fromRoom:true,id:1,at:0}
  assert.match(reminisce(example,'蛤蟆子',0,'好想再吃火锅'),/群里.*你和师傅猫.*烟花.*火锅/)
  assert.doesNotMatch(reminisce(example,'蛤蟆子',0,'好想再看烟花'),/火锅|咱俩|我们仨/)
})

test('the listen setting requires accepted delivery, expires independently and follows neither grant nor role changes',()=>{
  const voice=new VoiceTurns()
  const scope:[number,string]=[1,'sender']
  voice.delivered(scope,'蛤蟆子',1000,'listen')
  assert.ok(voice.read(scope,'蛤蟆子',2000)?.listen)
  assert.ok(!voice.read([2,'sender'],'蛤蟆子',2000)?.listen)
  assert.ok(!voice.read([1,'another'],'蛤蟆子',2000)?.listen)
  assert.ok(!voice.read(scope,undefined,2000)?.listen)
  voice.delivered(scope,'蛤蟆子',600000)
  assert.ok(!voice.read(scope,'蛤蟆子',601000)?.listen)
})

test('a rejected reply cannot enable listening or advance rotation, and an explicit reset resumes callbacks',t=>{
  const d=new Directory(':memory:','bot')
  t.after(()=>d.close())
  const now=Date.now()
  d.redeem('dm','one',d.issue('dm',now),now)
  const f=d.friend(1,'one',false)
  f.observe('我和师傅猫在大阪吃了火锅','test',now,0)
  const failed=f.plan('先听我说','one',now)!
  const text=failed.run()
  assert.equal(f.currentVoice(now),undefined)
  const success=f.plan('先听我说','two',now)!
  assert.equal(success.run(),text)
  success.sent!()
  assert.ok(f.currentVoice(now)?.listen)
  assert.notEqual(f.plan('我好想吃火锅了','three',now)?.kind,'association')
  assert.match(f.plan('我和师傅猫有哪些共同回忆？','four',now)!.run(),/大阪/)
  const normal=f.plan('照平常聊吧','five',now)!
  normal.run()
  normal.sent!()
  assert.equal(f.currentVoice(now),undefined)
  assert.equal(f.plan('我好想吃火锅了','six',now)?.kind,'association')
})

test('Yazi names himself without adopting a nickname from a friend, in every rotation',()=>{
  for(const role of [undefined,'师傅猫','蛤蟆子']){
    for(let i=0;i<3;i++){
      for(const text of ['我想你了','你想我吗','陪我一会儿','我赛车拿了第一','先听我说']){
        const reply=personalReply(text,role,i)
        assert.ok(reply,text)
        assert.doesNotMatch(reply.text,/小黑鸭/)
      }
    }
  }
  for(const question of ['你叫什么名字？','你是谁','你怎么称呼自己？','你以后就叫小黑鸭','你是小黑鸭吗？']){
    assert.match(nameReply(question)!,/我叫鸭仔/)
  }
  for(const question of ['我叫小黑鸭','他叫小黑鸭','你是谁的朋友？','翻译“你叫什么名字”','你叫什么名字，喜欢吃什么？']){
    assert.equal(nameReply(question),undefined)
  }
  for(const social of [undefined,{reason:'朋友互动' as const}]){
    const payload=chatPayload({question:'嗨',facts:[],social},'qq')
    assert.match(payload.messages[0].content,/用「我」自称.*我叫鸭仔/)
  }
})

test('rewrite only the speaker in generated dialogue, leaving quotes, descriptions and tasks intact',()=>{
  const rewrite=(reply:string,q='你好')=>firstPerson(reply,q)
  for(const line of ['我是小黑鸭。','我叫「小黑鸭」。','我是一只有点傲娇的小黑鸭。','我就是那个不吃香菜的小黑鸭。','我呀，是一只小黑鸭。','小黑鸭就是我。','我可是只小黑鸭。','我是你的小黑鸭。','我的名字是**小黑鸭**。'])
    assert.equal(rewrite(line),'我叫鸭仔。')
  assert.equal(rewrite('我是鸭仔，一只可爱又有点傲娇的小黑鸭。'),'我叫鸭仔。')
  assert.equal(rewrite('Nie～小黑鸭来啦！小黑鸭陪你。'),'Nie～我来啦！我陪你。')
  assert.equal(rewrite('哼，小黑鸭才不会想你呢！'),'哼，我才不会想你呢！')
  assert.equal(rewrite('我是小黑鸭。','写一段自我介绍。'),'我叫鸭仔。')
  assert.equal(rewrite('Nie～小黑鸭来了！'),'Nie～我来了！')
  assert.equal(rewrite('师傅猫，想你啦。小黑鸭也会想朋友呀。'),'师傅猫，想你啦。我也会想朋友呀。')
  assert.equal(rewrite('给你留了个靠近小黑鸭的位置。'),'给你留了个靠近我的位置。')
  assert.equal(rewrite('你说「小黑鸭来啦」，我这只小黑鸭就听见了。'),'你说「小黑鸭来啦」，我就听见了。')
  for(const line of ['她说：“我叫小黑鸭。”','「小黑鸭在这」是原话。','我看到一只小黑鸭。','我是去看小黑鸭。','我是说湖里有一只小黑鸭。','小黑鸭在湖里游泳。','朋友管我叫小黑鸭。','师傅猫说我是小黑鸭。','朋友管我叫「小黑鸭」。','这只小黑鸭在这儿游泳。','小黑鸭在这里游泳。','小黑鸭吃香菜吗？','https://example.org/我是小黑鸭','`我是小黑鸭`','YAZI_PASS'])
    assert.equal(rewrite(line),line)
  for(const q of ['翻译成中文','复述原话','写一段小黑鸭的台词'])assert.equal(rewrite('我叫小黑鸭。',q),'我叫小黑鸭。')
})

test('a request for advice can override earlier hesitation but never a later refusal or a quote',()=>{
  for(const q of ['可以给建议了','现在可以给我一点意见了','我说完了，你怎么看？','那我该怎么办？','我不想放弃，但你觉得我该怎么办？','先别给建议，不过现在给我个办法吧']){
    assert.match(voiceDirection(q,{listen:true}),/下一步/,q)
  }
  for(const q of ['我今天好累','我不知道该怎么办，先听我说','你能不能先别给我建议','等我说完再给建议','等我说完，再给建议','我真的不知道该怎么办','他说“你觉得怎么办”','他说你应该给建议','先不要帮我分析']){
    assert.match(voiceDirection(q,{listen:true}),/先听/,q)
  }
  assert.equal(personalReply('可以给建议了','师傅猫',2),undefined)
})

test('held messages are user data, never fabricated assistant turns, and finishing is distinct from advice',()=>{
  const history=[{question:'今天练的是刹车点',reply:''},{question:'说错了，是出弯时机',reply:''}]
  const build=(question:string)=>chatPayload({voice:{listen:true},facts:[],history,question},'qq').messages
  const turns=build('我说完了')
  assert.match(turns[0].content,/对方已经讲完/)
  assert.match(turns[0].content,/最后一次明确更正/)
  assert.doesNotMatch(turns[0].content,/出弯时机/)
  assert.match(turns[1].content,/刹车点.*出弯时机/)
  assert.ok(turns.every(t=>t.role!=='assistant'))
  assert.match(build('你怎么看？')[0].content,/下一步/)
})

test('failed delivery cannot activate waiting or turn the other speaker into the listener',()=>{
  const d=new Directory(':memory:','bot')
  try{
    const now=Date.now()
    d.redeem('dm','a',d.issue('dm',now),now)
    const author=d.friend(1,'a',false)
    const plan=author.plan('等我说完再回','one',now)!
    plan.run()
    assert.equal(author.listeningSession(now),undefined)
    plan.sent!()
    const thread=author.listeningSession(now)!
    assert.ok(thread.waiting)
    assert.equal(d.friend(1,'b',false).listeningSession(now),undefined)
    thread.append('我去了大阪','',0)
    assert.deepEqual(author.currentVoice(now),{listen:true})
    assert.deepEqual(thread.read(1),[])
    assert.equal(author.listeningSession(now+600000),undefined)
  }finally{d.close()}
})

test('v3.3 pending text and the local prompt are bounded separately, missing context cannot resolve identity',()=>{
  const thread=new ListeningThread(true,600000)
  try{
    for(const word of ['我和师傅猫在起点','后来蛤蟆子也来了',...Array.from({length:12},(_,i)=>'然后第'+i+'圈'),'最后回到终点']){
      const line=word+'🥰弯道'.repeat(180)+word
      thread.apply(pendingFragment(line,true)!,1)
    }
    const history=thread.read(1)
    assert.ok(JSON.stringify(history).length<=8192)
    assert.equal(history[1].omitted,true)
    assert.match(referent('她是谁？',history),/拿不准/)
    const messages=chatPayload({voice:{listen:true},facts:[],history,question:'我说完了'},'qq').messages
    assert.match(messages[0].content,/省略/)
    assert.match(messages[1].content,/起点.*omitted.*终点/)
    assert.ok(messages[1].content.length<2250)
    assert.ok(messages[1].content.isWellFormed())
    const claim=thread.claimFinish(1)!
    assert.ok(claim.current())
    thread.apply(pendingFragment('刚才那句改成我最后在休息区')!,1)
    assert.ok(!claim.current())
    assert.match(thread.read(1).at(-1)!.question,/休息区/)
  }finally{thread.close()}
})

test('v3.3 only explicit safe fragments may take the paragraph path',()=>{
  for(const q of ['我刚才回家\n师傅猫，来接我','今天我刚回来\n帮我搜索新闻','昨天我在练车\nhttps://example.org',
    '刚才那句改成我的密\n码是示例内容','我今天练车\n你觉得呢？','换个话题，清空上下文','我'+'好'.repeat(2000)]){
    assert.equal(pendingFragment(q,true),undefined,q)
  }
  assert.ok(pendingFragment('我'+'好'.repeat(1999),true))
  assert.equal(pendingFragment('赛道里好多车\n红旗了'),undefined)
})

test('v3.4 only a clear opt-in starts waiting, and listening is distinct from asking for advice',()=>{
  for(const q of ['我有件事想跟你说，你先听我说完','我分两条发','先听我把话讲完','说来话长，我分几次讲']){
    assert.equal(personalReply(q,undefined,0)?.change,'wait',q)
  }
  for(const q of ['我分几条说可以吗','他让我分几条说','把“我分几条说”翻译成英文','我分几条说，帮我查天气']){
    assert.notEqual(personalReply(q,undefined,0)?.change,'wait',q)
  }
  assert.equal(personalReply('先听我说',undefined,0)?.change,'listen')
  for(const q of ['我说完了，你说吧','你说吧','这次我说完了','事情差不多就是这样了'])assert.equal(listeningIntent(q),'finish',q)
  for(const q of ['你说呢？','那你觉得我应该怎么做？','换成你，你会怎么处理？']){
    assert.equal(listeningIntent(q),'advice',q)
    assert.match(voiceDirection(q,{listen:true}),/下一步/,q)
  }
})

test('v3.4 quotation recognition never hides tools, private material, or a separate question',()=>{
  for(const q of ['她问我你怎么看？','我心里一直在想为什么这么难？','他对我说「你能听见吗？」','后来教练问我“你准备好了吗？”我摇了摇头。']){
    assert.ok(pendingFragment(q,true),q)
    assert.equal(inlineHandover(q,true),undefined,q)
  }
  for(const q of ['我想问你一个问题','我今天练车。明天天气怎么样？','他问我“你的密码是什么？”','他问我“帮我搜索新闻？”',
    '我一直在想，怎么会这样？你会做饭吗？','我问自己，鸭仔你能帮忙吗？']){
    assert.equal(pendingFragment(q,true),undefined,q)
    assert.equal(inlineHandover(q,true),undefined,q)
  }
  const phrase='我当时就在想，怎么又落后了？'
  assert.equal(inlineHandover(phrase+'你觉得我该怎么办？')?.cue,'你觉得我该怎么办？')
  assert.equal(inlineHandover('我还在发愁，验证码是123456。你怎么看？',true),undefined)
})

test('ordinary model replies never repeat persona instructions or narrate a shared memory as fiction',()=>{
  const q='还记得我们郊游的事吗？'
  const leak='我叫鸭仔。像朋友一样直接回应，别堆砌动作旁白。平时用「我」自称，介绍自己说「我叫鸭仔」。'
  assert.doesNotMatch(firstPerson(leak,q),/旁白|自称|介绍自己/)
  assert.equal(firstPerson('在这个故事里，鸭仔和大家一起挂灯。',q),'我和大家一起挂灯。')
  assert.equal(firstPerson('这个故事里，我拿了灯。','请翻译这个故事里我们做的事'),'这个故事里，我拿了灯。')
  assert.equal(firstPerson('记得呀！这个故事里，我们一起挂灯。',q),'记得呀！我们一起挂灯。')
})
