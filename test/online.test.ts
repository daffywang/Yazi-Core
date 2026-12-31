import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Directory } from '../src/qq-access.ts'
import { combined } from '../src/qq-combined.ts'

const dm='C2C_MESSAGE_CREATE'
const at='GROUP_AT_MESSAGE_CREATE'
let seq=0
function fixture(t:any){
  const folder=mkdtempSync(join(tmpdir(),'yazi-online-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const db=join(folder,'access.sqlite')
  const admin=new Directory(db,'bot')
  t.after(()=>admin.close())
  const sent:string[]=[]
  const now=Date.now()
  const start=(app='bot')=>{
    const access=new Directory(db,app)
    const hub=combined({app,access,clock:()=>now,path:join(folder,'group.sqlite'),
      model:async input=>input.facts.join(',')||'empty',
      send:async (to,text)=>{sent.push(to.scope+'-'+to.targetId+'-'+text)}})
    return {
      ask:(user:string,content:string,group?:string)=>hub.receive(group?at:dm,{
        id:String(++seq),content,timestamp:new Date(now).toISOString(),
        ...(group?{group_openid:group,author:{member_openid:user}}:{author:{user_openid:user}})}),
      close:()=>{hub.close();access.close()}
    }
  }
  return {now,db,admin,start,sent}
}

test('restart restores paired accounts and group but never DM text or another bot',async t=>{
  const {db,admin,start,sent,now}=fixture(t)
  const a=start()
  const code=admin.issue('dm',now)
  const group=admin.issue('group',now)
  assert.equal(await a.ask('test-open-id','绑定 '+code),'paired')
  assert.equal(await a.ask('other','绑定 '+code),'ignored')
  assert.equal(await a.ask('friend','绑定 '+group,'room'),'paired')
  await a.ask('test-open-id','记住：临时标记')
  await a.ask('friend','记住群约定：周一集合','room')
  a.close()
  const b=start()
  assert.equal(await b.ask('test-open-id','问'),'sent')
  assert.equal(sent.at(-1),'c2c-test-open-id-empty')
  assert.equal(await b.ask('other','问'),'ignored')
  assert.equal(await b.ask('friend','问','other'),'ignored')
  assert.equal(await b.ask('friend','问','room'),'sent')
  assert.equal(sent.at(-1),'group-room-周一集合')
  assert.throws(()=>admin.issue('group',now))
  const foreign=start('second-bot')
  assert.equal(await foreign.ask('test-open-id','问'),'ignored')
  foreign.close()
  b.close()
  const bytes=readFileSync(db)
  for(const needle of [code,'test-open-id','临时标记']) assert.equal(bytes.includes(needle),false)
})
test('revoking a live peer blocks subsequent messages, invite types and expiry are enforced',async t=>{
  const {admin,start,now}=fixture(t)
  const bot=start()
  const expired=admin.issue('dm',now-601000)
  assert.equal(await bot.ask('u','绑定 '+expired),'ignored')
  const code=admin.issue('dm',now)
  assert.equal(await bot.ask('u','绑定 '+code,'group'),'ignored')
  assert.equal(await bot.ask('u','绑定 '+code),'paired')
  assert.equal(await bot.ask('u','问'),'sent')
  assert.equal(admin.revoke(admin.list()[0].id),true)
  assert.equal(await bot.ask('u','问'),'ignored')
  bot.close()
})

test('revoking during inference prevents late replies even when another event prunes the peer',async t=>{
  const {admin,sent,now}=fixture(t)
  const started=Promise.withResolvers<void>()
  const answer=Promise.withResolvers<string>()
  const hub=combined({app:'bot',path:':memory:',access:admin,clock:()=>now,
    model:async()=>{started.resolve();return answer.promise},send:async(_,text)=>{sent.push(text)}})
  t.after(()=>hub.close())
  const post=(id:string,content:string)=>hub.receive(dm,{id,content,timestamp:new Date(now).toISOString(),author:{user_openid:'friend'}})
  await post('a','绑定 '+admin.issue('dm',now))
  const pending=post('b','hi')
  await started.promise
  admin.revoke(admin.list()[0].id)
  assert.equal(await post('c','hi'),'ignored')
  answer.resolve('late')
  assert.equal(await pending,'unknown')
  assert.deepEqual(sent,[])
})

test('per-conversation delivery status records unsuccessful sends and resists stale completions',async t=>{
  const {admin,now}=fixture(t)
  admin.redeem('dm','person',admin.issue('dm',now),now)
  const hub=combined({app:'bot',access:admin,clock:()=>now,path:':memory:',
    model:async()=> 'hi',send:async()=>{throw Error('private server details')}})
  t.after(()=>hub.close())
  await hub.receive(dm,{id:'test',content:'hello',timestamp:new Date(now).toISOString(),author:{user_openid:'person'}})
  assert.deepEqual({...admin.delivery(1)},{at:now,state:'unknown'})
  const old=admin.receiving(1,now),latest=admin.receiving(1,now+2)
  admin.delivered(1,latest,'sent')
  admin.delivered(1,old,'failed')
  assert.deepEqual({...admin.delivery(1)},{at:now+2,state:'sent'})
})
