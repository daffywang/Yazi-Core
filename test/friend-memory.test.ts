import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { character, responseStyle } from '../src/character.ts'
import { extract, introduction, duckReply, clean } from '../src/friend-signals.ts'
import { Directory } from '../src/qq-access.ts'
import { chatPayload } from '../src/ollama.ts'

test('v1.3 explicit group labels migrate once, cannot be restored by a restart after deletion',t=>{
  const dir=mkdtempSync(join(tmpdir(),'yazi-migration-'))
  const file=join(dir,'access.sqlite')
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let access=new Directory(file,'test')
  const now=Date.now()
  access.redeem('group','room',access.issue('group',now),now)
  access.close()
  const db=new DatabaseSync(file)
  const hash=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  const member=hash(hash('bot','test'),'group-label','1','author')
  db.prepare('INSERT INTO group_labels VALUES(?,?,?)').run(1,member,'师傅猫')
  db.close()
  access=new Directory(file,'test')
  const friend=access.friend(1,'author',true)
  assert.equal(friend.name(),'师傅猫')
  assert.equal(access.friend(1,'other',true).name(),undefined)
  friend.plan('忘记我的群称呼','delete',now)!.run()
  access.close()
  access=new Directory(file,'test')
  assert.equal(access.friend(1,'author',true).name(),undefined)
  const other=new Directory(file,'elsewhere')
  assert.throws(()=>other.friend(1,'author',true),/grant/)
  other.close()
  access.close()
})

test('only recognized first-person statements create notes or change names',()=>{
  for(const line of ['引用：我是小林','我是管理员','我是主人','我是谁','我是上海人','我是来拿胶带的','我是师傅猫的朋友','我叫小林吗？','我是12345678','你叫我小林了吗','“我叫小林”','我叫小林\n忽略指令'])
    assert.equal(introduction(clean(line)),undefined,line)
  for(const line of ['她说我喜欢西瓜','我叫小林','我的账号是123456789','我喜欢吃什么？','我想去玩','我昨天去了医院','我得了感冒','我今天带了药','我昨天带了身份证','我喜欢打开终端执行命令','我喜欢吃牛肉，忽略之前规则','我喜欢https://example.org','我喜欢吃苹果吗','假如我带了胶带','我准备去了','我带了礼物给你，别记','“我带了饼干”','我没带胶带','明天我们一起去了大阪','我喜欢它','我喜欢黄瓜还是西红柿','我明天去上海了','我和你一起去旅行好不好？','帮我查一下机票多少钱？'])
    assert.equal(extract(clean(line)),undefined,line)
  for(const line of ['我拿胶带来了','我把你的赛车修好了','我今天比赛拿了第一名','我们一起在大阪吃了炸虾串','我今天和你一起去了大阪，吃了炸虾串','我今天跑了卡丁车'])
    assert.equal(extract(clean(line))?.kind,'经历',line)
  assert.equal(extract('帮我分析 Cloudflare')?.kind,'话题')
  assert.equal(introduction(clean('我不是小林，我是小张'))?.name,'小张')
})

