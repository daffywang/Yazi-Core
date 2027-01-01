import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { QQBot, MediaFileType } from '@tencent-connect/qqbot-nodejs'
import { dispatchEvent } from '@tencent-connect/qqbot-nodejs/protocol'
import { combined } from '../src/qq-combined.ts'
import { Directory } from '../src/qq-access.ts'
import { artPrompt, drawingRequest, type DrawImage } from '../src/draw.ts'
import { qqPictures } from '../src/qq-online.ts'
import { ArtFailure } from '../src/openclaw-draw.ts'

const png={ext:'png' as const,bytes:Buffer.from('rendered-image')}
const photo={attachments:[{content_type:'image/png',url:'https://gchat.qpic.cn/image',size:100}]}
const sketch='画一张鸭仔在大阪吃炸虾串的插画'

function fixture(t:TestContext,generate:DrawImage=async()=>png){
  const folder=mkdtempSync(join(tmpdir(),'draw-qq-'))
  const file=join(folder,'grants.sqlite')
  const admin=new Directory(file,'bot')
  let now=Date.now(),seq=0
  for(const [kind,id] of [['dm','me'],['dm','friend'],['group','room']] as const)
    admin.redeem(kind,id,admin.issue(kind,now),now)
  admin.enableGPT(1,4,now)
  admin.configure({mode:'auto',group:3,vision:true,unlimited:true},now)
  admin.configure({drawing:true},now)
  admin.setGroupSmart('social',now)
  const logs={images:[] as string[],texts:[] as string[],prompts:[] as string[],chat:[] as string[],downloads:[] as string[],refs:[] as boolean[]}
  let onUpload=()=>{},failUpload=false,unknown=false
  const bot=new QQBot({appId:'bot',appSecret:'fixture'})
  const uploaded=new Map<string,string>()
  bot.uploadMedia=async opts=>{
    assert.equal(opts.fileType,MediaFileType.IMAGE)
    assert.equal(opts.srvSendMsg,false)
    assert.equal(opts.fileName,'yazi.png')
    assert.deepEqual(opts.buffer,png.bytes)
    assert.equal(opts.url,undefined)
    assert.equal(opts.localPath,undefined)
    if(failUpload) throw Error('upload')
    onUpload()
    const id=opts.target.msgId!
    uploaded.set(id,opts.target.targetId)
    return {file_info:'image-'+id,file_uuid:'x',ttl:10}
  }
  bot.mediaApi.sendMediaMessage=async(scope,target,info,creds,options)=>{
    assert.ok(options?.msgId)
    assert.equal(info,'image-'+options.msgId)
    assert.equal(target,uploaded.get(options.msgId))
    assert.equal(creds.appId,'bot')
    if(unknown) throw Error('unknown delivery')
    logs.images.push([scope,target,options.msgId].join('/'))
    return {id:'ok',timestamp:now} as any
  }
  let access=new Directory(file,'bot')
  const launch=()=>combined({access,app:'bot',path:join(folder,'room.sqlite'),clock:()=>now,
    model:async input=>{logs.chat.push(input.question);return '本地'},
    gpt:async input=>{logs.chat.push(input);return 'GPT'},
    send:async(_,line)=>{logs.texts.push(line)},deliver:qqPictures(bot),
    fetchImage:async url=>{logs.downloads.push(url);return png},
    generate:async(...args)=>{logs.prompts.push(args[0]);logs.refs.push(!!args[1]);return generate(...args)}})
  let hub=launch()
  t.after(()=>{hub.close();access.close();admin.close();rmSync(folder,{recursive:true,force:true})})
  function post(content:string,group=false,who='me',extra:Record<string,unknown>={},at=false){
    const event=dispatchEvent(group?at?'GROUP_AT_MESSAGE_CREATE':'GROUP_MESSAGE_CREATE':'C2C_MESSAGE_CREATE',{
      timestamp:new Date(now).toISOString(),id:String(++seq),content,...(group?{group_openid:'room',author:{member_openid:who}}:{author:{user_openid:who}}),...extra
    },'bot',console)
    assert.equal(event.action,'message')
    return hub.receive(event.msg.rawEventType,event.msg.raw)
  }
  return {post,admin,...logs,now:()=>now,advance:(ms:number)=>{now+=ms},onUpload:(action:()=>void)=>{onUpload=action},
    failUpload:()=>{failUpload=true},unknown:()=>{unknown=true},
    restart:()=>{hub.close();access.close();access=new Directory(file,'bot');hub=launch()}}
}

