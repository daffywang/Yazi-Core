import test from 'node:test'
import assert from 'node:assert/strict'
import { responseStyle,voiceDirection } from '../src/character.ts'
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
