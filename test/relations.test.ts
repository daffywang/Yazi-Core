import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { Directory } from '../src/qq-access.ts'

const day=86400000
function setup(t:TestContext){
  const db=new Directory(':memory:','bot')
  t.after(()=>db.close())
  const now=Date.now()
  db.redeem('dm','owner',db.issue('dm',now),now)
  const f=db.friend(1,'owner',false)
  let i=0
  return {
    add:(s:string,d=0)=>f.observe(s,String(++i),now+d*day,f.revision()),
    plan:(q:string)=>f.plan(q,String(++i),now)!,
    ask:(q:string)=>f.plan(q,String(++i),now)!.run()
  }
}

test('mention, photo subject and unnamed company do not make someone a participant',t=>{
  const {add,ask}=setup(t)
  add('昨天我在无锡看了师傅猫的照片')
  add('我给师傅猫拍了照片')
  add('我们仨在长沙吃了米粉')
  add('今天我和鸭仔在大阪吃了火锅')
  assert.match(ask('我和师傅猫有哪些共同回忆？'),/提到过师傅猫.*没/)
  assert.match(ask('我只是提到过谁？'),/师傅猫/)
  const report=ask('我和谁一起做过什么？')
  assert.match(report,/鸭仔.*火锅/)
  assert.doesNotMatch(report,/照片|师傅猫|米粉/)
  assert.match(ask('我和鸭仔有哪些共同回忆？'),/火锅/)
  assert.doesNotMatch(ask('我们仨有哪些共同回忆？'),/长沙|火锅/)
})

test('changes need distinct evidence across days and only matching experiences qualify',t=>{
  const {add,ask}=setup(t)
  const shift='我和师傅猫的关系有什么变化？'
  add('昨天我和师傅猫在大阪吃了火锅',-20)
  add('昨天我和师傅猫在大阪吃了火锅',-19)
  add('昨天我和鸭仔在杭州跑了步',-16)
  assert.match(ask(shift),/还看不出/)
  assert.match(ask('我和师傅猫经常一起做什么？'),/还看不出/)
  add('师傅猫和我在长沙吃了火锅',-8)
  assert.match(ask(shift),/你和师傅猫在大阪和长沙都吃了火锅/)
  add('我昨天跟师傅猫在无锡拍了合照',-3)
  for(let i=0;i<160;i++)add('今天我和鸭仔在新加坡吃了蛋糕')
  const answer=ask(shift)
  assert.match(answer,/最早.*大阪[\s\S]*最近.*无锡/)
  assert.doesNotMatch(answer,/杭州|新加坡|更亲密|疏远|最喜欢/)
  assert.match(ask('我和师傅猫经常一起做什么？'),/火锅[\s\S]*长沙[\s\S]*大阪/)
  assert.match(ask('我和师傅猫最近一起做了什么？'),/无锡/)
  assert.doesNotMatch(ask('我和师傅猫最近一起做了什么？'),/长沙|大阪/)
})

test('editing, pausing and deleting invalidate prepared relationship replies and evidence',t=>{
  const {add,ask,plan}=setup(t)
  add('我和师傅猫在大阪吃了炸虾串')
  const q='我和师傅猫有哪些共同回忆？'
  const old=plan(q)
  assert.ok(old.valid?.())
  assert.match(ask('更正自动记忆 #1：我和鸭仔在长沙吃了米粉'),/已更正/)
  assert.equal(old.valid?.(),false)
  assert.doesNotMatch(ask(q),/大阪|米粉|提到过/)
  const duck='我和鸭仔有哪些共同回忆？'
  const next=plan(duck)
  assert.match(next.run(),/米粉/)
  ask('暂停自动记忆')
  assert.equal(next.valid?.(),false)
  assert.match(ask(duck),/暂停/)
  ask('开启自动记忆')
  assert.match(ask(duck),/米粉/)
  ask('忘记自动记忆 #1')
  assert.doesNotMatch(ask(duck),/米粉/)
})

test('automatic callbacks filter people before ranking similar activities',t=>{
  const {add,plan}=setup(t)
  add('我和师傅猫在大阪吃了火锅',-80)
  add('昨天我和鸭仔在长沙吃了火锅',-2)
  add('我在杭州吃了火锅，后来拍了师傅猫的照片',-1)
  const turn=plan('我又想和师傅猫去吃火锅了')
  assert.equal(turn.kind,'association')
  assert.match(turn.run(),/大阪/)
  assert.doesNotMatch(turn.run(),/长沙|杭州/)
  assert.equal(plan('我又想和蛤蟆子去吃火锅了')?.kind,undefined)
  assert.equal(plan('我又想和师傅猫还有鸭仔去吃火锅了')?.kind,undefined)
  turn.sent!()
  assert.match(plan('那次在什么地方？').run(),/大阪/)
})

test('names may come before the speaker, but a greeting does not add the duck',t=>{
  const {add,ask,plan}=setup(t)
  add('鸭仔和我在长沙吃了米粉')
  add('鸭仔、我和师傅猫在无锡吃了大闸蟹')
  assert.match(ask('鸭仔和我有哪些共同回忆？'),/米粉/)
  assert.doesNotMatch(ask('我和鸭仔有哪些共同回忆？'),/大闸蟹/)
  add('师傅猫、鸭仔和我在大阪拍了合照')
  assert.match(ask('我和师傅猫还有鸭仔有哪些共同回忆？'),/大阪/)
  assert.doesNotMatch(ask('我和师傅猫还有鸭仔有哪些共同回忆？'),/长沙|无锡/)
  for(const q of ['下周我和师傅猫一起做什么？','我和师傅猫明天一起做什么？','我和师傅猫适合一起做什么？','公司和客户的关系有什么变化？'])
    assert.notEqual(plan(q)?.kind,'recall',q)
})

test('an old reply cannot anchor new follow-ups after the evidence is corrected',t=>{
  const {add,plan,ask}=setup(t)
  add('我和师傅猫在长沙吃了米粉')
  const turn=plan('我和师傅猫有哪些共同回忆？')
  ask('更正自动记忆 #1：我和鸭仔在大阪看了烟花')
  turn.sent!()
  assert.doesNotMatch(ask('那次在哪里？'),/长沙|大阪/)
})