test('explicit drawing commands are distinct from chat, vision, flight changes and pricing questions',()=>{
  for(const s of [sketch,'请帮我画一个红心','鸭仔，画一幅山水画','能帮我生成一张小猫吗？','给我做一张海报','生图：春天','生成一张照片','画图 茶园'])
    assert.ok('brief' in drawingRequest(s,false)!,s)
  for(const s of ['生成图片要多久？','你可以生图吗？','画面很美','画家是谁？','画蛇添足','画图工具哪个好？','如何画图','你会画画吗？','鸭仔可以生成图片回复吗？','这张图片画了什么？','给我写一个画图提示词','不要画一张图','生成一张表格','画图软件有推荐的吗','改成下周三出发','我想知道生成图片的过程','本地：画一张小猫'])
    assert.equal(drawingRequest(s,false),undefined,s)
  for(const s of ['画一张 https://example.org/a','画一张含密码的纸条','画图','画一张'+('树'.repeat(801)),'把这张图改成素描'])
    assert.ok('notice' in drawingRequest(s,false)!,s)
  assert.doesNotMatch(artPrompt('画一张山水画',false),/鸭仔|蛤蟆子|师傅猫/)
  assert.match(artPrompt('画一张你和师傅猫、蛤蟆子的合影',false),/黑色绒毛.*\n.*粉色爱心.*\n.*绿色小青蛙/)
})

test('SDK upload and passive reply preserve original DM, @ and name-call message IDs with no extra text',async t=>{
  const b=fixture(t)
  await b.post(sketch)
  await b.post('鸭仔'+sketch,true,'first')
  await b.post(sketch,true,'second',{},true)
  assert.deepEqual(b.images,['c2c/me/1','group/room/2','group/room/3'])
  assert.deepEqual(b.refs,[false,false,false])
  assert.deepEqual(b.chat,[])
  assert.deepEqual(b.texts,[])
  assert.equal(b.admin.policy(b.now())?.used,3)
  assert.equal(await b.post(sketch,false,'me',{id:'1'}),'duplicate')
  b.restart()
  assert.equal(await b.post(sketch,false,'me',{id:'1'}),'duplicate')
  assert.equal(await b.post('鸭仔'+sketch,true,'first',{id:'2'}),'duplicate')
  assert.equal(b.prompts.length,3)
})

test('only a single attached reference with both permissions is read; a plain picture keeps the vision path',async t=>{
  const b=fixture(t)
  const change='把这张照片改成漫画风格'
  await b.post(change,false,'me',photo)
  await b.post('鸭仔，'+change,true,'a',photo)
  assert.deepEqual(b.refs,[true,true])
  assert.equal(b.downloads.length,2)
  await b.post('',false,'me',photo)
  assert.equal(b.chat.length,1)
  assert.equal(b.images.length,2)
  b.admin.configure({vision:false},b.now())
  await b.post(change,false,'me',photo)
  await b.post(change,true,'a',photo,true)
  assert.equal(b.downloads.length,3)
  assert.match(b.texts.at(-1)!,/未开启图片识别/)
  await b.post(sketch)
  assert.equal(b.images.length,3)
})

test('ambient photos, quotes, unrelated DMs and disabled or unpaired groups never generate or fetch',async t=>{
  const b=fixture(t)
  await b.post(sketch,true,'a',photo)
  await b.post('鸭仔，'+sketch,true,'a',{...photo,message_reference:{}})
  await b.post(sketch,true,'a',{...photo,mentions:[{is_you:false}]},true)
  await b.post(sketch,false,'friend',photo)
  await b.post(sketch,true,'b',{...photo,group_openid:'other'},true)
  b.admin.configure({group:null},b.now())
  b.admin.configure({group:3},b.now())
  await b.post('鸭仔，'+sketch,true,'a',photo)
  b.admin.configure({drawing:false},b.now())
  await b.post(sketch,false,'me',photo)
  assert.equal(b.downloads.length+b.images.length+b.prompts.length+b.chat.length,0)
  assert.equal(b.admin.policy(b.now())?.used,0)
  assert.match(b.texts.at(-1)!,/没开启生图/)
})

