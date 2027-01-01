import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatchEvent } from '@tencent-connect/qqbot-nodejs/protocol'
import { combined } from '../src/qq-combined.ts'
import { Directory } from '../src/qq-access.ts'
import { attachment, downloadQQImage, type ImageBytes } from '../src/qq-image.ts'
import { openClawGPT } from '../src/openclaw-gpt.ts'

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const photo={url:'//multimedia.nt.qq.com.cn/download?opaque=fixture',content_type:'image/png',filename:'../../bad'}
function fixture(t:any,fetchImage?:(url:string)=>Promise<ImageBytes>,answer='【GPT】有一只黑色鸭仔'){
  const now=Date.now()
  const access=new Directory(':memory:','bot')
  for(const name of ['owner','visitor','room']){
    const kind=name==='room'?'group':'dm'
    access.redeem(kind,name,access.issue(kind,now),now)
  }
  access.enableGPT(1,20,now)
  access.configure({mode:'auto',group:3,vision:true,search:true},now)
  const downloads:string[]=[],calls:{question:string,image?:ImageBytes}[]=[],sent:any[]=[]
  const hub=combined({app:'bot',path:':memory:',access,clock:()=>now,
    fetchImage:async url=>{
      downloads.push(url)
      if(fetchImage) return fetchImage(url)
      return downloadQQImage(url,async()=>new Response(png))
    },
    gpt:async(question,image)=>{calls.push({question,image});return answer},
    lookup:async()=>{throw Error('no searches for attachments')},
    model:async()=> '本地',
    send:async(to,text)=>{sent.push({...to,text})}})
  t.after(()=>{hub.close();access.close()})
  let n=0
  function post(content='',who='owner',group=false,attachments:any[]=[photo],id=String(++n)){
    const event=dispatchEvent(group?'GROUP_AT_MESSAGE_CREATE':'C2C_MESSAGE_CREATE',{
      id,content,timestamp:new Date(now).toISOString(),attachments,
      ...(group?{group_openid:'room',author:{member_openid:who}}:{author:{user_openid:who}})
    },'bot',console)
    assert.equal(event.action,'message')
    return hub.receive(event.msg.rawEventType,event.msg.raw)
  }
  return {post,access,downloads,calls,sent,now}
}

test('QQ SDK photo-only private message and group caption use actual bytes and separate replies',async t=>{
  const {post,downloads,calls,sent,access}=fixture(t)
  assert.equal(await post(),'sent')
  assert.equal(await post('帮我查一下图中有什么','two',true),'sent')
  assert.deepEqual(downloads,[photo.url,photo.url])
  assert.equal(calls.length,2)
  for(const c of calls){
    assert.deepEqual(c.image,{ext:'png',bytes:png})
    assert.doesNotMatch(c.question,/opaque|qq\.com|bad/)
  }
  assert.match(calls[0].question,/请描述/)
  assert.match(calls[1].question,/图中有什么/)
  assert.deepEqual(sent.map(s=>[s.scope,s.targetId,s.text]),[['c2c','owner','有一只黑色鸭仔'],['group','room','有一只黑色鸭仔']])
  assert.equal(access.policy()?.searches,0)
  assert.equal(await post('那它是什么颜色？','owner',false,[]),'sent')
  assert.match(calls[2].question,/黑色鸭仔/)
  assert.equal(calls[2].image,undefined)
  await post('它是什么颜色？','other',true,[])
  assert.doesNotMatch(calls[3].question,/黑色鸭仔/)
  assert.equal(await post('','owner',false,[photo],'1'),'duplicate')
  assert.equal(downloads.length,2)
})

test('no fetching outside vision grant, on local commands, manual mode, oversized or unsupported files',async t=>{
  const {post,access,downloads,calls,now}=fixture(t)
  assert.equal(await post('','unpaired'),'ignored')
  await post('','visitor')
  await post('本地：看图')
  await post('我的密码')
  await post('','owner',false,[{...photo,size:9000000}])
  await post('','owner',false,[{...photo,content_type:'application/pdf'}])
  await post('','owner',false,[photo,photo])
  access.configure({vision:false},now)
  await post()
  access.configure({vision:true,group:null,mode:'manual'},now)
  await post()
  await post('问GPT 看看','other',true)
  assert.deepEqual(downloads,[])
  assert.deepEqual(calls,[])
  await post('问GPT 看看')
  assert.equal(downloads.length,1)
  assert.equal(calls.length,1)
  assert.deepEqual(attachment(undefined),{})
})

