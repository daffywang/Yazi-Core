import { randomBytes } from 'node:crypto'
import { mkdirSync, chmodSync, lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { QQBot } from '@tencent-connect/qqbot-nodejs'
import { qrConnect } from '@tencent-connect/qqbot-connector'
import { session } from './qq-session.ts'
import { qqProfile } from './qq-profile.ts'
import { ready,ollama } from './ollama.ts'

process.umask(0o077)
const dm=process.argv[2]==='--dm'
if(process.argv.length>(dm?3:2)) {
  console.error('用法：node src/qq-live.ts [--dm]')
  process.exit(2)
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
  const bot=new QQBot({appId,appSecret,markdownSupport:false})
  let active:ReturnType<typeof session>|undefined
  let timer:ReturnType<typeof setTimeout>|undefined
  let paired=false
  function stop(){clearTimeout(timer);bot.stop()}
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  bot.on('ready',()=>{
    if(active) return
    const code=randomBytes(6).toString('hex')
    active=session({mode:dm?'dm':'group',app:String(appId),path:join(dir,'groups.sqlite'),code,model:ollama(fetch,'qq'),
      send:(target,text)=>bot.sendText(target,text)})
    console.log(dm?'QQ 已连接。在鸭仔 QQ 私聊窗口直接发送下一行，不用 @。':
      'QQ 已连接。在测试群中先 @ 鸭仔，再输入下一行。')
    console.log('绑定 '+code)
    console.log('10 分钟内有效。配对前不回答任何问题。')
    timer=setTimeout(()=>{if(!paired){console.error('配对超时，请重新启动。');stop()}},600000)
  })
  bot.on('disconnected',e=>console.log(e.willReconnect?'QQ 连接中断，正在重连。':'QQ 连接已断开。'))
  bot.on('resumed',()=>console.log('QQ 连接已恢复。'))
  bot.on('message',async (_ctx,{rawEventType:eventType,raw:data})=>{
    if(!active||eventType!==(dm?'C2C_MESSAGE_CREATE':'GROUP_AT_MESSAGE_CREATE')) return
    try{
      const result=await active.receive(eventType,data)
      if(result==='paired'){
        paired=true
        clearTimeout(timer)
        console.log(dm?'私聊已绑定。请在同一聊天窗口发送「测试连接」，然后发「你好」。按 Ctrl+C 停止。':
          '测试群已绑定。现在可以 @鸭仔 你好。按 Ctrl+C 停止。')
      }else if(result==='unknown') console.error('回复状态未知，未重发。')
      else if(result==='sent') console.log('已回复一条消息。')
    }catch{ console.error('消息处理失败，请检查本地数据库及连接。') }
  })
  try{await bot.start()}finally{clearTimeout(timer);active?.close()}
}
main().catch(e=>{
  console.error(e?.message==='model'?'未检测到本机 '+qqProfile.model+'，请先运行 Mac 启动脚本。':
    '连接失败。请检查网络、QQ 扫码授权、机器人消息接收模式和对应权限，只选择一个机器人。')
  process.exitCode=1
})