test('repeat prompt is scoped to sender and window and never reuses attachments or stored personal facts',async t=>{
  const b=fixture(t)
  await b.post('长期记住：我的昵称是松子')
  await b.post('鸭仔，'+sketch,true,'a')
  assert.equal(await b.post('再画一张，改成夜景',true,'b'),'ignored')
  await b.post('再画一张，改成夜景',true,'a')
  assert.match(b.prompts.at(-1)!,/炸虾串.*\n.*夜景/)
  await b.post('再画一张')
  assert.equal(b.images.length,2)
  await b.post('画一个橙子')
  await b.post('再画一张')
  assert.equal(b.images.length,4)
  assert.doesNotMatch(b.prompts.at(-1)!,/炸虾串|松子|大阪/)
  await b.post('清空上下文')
  await b.post('再画一张')
  assert.equal(b.images.length,4)
  b.advance(120010)
  await b.post('再画一张',true,'a')
  assert.equal(b.images.length,4)
  await b.post('把这张图改成素描',false,'me',photo)
  await b.post('再画一张')
  assert.equal(b.images.length,5)
  assert.equal(b.downloads.length,1)
})

test('revocation, mid-upload pause, expiration and mode changes cancel publication',async t=>{
  for(const change of ['remove','expire','mode','upload','grant']){
    const started=Promise.withResolvers<void>(),finish=Promise.withResolvers<typeof png>()
    const b=fixture(t,async()=>{started.resolve();return finish.promise})
    const job=b.post('鸭仔，'+sketch,true)
    await started.promise
    if(change==='remove') b.admin.configure({drawing:false},b.now())
    if(change==='expire') b.advance(151000)
    if(change==='mode') b.admin.setGroupSmart(false,b.now())
    if(change==='grant') b.admin.revoke(3)
    if(change==='upload') b.onUpload(()=>b.admin.configure({drawing:false},b.now()))
    finish.resolve(png)
    assert.equal(await job,'ignored',change)
    assert.equal(b.images.length+b.texts.length,0)
  }
})

test('slow generation leaves chat responsive and concurrent windows reply to their own message',async t=>{
  const finish=Promise.withResolvers<typeof png>()
  const b=fixture(t,async prompt=>prompt.includes('大阪')?finish.promise:png)
  const art=b.post(sketch)
  await b.post('你好')
  assert.equal(b.texts.at(-1),'本地')
  await b.post('画一张小猫')
  assert.match(b.texts.at(-1)!,/正在画图/)
  await b.post('鸭仔，画一张风景',true)
  finish.resolve(png)
  await art
  assert.deepEqual(b.images,['group/room/4','c2c/me/1'])
})

test('a disabled or limited account cannot be used as a paid fallback; failed and uncertain delivery are not retried',async t=>{
  const b=fixture(t)
  b.admin.enableGPT(1,1,b.now())
  await b.post(sketch)
  assert.match(b.texts.at(-1)!,/没开启生图/)
  b.admin.configure({drawing:true},b.now())
  await b.post(sketch)
  await b.post(sketch)
  assert.equal(b.images.length,1)
  assert.match(b.texts.at(-1)!,/次数/)
  const c=fixture(t,async()=>{throw new ArtFailure('额度不足')})
  await c.post(sketch)
  assert.deepEqual(c.texts,['额度不足'])
  assert.equal(c.prompts.length,1)
  const d=fixture(t)
  d.failUpload()
  await d.post(sketch)
  assert.match(d.texts.at(-1)!,/没有上传到 QQ/)
  const e=fixture(t)
  e.unknown()
  assert.equal(await e.post(sketch),'unknown')
  assert.equal(e.texts.length,0)
  assert.equal(e.prompts.length,1)
})

test('capability status in QQ follows drawing authorization without using an image credit',async t=>{
  const b=fixture(t)
  await b.post('你可以生成图片回复吗？')
  assert.match(b.texts.at(-1)!,/可以呀/)
  b.admin.configure({drawing:false},b.now())
  await b.post('鸭仔，你会画画吗？',true)
  assert.match(b.texts.at(-1)!,/还不能/)
  assert.equal(b.images.length+b.chat.length+b.prompts.length,0)
})