test('revoking permission while retrieving a photo prevents the model call',async t=>{
  const {post,access,calls,now}=fixture(t,async()=>{
    access.configure({vision:false},now)
    return {bytes:png,ext:'png'}
  })
  await post()
  assert.equal(calls.length,0)
  assert.equal(access.policy()?.used,0)
})

test('QQ image downloads require a fixed HTTPS CDN, ignore filenames and enforce byte limits and signatures',async()=>{
  let n=0
  const request:typeof fetch=async(url,init)=>{
    n++
    assert.equal(String(url),'https:'+photo.url)
    assert.equal(init?.redirect,'error')
    assert.equal(init?.credentials,'omit')
    return new Response(png)
  }
  for(const raw of ['https://127.0.0.1','https://gchat.qpic.cn.evil.test/','file:///tmp/photo',
    'https://bad@multimedia.nt.qq.com/','https://multimedia.nt.qq.com:8765/','http://example.com'])
    await assert.rejects(downloadQQImage(raw,request))
  assert.equal(n,0)
  await downloadQQImage('http:'+photo.url,request)
  assert.equal(n,1)
  await assert.rejects(downloadQQImage(photo.url,async()=>new Response('<html>bad</html>')),/静态图片/)
  await assert.rejects(downloadQQImage(photo.url,async()=>new Response(new Uint8Array(8*1024*1024+1))),/8 MB/)
  await assert.rejects(downloadQQImage(photo.url,async()=>new Response(png,{headers:{'content-length':'9000000'}})),/8 MB/)
})

test('an unavailable QQ photo gets a reply without leaking the URL or charging a model call',async t=>{
  const {post,sent,access}=fixture(t,async()=>{throw Error(photo.url)})
  assert.equal(await post(),'sent')
  assert.match(sent[0].text,/下载失败/)
  assert.doesNotMatch(sent[0].text,/opaque/)
  assert.equal(access.policy()?.used,0)
})

test('OpenClaw receives a private, ephemeral image file and removes it on both success and failure',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'yazi-file-test-'))
  t.after(()=>rmSync(folder,{force:true,recursive:true}))
  const exe=join(folder,'stub')
  const log=join(folder,'path')
  writeFileSync(exe,`#!/usr/bin/env node
const fs=require('node:fs')
const args=process.argv.slice(2)
if(args.slice(-2).join(' ')!=='--file picture.png'||!args.includes('--prompt-stdin'))process.exit(2)
if((fs.statSync('.').mode&0o077)||(fs.statSync('picture.png').mode&0o077))process.exit(3)
if(fs.readFileSync('picture.png').toString('hex')!=='${png.toString('hex')}')process.exit(4)
fs.writeFileSync(${JSON.stringify(log)},process.cwd())
if(fs.readFileSync(0,'utf8').includes('FAIL'))process.exit(5)
console.log(JSON.stringify({ok:true,capability:'model.run',transport:'local',provider:'openai',model:'gpt-6.3-astra',outputs:[{text:'识图成功'}]}))
`,{mode:0o700})
  const ask=openClawGPT(exe)
  const image:ImageBytes={bytes:png,ext:'png'}
  assert.equal(await ask('看图',image),'识图成功')
  assert.equal(existsSync(readFileSync(log,'utf8')),false)
  rmSync(log)
  await assert.rejects(ask('FAIL',image))
  assert.equal(existsSync(readFileSync(log,'utf8')),false)
})

test('image answers distinguish self-introductions from ducks in a photo before the next follow-up',async t=>{
  const {post,sent,calls}=fixture(t,undefined,'【GPT】我是小黑鸭。旁边有一只小黑鸭。')
  for(const group of [false,true]){
    const who=group?'cat':'owner'
    await post('这是谁？',who,group)
    assert.equal(sent.at(-1).text,'我叫鸭仔。旁边有一只小黑鸭。')
    await post('那图里还有谁？',who,group,[])
    assert.match(calls.at(-1)!.question,/上一答.*我叫鸭仔。旁边有一只小黑鸭。/)
  }
})
