import { randomBytes } from 'node:crypto'
import { mkdirSync, chmodSync, lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { QQBot } from '@tencent-connect/qqbot-nodejs'
import { qrConnect } from '@tencent-connect/qqbot-connector'
import { session, type Session } from './qq-session.ts'
import { combined } from './qq-combined.ts'
import { qqProfile } from './qq-profile.ts'
import { ready,ollama } from './ollama.ts'

process.umask(0o077)
const dm=process.argv[2]==='--dm'
const both=process.argv[2]==='--both'
if(process.argv.length>(dm||both?3:2)) {
  console.error('用法：node src/qq-live.ts [--dm|--both]')
  process.exit(2)
}

function invite(hub:ReturnType<typeof combined>,kind:'group'|'dm'){
  const code=hub.issue(kind)
  if(kind==='dm'){
    console.log('私聊专用，单人一次，10 分钟内直接发给鸭仔，不要发到群里：')
  }else{
    console.log('群聊专用，10 分钟内在目标群 @鸭仔 后输入：')
  }
  console.log('绑定 '+code)
}

async function main(){
  if(!await ready(qqProfile.model).catch(()=>false)) throw Error('model')
  const dir=join(homedir(),'Library','Application Support','YaziQQ')
  mkdirSync(dir,{recursive:true,mode:0o700})
  if(!lstatSync(dir).isDirectory()) throw Error('directory')
  chmodSync(dir,0o700)
  console.log('请用手机 QQ 扫码，只选择自己的鸭仔机器人。请勿分享二维码或截图。')
  const credentials=await qrConnect()
  if(credentials.length!==1||!credentials[0]?.appId||!credentials[0]?.appSecret) throw Error('selection')
  const {appId,appSecret}=credentials[0]
  const bot=new QQBot({appId,appSecret,transport:"websocket",markdownSupport:false})
  const options={
    app:String(appId),path:join(dir,'groups.sqlite'),model:ollama(fetch,'qq'),
    send:((target,text)=>bot.sendText(target,text)) as Session['send']
  }
  let active:ReturnType<typeof session>|undefined
  let terminal:ReturnType<typeof createInterface>|undefined
  let timer:ReturnType<typeof setTimeout>|undefined
  function stop(){clearTimeout(timer);terminal?.close();bot.stop()}
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  bot.on('ready',()=>{
    if(active) return
    if(both){
      const hub=combined(options)
      active=hub
      console.log('QQ 已连接。群聊和私聊可以分别绑定，先绑定任意一个即可。')
      invite(hub,'dm')
      invite(hub,'group')
      const help='Mac 终端输入 dm 回车可增加私聊，输入 group 可重发未绑定的群码。Ctrl+C 停止。'
      console.log(help)
      terminal=createInterface({input:process.stdin,output:process.stdout})
      terminal.on('SIGINT',stop)
      terminal.on('line',line=>{
        const cmd=line.trim().toLowerCase()
        if(cmd==='dm') invite(hub,'dm')
        else if(cmd==='group'){
          try{invite(hub,'group')}catch{console.log('已绑定一个群。切换群需重新启动。')}
        }else console.log(help)
      })
      return
    }
    const code=randomBytes(6).toString('hex')
    active=session({...options,mode:dm?'dm':'group',code})
    console.log(dm?'QQ 已连接。在鸭仔 QQ 私聊窗口直接发送下一行，不用 @。':
      'QQ 已连接。在测试群中先 @ 鸭仔，再输入下一行。')
    console.log('绑定 '+code)
    console.log('10 分钟内有效。配对前不回答任何问题。')
    timer=setTimeout(()=>{console.error('配对超时，请重新启动。');stop()},600000)
  })
  bot.on('disconnected',e=>console.log(e.willReconnect?'QQ 连接中断，正在重连。':'QQ 连接已断开。'))
  bot.on('resumed',()=>console.log('QQ 连接已恢复。'))
  bot.on('message',async (_ctx,{rawEventType:eventType,raw:data})=>{
    if(!active) return
    try{
      const result=await active.receive(eventType,data)
      if(result==='paired'){
        clearTimeout(timer)
        console.log(eventType==='C2C_MESSAGE_CREATE'?'私聊已绑定。请在同一聊天窗口发送「测试连接」，然后发「你好」。':
          '测试群已绑定。现在可以 @鸭仔 你好。')
      }else if(result==='unknown') console.error('回复状态未知，未重发。')
      else if(result==='sent') console.log('已回复一条消息。')
    }catch{ console.error('消息处理失败，请检查本地数据库及连接。') }
  })
  try{await bot.start()}finally{clearTimeout(timer);terminal?.close();active?.close()}
}
main().catch(e=>{
  console.error(e?.message==='model'?'未检测到本机 '+qqProfile.model+'，请先运行 Mac 启动脚本。':
    '连接失败。请检查网络、QQ 扫码授权、机器人消息接收模式和对应权限，只选择一个机器人。')
  process.exitCode=1
})