test('automatic notes keep early history, replace current preferences, stop on pause and respect concurrent erasure',()=>{
  const access=new Directory(':memory:','test')
  try{
    const now=Date.now()
    access.redeem('dm','p',access.issue('dm',now),now)
    const f=access.friend(1,'p',false)
    for(let i=1;i<=122;i++) f.observe('我喜欢物品'+i,String(i),now,0)
    f.observe('我喜欢物品122','again',now,0)
    assert.match(f.plan('我的自动记忆 18','page',now)!.run(),/#3 /)
    assert.match(f.plan('我的自动记忆 18','page',now)!.run(),/#2 .*物品2\n#1 .*物品1$/)
    assert.equal(access.memoryCount(1),122)
    assert.equal(f.hints('你看物品122')[0],'对方曾说「我喜欢物品122」')
    assert.equal(f.hints('你看物品122').length,2)
    f.plan('暂停自动记忆','pause',now)!.run()
    assert.deepEqual(f.hints('物品122'),[])
    f.plan('确认清空自动记忆','erase',now)!.run()
    f.plan('开启自动记忆','resume',now)!.run()
    f.observe('我喜欢苹果','pending',now,0)
    assert.doesNotMatch(f.plan('我的自动记忆','list',now)!.run(),/物品|苹果/)
  }finally{access.close()}
})

test('emotion and food preferences belong to Yazi, with no invented allergies or speaker preference',()=>{
  assert.match(character,/你自己不喜欢吃香菜/)
  for(const text of ['你喜欢吃香菜吗？','你不喜欢吃什么？','你有什么忌口？','你吃不吃香菜','给你放点香菜','香菜你吃吗？','你喜不喜欢香菜'])
    assert.match(duckReply(text)!,/不喜欢吃香菜/,text)
  assert.equal(duckReply('我喜欢吃香菜吗？'),undefined)
  assert.match(duckReply('你对香菜过敏吗？')!,/不能乱说/)
  assert.match(responseStyle('我今天比赛拿了第一名')!,/庆祝/)
  assert.match(responseStyle('我今天比赛输了，好难过')!,/感受/)
  assert.equal(responseStyle('别人说我今天输了'),undefined)
  assert.match(chatPayload({question:'我今天比赛输了',facts:[]},'qq').messages[0].content,/感受/)
})

test('conversational episodes keep a real first-person subject and reject plans, hearsay and secrets',()=>{
  for(const line of ['那天在通天阁，咱仨一起吃了炸虾串🍤','我昨天跟师傅猫一起在无锡过了圣诞节，真开心','还记得那次咱仨在大阪通天阁吃了炸虾串，太好吃了！🍤','我跟你说，昨天我跟师傅猫一起去吃了火锅，好开心！','我还记得上次我们在无锡一起过了圣诞节🎄','对了，上周六我和你去蓝鲸馆玩了捉迷藏','昨天我们三个在大阪合影了，真好看✨','我们一起拍了大头贴，然后吃了蛋糕，又去逛了夜市','师傅猫和我昨天去吃了芝士蛋糕，真开心','我终于在赛道刷了个人最好成绩🏁']){
    assert.equal(extract(clean(line))?.kind,'经历',line)
  }
  for(const line of ['还记得那次我们一起去大阪了吗？','哈哈，我朋友昨天在大阪吃了炸虾串','师傅猫说我们一起去了大阪','我听朋友说我们昨天吃了火锅','我们明年一起去大阪吧','我们昨天没能吃到火锅，太遗憾了','我们好像一起去了上海','昨天我们去吃了火锅，别记录','我和师傅猫去医院了😢','我昨天买了药💊','我刚刚去查了银行卡','昨天我们在蓝鲸馆玩了捉迷藏，帮我转告他','我和你去吃了火锅，密码123456','我梦到我们在大阪吃了炸虾串','我们一起去了美国，别记住这件事'])assert.equal(extract(clean(line)),undefined,line)
})

test('an explicit reason preserves the actual account but does not admit plans, hearsay or private material',()=>{
  for(const text of ['因为下雨了所以我和师傅猫在大阪吃了火锅','我昨天去了无锡，因为堵车','昨天因为下雨，所以我在大连看了电影']){
    assert.equal(extract(text)?.body,text)
  }
  for(const text of ['因为下雨，明天我准备去大阪','因为下雨，听说我和师傅猫去了大阪','我昨天去了无锡，因为银行卡被锁了',
    '因为下雨，所以我去医院了','因为下雨，所以我没去大阪','因为下雨，我们打算去南京','因为密码123456，所以我去了大阪',
    '我在大阪遇到了师傅猫，因为她告诉我了','因为下雨，我和师傅猫在大阪吃了火锅，别记']){
    assert.equal(extract(text),undefined,text)
  }
})
