import { exchange, mirror, prime } from './relay-memory.ts'
import { chooseBook } from './lifetime-store.ts'
import { lifeStats } from './lifetime.ts'
import {policyDigest} from './relay-auth.ts'
import {openRelay,standbyURL,policyChanged,retireRelay,diagnose,inspectRelay} from './qq-relay.ts'
import { warmAlbum,signStandby,cloudCommand,cloudStatus,scheduleCloud,fileAction } from './cloud-mac.ts'
import { problems } from './cloud-memory.ts'
import { timingLine } from './reply-timing.ts'
import { execFileSync, spawn } from 'node:child_process'
import { join } from 'node:path'
import { accessSync,constants,realpathSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { QQBot, MediaFileType } from '@tencent-connect/qqbot-nodejs'
import { qrConnect } from '@tencent-connect/qqbot-connector'
import { ready,ollama } from './ollama.ts'
import { qqProfile } from './qq-profile.ts'
import { binary, openClawGPT } from './openclaw-gpt.ts'
import { publicSearch } from './online-search.ts'
import { ArtFailure, connectArt, openClawArt } from './openclaw-draw.ts'
import { UploadError, type SendPicture } from './qq-draw.ts'
import { characterSheets, cast } from './character-sheets.ts'
import { artPrompt } from './draw.ts'
import { combined } from './qq-combined.ts'
import { paths, reasons } from './reply-reasons.ts'
import { Directory, deliveryLabels, type Kind } from './qq-access.ts'
import { credentials, install, label, loaded, prepare, readState, report, states, storage } from './mac-agent.ts'

import {macAction} from './mac-actions.ts'
const release='鸭仔 v4.6.1'
const command=process.argv[2]
const worker=command==='--worker'
const root=join(import.meta.dirname,'..')
const script='bash scripts/mac-qq.sh '
const db=join(storage,'access.sqlite')
const sheets=characterSheets(storage)
const modelReady=()=>ready(qqProfile.model).catch(()=>false)

// The graphical app may not be running yet at login. Never download a model here.
function openOllama(){
  try{execFileSync('/usr/bin/open',['-g','-a','Ollama'],{stdio:'ignore',timeout:5000})}catch{}
}

// Same two SDK calls as sendImage, with a new authorization check between
// upload and publication. Never omit the triggering QQ message ID.
export function qqPictures(bot:QQBot):SendPicture{
  return async(target,image,valid)=>{
    if(!target.msgId||!valid()) throw Error('expired')
    const upload=await bot.uploadMedia({target,fileType:MediaFileType.IMAGE,
      buffer:image.bytes,fileName:'yazi.'+image.ext,srvSendMsg:false}).catch(()=>{throw new UploadError()})
    if(!upload?.file_info) throw new UploadError()
    if(!valid()) throw Error('expired')
    await bot.mediaApi.sendMediaMessage(target.scope,target.targetId,upload.file_info,bot.getCredentials(),{msgId:target.msgId})
  }
}

export async function serve(bot:QQBot,access:Directory,update:typeof report,model=ollama(fetch,'qq'),generate=openClawArt()){
  const hub=combined({mac:macAction,app:bot.appId,access,model,generate,sheets:sheets.load,deliver:qqPictures(bot),gpt:openClawGPT(),lookup:publicSearch(),path:join(storage,'groups.sqlite'),
    send:(to,answer)=>bot.sendText(to,answer)})
  let state:'online'|'connecting'|'offline'='connecting'
  let generation=0
  const tick=()=>{if(state==='online') void hub.check().catch(()=>{})}
  function set(next:typeof state){
    generation++
    state=next
    update(next)
    tick()
  }
  const stop=()=>bot.stop()
  process.once('SIGTERM',stop)
  process.once('SIGINT',stop)
  bot.on('ready',()=>set('online'))
  bot.on('resumed',()=>set('online'))
  bot.on('disconnected',e=>set(e.willReconnect?'connecting':'offline'))
  bot.on('message',async (_ctx,msg)=>{
    const result=await hub.receive(msg.rawEventType,msg.raw)
    if(result==='sent') tick()
    if(result==='paired'&&msg.replyTarget?.msgId){
      const direct=msg.rawEventType==='C2C_MESSAGE_CREATE'
      await bot.sendText(msg.replyTarget,direct?'Nie～私聊已绑定，以后直接找我就好！':'Nie～群聊已绑定，@ 我就能聊天！')
    }
  })
  let lastOpen=0
  const timer=setInterval(async()=>{
    tick()
    const version=generation
    const available=await modelReady()
    if(version!==generation) return
    if(!available&&Date.now()-lastOpen>=60000){
      lastOpen=Date.now()
      openOllama()
    }
    update(state==='online'&&!available?'model':state)
  },20000)
  timer.unref()
  try{
    set('connecting')
    await bot.start()
  }finally{
    clearInterval(timer)
    process.off('SIGTERM',stop)
    process.off('SIGINT',stop)
    hub.close()
    set('offline')
  }
}

async function run(creds:{appId:string,appSecret:string},access:Directory){
  if(!await modelReady()){
    report('model')
    openOllama()
    for(let i=0;i<15&&!await modelReady();i++) await sleep(1000)
    if(!await modelReady()) throw Error('model')
  }
  // The assertion is effective on AC power only and ends with this worker.
  const power=spawn('/usr/bin/caffeinate',['-s','-w',String(process.pid)],{stdio:'ignore'})
  power.on('error',()=>{})
  power.unref()
  const bot=new QQBot({...creds,markdownSupport:false})
  if(access.relayed()){
    // Outbound QQ REST only. Never open the direct QQ event socket in this mode.
    const hub=combined({mac:macAction,app:creds.appId,access,model:ollama(fetch,'qq'),generate:openClawArt(),sheets:sheets.load,
      deliver:qqPictures(bot),gpt:openClawGPT(),lookup:publicSearch(),path:join(storage,'groups.sqlite'),
      send:(to,answer)=>bot.sendText(to,answer)})
    let closed=false,relay:ReturnType<typeof openRelay>|undefined
    const bridge=mirror(creds,access)
    let lastOpen=0,modelOK=true
    const quit=new AbortController()
    const stop=()=>{closed=true;quit.abort();relay?.close()}
    process.once('SIGTERM',stop)
    process.once('SIGINT',stop)
    const timer=setInterval(async()=>{
      void hub.check().catch(()=>{})
      const ok=await modelReady().catch(()=>false)
      modelOK=ok
      if(!closed&&!ok&&Date.now()-lastOpen>=60000){lastOpen=Date.now();openOllama()}
      if(!closed)relay?.health(ok)
    },20000)
    try{
      let retry=1000,retired=false
      while(!closed){
        if(policyChanged(access,creds.appId)){
          report('policy')
          if(!retired)retired=await retireRelay(creds,access.relayDigest()!)
          await sleep(30000,undefined,{signal:quit.signal}).catch(()=>{})
          continue
        }
        report('connecting')
        try{
          await bridge.connect()
          if(closed)break
          relay=openRelay(creds,access,(type,data)=>hub.receive(type,data),report)
          relay.health(modelOK)
          const connected=await relay.done
          retry=connected?1000:Math.min(30000,retry*2)
        }catch{report('policy');retry=30000}
        if(!closed)await sleep(retry,undefined,{signal:quit.signal}).catch(()=>{})
      }
    }finally{
      clearInterval(timer)
      await bridge.close()
      process.off('SIGTERM',stop)
      process.off('SIGINT',stop)
      hub.close()
      report('offline')
    }
    return
  }
  try{await serve(bot,access,report)}catch{throw Error('offline')}
}

function invite(access:Directory,kind:Kind){
  const code=access.issue(kind)
  console.log(kind==='dm'?'10 分钟内在自己的 QQ 私聊发送下一行，切勿发到群里。':
    '10 分钟内在目标群通过 QQ 菜单 @鸭仔，空格后输入下一行。')
  console.log('绑定 '+code)
}

function queueLine(access:Directory,id:number){
  const now=Date.now()
  const status=access.queueStatus(id,now)
  return status?'  追问排队中 '+status.count+'/2 · 最早一条已等 '+Math.floor((now-status.at)/1000)+' 秒':undefined
}

function showGroup(access:Directory,id:number){
  const roster=access.roster()
  for(const c of roster.list()){
    const dm=roster.linked(c.role)
    console.log('  '+c.alias+' · '+c.role+' · '+(c.member?'发言账号已确认':'发言账号待核对')+
      (dm?' · 已关联私聊 #'+dm:c.member?' · 私聊未关联':''))
  }
  const rule=access.groupRule(id)
  if(!rule?.enabled) return console.log('  仅响应群内 @鸭仔。')
  console.log(rule.enabled===2?'  群成员模式已开启 · 本机 Qwen 判断接话 · 称呼和互动记忆按本群账号保留':
    '  群聊智能接话已开启 · @、喊鸭仔、同一成员 2 分钟内追问')
  if(rule.enabled===2)console.log('  回复时可排两条追问 · 每答完一条就腾出一个位置')
  console.log(rule.observed?'  最近收到普通群消息 '+new Date(rule.observed).toLocaleString():
    '  尚未检测到普通群消息。请群主在手机 QQ 检查鸭仔是否可接收全部群消息。')
}

function showGPT(access:Directory){
  const policy=access.policy()
  if(!policy) return console.log('QQ 的 GPT 调用已关闭。')
  const mode=policy.mode==='auto'?'自动模式':'手动模式'
  const dms=access.list().filter(g=>g.kind==='dm'&&access.policyFor(g.id)?.id===g.id).map(g=>'#'+g.id).join('、')
  const scope=policy.groupId?'GPT 私聊 '+dms+' + 群聊 #'+policy.groupId:'GPT 仅私聊 #'+policy.id
  const usage=(n:number)=>'过去 24 小时已用 '+n+(policy.unlimited?' 次 · 本地不限次':'/'+policy.cap+' 次')
  console.log(scope+' · '+mode+' · '+usage(policy.used))
  console.log(policy.vision?'图片识别已开启 · 触发识图的图片会发送给 OpenAI。':'图片识别已关闭。')
  const artScope='私聊 '+dms+(policy.drawing===2&&policy.groupId?' + 群聊 #'+policy.groupId:'')
  console.log(policy.drawing?'图片生成已开启 · '+artScope+' · Codex OAuth · 以实际出图为准。':'图片生成已关闭。')
  console.log(sheets.status())
  const info=access.personal.stats(policy.id)
  if(policy.search) console.log('公开网页阅读已开启 · 可以直接发送公开 HTTPS 链接。')
  console.log('仅回复来信 · 本人订阅 '+info.count+' 个 · 未查阅结果 '+info.unread+' 条'+(policy.search?'':' · 已暂停'))
  console.log(policy.search?'联网搜索已开启 · '+usage(policy.searches):'联网搜索已关闭。')
}

function chooseCast(reason:string){
  console.log(errors[reason]??'未能自动导入三视图。')
  console.log('请在弹窗中选择下载的 ZIP。若已解压，请打开文件夹选择其中的 yazi.png。')
  try{
    const script='try\nset f to choose file with prompt "选择三视图 ZIP，或解压后的 yazi.png"\nreturn POSIX path of f\non error number -128\nreturn ""\nend try'
    return execFileSync('/usr/bin/osascript',['-e',script],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trimEnd()
  }catch{throw Error('cast picker')}
}

async function main(){
  if(process.platform!=='darwin') throw Error('platform')
  process.umask(0o077)
  prepare()
  if(command==='--standby-status'){
    const res=await fetch(standbyURL+'/health',{redirect:'error',signal:AbortSignal.timeout(10000)})
    if(!res.ok) throw Error('standby-status')
    const state=await res.json()
    if(state.service!=='yazi-qq-standby') throw Error('standby-status')
    console.log('QQ 备用服务 v'+(state.release??state.version)+' · '+(state.configured?'已绑定 QQ 凭据':'未配置 QQ 回调凭据'))
    if(!state.automatic){
      if(process.env.YAZI_DRILL)process.exitCode=1
      console.log(state.configured?'使用手动模式，请在 QQ 验证回调和回复。':'尚未启用自动接管。Mac 直连不受影响。')
      return
    }
  }
  if(command==='--cast-install'){
    sheets.install(process.argv[3],process.stdin.isTTY?chooseCast:undefined)
    console.log(sheets.status())
    console.log('生图时会向 OpenAI 发送出场角色的三视图。安装不调用模型，不改变原有生图授权。')
    return
  }
  if(command==='--cast-off'){
    sheets.remove()
    console.log('已关闭自动参考并删除安装副本，下载文件和生图授权保留。')
    return
  }
  if(worker) report('starting')
  const setup=command==='--online'||command==='--relink'||command==='--handoff-on'
  const running=!worker&&loaded()
  if(running&&(command==='--forget'||command==='--relink')) throw Error('running')
  if(command==='--status'||command==='--why'||(setup&&running))
    console.log(running?'后台已加载 · '+states[readState()]:'后台未运行。用 '+script+'--online 启动。以下为已保存的配置和历史记录。')
  if(!running&&command?.startsWith('--invite-')) throw Error('stopped')
  const {Entry}=await import('@napi-rs/keyring').catch(()=>{throw Error('module')})
  const store=new Entry(label,'qq-bot')
  const scan=async()=>{
    console.log('请用手机 QQ 扫码，只选自己的鸭仔。机器人凭据将存入本机登录钥匙串，请勿分享截图。')
    return qrConnect().catch(()=>{throw Error('selection')})
  }
  const {creds,first}=await credentials(store,setup&&!running?scan:undefined,command==='--relink')
    .catch(e=>{
      if(['selection','unlinked','wrong bot'].includes(e.message)) throw e
      throw Error('keychain')
    })
  const access=new Directory(db,creds.appId)
  const retireOld=async()=>{
    const digest=access.relayDigest()
    if(!digest)return
    const ok=await retireRelay(creds,digest)
    if(!ok)throw Error('standby-status')
    console.log('已停用旧接管配置并清空云端值班记忆和短期对话。')
  }
  try{
    const memoryKeys=new Entry(label,'memory-v2-'+creds.appId)
    if(['--friend-web','--life-web','--handoff-prime','--handoff-on'].includes(command)){
      try{await warmAlbum(access.cloud,memoryKeys)}catch{
        if(command.startsWith('--handoff-'))throw Error('cloud:cloud-album')
        console.log('完整相册暂时无法读取，当前使用本机常驻记忆。')
      }
    }
    if(command==='--life-install'||command==='--life-replace'){
      const book=chooseBook(process.argv[3])
      const state=access.installLife(book,command==='--life-replace')
      console.log(state==='unchanged'?'相同档案已安装，未重复写入。':'本机私有档案已安装。',book.rows.length+' 条 · '+lifeStats(book.rows).scenes+' 段经历与故事 · 不发到群里。')
      return
    }
    if(command==='--life-remove'){
      access.life(true)
      console.log('已移除当前关联的本机历史档案。原始文件与自动记忆保留。')
      return
    }
    if(command==='--circle-on'){
      access.enableCircle()
      console.log('已开启跨入口认人。师傅猫可私聊发「我是师傅猫」，由原群账号签发令牌，再回本人私聊认证。')
      return
    }
    if(command==='--mac-off'){
      access.disableMac()
      console.log('Mac 控制已停用，未使用的控制令牌已作废。')
      return
    }
    if(command==='--mac-on'){
      if(!access.circle())throw Error('handoff-link')
      const {readMacCode}=await import('./entrance.ts')
      if(!access.enableMac(await readMacCode()))throw Error('mac-confirm')
      console.log('已授权本人 QQ 私聊控制这台 Mac，8 小时有效。发「Mac 帮助」查看操作。随时可运行 '+script+'--mac-off')
      return
    }
    if(command==='--friend-web'||command==='--life-web'){
      if(!access.circle())throw Error('handoff-link')
      const manage=command==='--life-web'
      const {enterWeb}=await import('./entrance.ts')
      const session=await enterWeb(token=>access.redeemWeb(token,manage))
      if(!session){console.log('网页认证已结束。');return}
      const current=()=>{
        const person=access.webBook(session)
        if(!person)return
        return manage?access.life():person
      }
      const book=current()
      if(!book)throw Error('life-none')
      const {openBook}=await import('./lifetime-web.ts')
      await openBook(book,()=>current()?.key,sheets.load,ollama(fetch,'qq'),access.webMemory(book.key,manage?undefined:session))
      return
    }
    if(command==='--why'){
      console.log(release,'· 本机最近 24 小时 · 每个窗口最多 12 条 · 按接收时间从新到旧 · 不记录正文和发言人')
      for(const g of access.list()){
        const line=running&&queueLine(access,g.id)
        const entries=access.recentChecks(g.id,Date.now())
        const last=access.delivery(g.id)
        const pending=last?.state==='pending'&&Date.now()-last.at<86400000
        console.log('#'+g.id,g.kind==='dm'?'私聊':'群聊',entries.length||pending||line?'':'暂无记录')
        if(line)console.log(line)
        if(pending)console.log(' ',new Date(last.at).toLocaleString(),'最近请求尚无发送结果 · 已过',
          Math.max(0,Math.floor((Date.now()-last.at)/1000)),'秒')
        for(const e of entries)console.log(' ',new Date(e.at).toLocaleString(),paths[e.path],'·',reasons[e.reason],'·',e.ms+' ms')
      }
      console.log('等处理结束后再查。若没有对应记录，用 --status 检查连接、配对和群消息权限。自动接管另查 --standby-status。')
      return
    }
    if(command==='--standby-status'){
      const phase=process.env.YAZI_DRILL
      if(phase){
        const {drill}=await import('./qq-relay.ts')
        if(!access.relayed()||policyChanged(access,creds.appId))throw Error('handoff-identity')
        const report=await drill(phase,()=>inspectRelay(creds,access))
        console.log(report.line)
        if(!report.ok)process.exitCode=1
      }else for(const line of await diagnose(creds,access))console.log(line)
      return
    }
    if(command==='--handoff-prime'){
      if(!process.stdin.isTTY)throw Error('standby-config')
      await prime(creds,access)
      console.log('已预先同步授权范围内的值班记忆，当前接收方式保持不变。')
      return
    }
    if(command==='--handoff-prepare'){
      if(!process.stdin.isTTY)throw Error('standby-config')
      const {provision}=await import('./handoff-setup.ts')
      const keys=new Entry(label,'memory-v2-'+creds.appId)
      const url=await provision(access,creds,undefined,fetch,body=>signStandby(keys,access.cloud,body))
      if(!url){
        console.log('云端配置与本机一致，已验证回调。')
        return
      }
      const pending=new Entry(label,'standby-url-'+creds.appId)
      pending.setPassword(url)
      execFileSync('/usr/bin/pbcopy',[],{input:url,stdio:['pipe','ignore','ignore']})
      console.log('已核对备用服务和机器人配置。回调地址已复制到剪贴板。只粘贴到 QQ 机器人管理后台。')
      return
    }
    if(command==='--handoff-url'){
      if(!process.stdin.isTTY)throw Error('standby-config')
      const url=new Entry(label,'standby-url-'+creds.appId).getPassword()
      if(!url?.startsWith(standbyURL+'/qq/'))throw Error('handoff')
      execFileSync('/usr/bin/pbcopy',[],{input:url,stdio:['pipe','ignore','ignore']})
      console.log('上次配置的回调地址已复制到剪贴板。')
      return
    }
    if(command==='--handoff-off'){
      if(running)throw Error('running')
      if(access.relayed())await retireOld()
      access.setRelay()
      console.log('已选择本机直连。确认 QQ 回调已关闭，再用 --online 启动。')
      return
    }
    if(command==='--handoff-on'){
      if(running)throw Error('running')
      const digest=policyDigest(access.standbyPolicy(creds.appId))
      const probe=openRelay(creds,access,async()=>{},()=>{},undefined,true)
      if(!await probe.done)throw Error('handoff')
      if(digest!==policyDigest(access.standbyPolicy(creds.appId)))throw Error('handoff')
      const state=await inspectRelay(creds,access)
      if(!state.callback||state.revoked)throw Error('handoff')
      access.setRelay(digest)
      if(state.memory){
        access.markRelay(true)
        await exchange(creds,access,fetch,true)
        console.log('备用服务已同步可用记忆。云端新记忆将在连接后回写。')
      }
    }
    if(command==='--standby-config'||command==='--handoff-config'){
      if(running) throw Error('running')
      if(!process.stdin.isTTY) throw Error('standby-config')
      const policy={...access.standbyPolicy(creds.appId),auto:command==='--handoff-config',memory:command==='--handoff-config'}
      execFileSync('/usr/bin/pbcopy',[],{input:JSON.stringify(policy),stdio:['pipe','ignore','ignore']})
      console.log('仅供 Cloudflare 的 YAZI_ROOMS 密文变量使用。配置已复制，含授权私聊及 '+(policy.group?.members.length??0)+' 位已核对群友。')
      console.log('在备用 Worker 单独配置 QQ_APP_SECRET。不要把密钥、配置或回调地址发到聊天。')
      console.log('QQ 回调地址 '+standbyURL+'/qq/'+policy.route)
      console.log(policy.auto?'回调验证通过后运行 --handoff-on。云端值班将启用 Workers AI，另存加密可检索副本，供已核对身份回忆。':
        '启用后，文字问答可使用 Workers AI。切回 Mac 前先停用回调并移除备用服务密钥。')
      return
    }
    if(worker){
      const stop=scheduleCloud(access.cloud,memoryKeys)
      try{return await run(creds,access)}finally{await stop()}
    }
    if(command==='--cloud-restore-file'&&access.relayed())throw Error('cloud:occupied')
    if(command?.startsWith('--cloud-')) return await cloudCommand(command,access.cloud,memoryKeys,running,process.argv[3])
    if(command==='--forget'){
      await retireOld()
      if(access.cloud.state()?.at) console.log('仅清除本机配对。已停止云同步，已有加密快照和恢复密钥保留。')
      access.cloud.disable()
      access.clear()
      sheets.remove()
      store.deleteCredential()
      console.log('已清除本机 QQ 授权、配对和未用邀请码。群约定仍保留。')
      return
    }
    if(command==='--group-friends'||command==='--group-confirm'||command==='--group-friends-clear'){
      const roster=access.roster()
      if(command==='--group-friends'){
        roster.setup(process.argv[3],process.argv[4])
        if(roster.list().some(c=>!c.member)){
          console.log('请两位从各自账号在群里发「鸭仔，我是师傅猫」和「鸭仔，我是蛤蟆子」。')
          console.log('点开两位发言人的资料核对 QQ 号。15 分钟内在 Mac 输入 '+script+'--group-confirm 师傅猫核对号 蛤蟆子核对号。已确认的一位用 - 占位。')
        }
      }else if(command==='--group-confirm'){
        roster.confirm(process.argv[3],process.argv[4])
      }else{
        roster.clear()
        console.log('已移除本群预设昵称和账号关联，个人自称和互动记录仍保留。')
      }
      showGroup(access,access.list().find(g=>g.kind==='group')!.id)
      return
    }
    if(command==='--group-smart'||command==='--group-at'||command==='--group-social'){
      access.setGroupSmart(command==='--group-social'?'social':command==='--group-smart')
      const group=access.list().find(g=>g.kind==='group')!
      showGroup(access,group.id)
      if(command==='--group-social') console.log('请告知群成员。自我介绍和部分互动会按人保存在本机。说「鸭仔，暂停自动记忆」可停用。部分未点名的短消息会交给本机模型判断。群聊接话不查网、不发给 GPT。点名和已有问答的追问仍沿用原有权限。')
      if(command==='--group-smart') console.log('请告知群成员。只有被选中回复的消息才按当前设置调用模型或搜索。')
      return
    }
    if(command==='--gpt-on'){
      const id=Number(process.argv[3]),cap=Number(process.argv[4])
      try{accessSync(binary,constants.X_OK)}catch{throw Error('missing claw')}
      access.enableGPT(id,cap)
      console.log('仅私聊 #'+id+' 开启 GPT。每 24 小时最多 '+cap+' 次。群聊 GPT、搜索、图片识别和生图已关闭。')
      console.log('当前为手动模式。发「问GPT 你的问题」，或用 '+script+'--gpt-auto 开启自动调用。')
      return
    }
    if(command==='--gpt-auto'||command==='--gpt-manual'){
      const auto=command==='--gpt-auto'
      if(auto) try{accessSync(binary,constants.X_OK)}catch{throw Error('missing claw')}
      access.setGPTMode(auto?'auto':'manual')
      showGPT(access)
      console.log(auto?'提问会自动发给 OpenAI，追问可附带近期 GPT 上文。发「本地：问题」可只在本机回答。':'仅明确使用「问GPT」等前缀才会调用云端。')
      return
    }
    if(command==='--gpt-group'||command==='--gpt-ungroup'){
      const group=command==='--gpt-group'?Number(process.argv[3]):null
      access.configure({group})
      if(group) console.log('该群所有成员 @ 鸭仔可触发同一模型，共用额度。每位成员的追问独立，群回复公开可见。')
      showGPT(access)
      return
    }
    if(command==='--unlimited'||command==='--limited'){
      access.configure({unlimited:command==='--unlimited'})
      showGPT(access)
      if(command==='--unlimited') console.log('已取消本机的 GPT 和搜索次数上限，授权群成员也可消耗账号额度。服务商限制仍生效。')
      return
    }
    if(command==='--draw-on'||command==='--draw-off'||command==='--draw-test'){
      const policy=access.policy()
      if(!policy) throw Error('no gpt policy')
      if(command==='--draw-test'){
        if(!policy.drawing) throw Error('draw disabled')
        const refs=sheets.load(cast)
        const scene=refs.length?'画一张鸭仔和蛤蟆子偷偷吃火锅，被师傅猫发现的四格漫画。':'一只原创黑色绒毛鸭仔，手捧小花，浅蓝背景。'
        console.log('生图自测 · '+(refs.length?'三位角色合成一张参考图 · 火锅四格漫画':'无角色包 · 鸭仔单人图')+'。会占用一次生图用量，不会发到 QQ。')
        try{
          const picture=await openClawArt()(artPrompt(scene,false,refs.length?cast:[]),undefined,AbortSignal.timeout(220000),refs)
          console.log('生图自测通过 · '+picture.ext+' · '+picture.bytes.length+' 字节 · 临时图片已清理。')
        }catch(error){
          if(error instanceof ArtFailure) console.error(error.message)
          throw Error('draw test')
        }
        return
      }
      if(command==='--draw-on'){
        try{accessSync(binary,constants.X_OK)}catch{throw Error('missing claw')}
        console.log('请用自己的 ChatGPT 账号完成 OpenClaw 的 Codex OAuth 登录，授权码和链接不要发给别人。')
        console.log('启用范围为现有 GPT 私聊和已授权的群。该群所有成员的画图请求都可能消耗你的额度。')
        connectArt()
        if(access.policy()?.version!==policy.version) throw Error('draw changed')
      }
      access.configure({drawing:command==='--draw-on'})
      showGPT(access)
      return
    }
    if(command==='--vision-on'||command==='--vision-off'){
      access.configure({vision:command==='--vision-on'})
      showGPT(access)
      return
    }
    if(command==='--search-on'||command==='--search-off'){
      access.configure({search:command==='--search-on'})
      if(command==='--search-on') console.log('已授权会话查网页时发送当前查询或公开网页地址给 Parallel，查机票时仅发送行程条件给 Kiwi.com。')
      showGPT(access)
      return
    }
    if(command==='--gpt-off'){
      access.disableGPT()
      console.log('已关闭 QQ 的 GPT 调用。配对和本地聊天不受影响。')
      return
    }
    if(command==='--revoke'){
      const id=Number(process.argv[3])
      if(!Number.isSafeInteger(id)||id<=0||!access.revoke(id)) throw Error('grant')
      console.log('已撤销授权 #'+id+'。')
      return
    }
    if(command==='--invite-dm'||command==='--invite-group'){
      invite(access,command==='--invite-dm'?'dm':'group')
      return
    }
    if(setup&&!running){
      install(root,qqProfile.model)
      console.log('已启用登录后自动运行。正在等待 QQ 连接…')
      for(let i=0;i<30&&readState()!=='online';i++) await sleep(500)
      console.log(states[readState()]+'。可关闭终端。用 '+script+'--status 查看状态。')
    }
    console.log(release,'·',access.relayed()?'QQ 自动接管 · 单一回调入口 · Mac 优先，离线时云端文字回复':'QQ 本机直连 · 自动接管未开启')
    const grants=access.list()
    for(const g of grants){
      console.log('#'+g.id,g.kind==='dm'?'私聊':'群聊',new Date(g.created).toLocaleString())
      if(g.kind==='group'){
        showGroup(access,g.id)
        const line=running&&queueLine(access,g.id)
        if(line)console.log(line)
      }
      const summary=access.memorySummary(g.id)
      console.log('  自动记忆 · 已保存',summary.total,'条 · 本机长期保存 · 不限条数')
      console.log('  经历 '+summary.events+' · 偏好 '+summary.preferences+' · 话题 '+summary.topics+
        (summary.latest?' · 最近保存 '+new Date(summary.latest).toLocaleString():' · 可发「我的记忆状态」检查个人开关'))
      const last=access.delivery(g.id)
      if(last) console.log('  最近收到',new Date(last.at).toLocaleString(),deliveryLabels[last.state])
      const latest=access.recentChecks(g.id,Date.now())[0]
      if(latest)console.log('  最近判断',new Date(latest.at).toLocaleString(),paths[latest.path],'·',reasons[latest.reason],'· 详情 --why')
      const timing=access.timing(g.id)
      if(timing) console.log(timingLine(timing))
      for(const line of access.modelSummary(g.id)) console.log('  近 24 小时 · '+line)
    }
    cloudStatus(access.cloud)
    const device=access.macState()
    console.log(device?'Mac 控制 · 仅本人私聊 #'+device.dm+' · 有效至 '+new Date(device.until).toLocaleString():'Mac 控制 · 关闭')
    if(access.circle())console.log('同一只鸭仔 · 已开启跨入口认人 · 按本人账号关联私聊、群聊和网页')
    if(access.relayed()){
      const sync=access.relayState()
      console.log('跨渠道记忆 · '+(!sync?'未开启或等待连接':sync.failed?'同步异常，正在重试':Date.now()-Number(sync.at)>180000?'超过三分钟没有同步，请检查连接':'最近同步成功')+(sync?' · '+new Date(Number(sync.at)).toLocaleString():''))
    }
    const archive=access.life()
    if(archive&&access.cloud.albumStatus()?.resident){
      console.log('私有相册 · '+access.cloud.albumStatus()!.total+' 条 · 联网加载到进程内存，离线启动只读常驻记录')
    }else if(archive){
      const s=lifeStats(archive.rows)
      console.log('私有相册 · '+s.total+' 条 · '+s.scenes+' 段经历与故事 · 完整相册仅本人私聊和本机网页可读，单条经历可授权群聊回忆')
    }else console.log('私有相册 · 未启用或已暂停。')
    console.log('聊天语气 · 按已核对身份调整 · 可说「先听我说」或「照平常聊吧」')
    console.log('共同经历 · 本机按同行人查找 · 可问「我和师傅猫有哪些共同回忆？」')
    console.log('倾听 · 发「我分几条说」或「等我说完再回」。最后一段可以直接接「大概就是这样」或「你怎么看？」。')
    console.log('回忆 · 可问「今天的记忆小结」「我的关系图谱」「查相似回忆 海洋馆」「我哪次很开心？」。按美西记录日整理。')
    console.log('经历 · 可追问「那后来呢」「她当时怎么说的」。自动记忆开启时可合并连续经历，分段讲述时发「这次别记」可跳过。')
    console.log('自动记忆按窗口和发言人区分。发「我的自动记忆」翻页，发「查回忆 大阪」搜索。')
    showGPT(access)
    if(first){
      if(!grants.some(g=>g.kind==='dm')) invite(access,'dm')
      if(!grants.some(g=>g.kind==='group')) invite(access,'group')
    }else if(!grants.length){
      console.log('尚无配对。使用 '+script+'--invite-dm 或 --invite-group 生成一次性配对码。')
    }else console.log('以上配对无需重新绑定。')
  }finally{
    if(!worker&&!fileAction(command)&&command!=='--status'&&command!=='--why'&&command!=='--standby-status'&&command!=='--handoff-config'&&policyChanged(access,creds.appId))await retireOld()
    access.close()
  }
}

const errors:Record<string,string>={
  tiered:problems.tiered,
  'life-file':'下载目录未找到档案。请在 --life-install 后给出 ZIP、JSONL 或鸭仔离线网页的完整路径。',
  'mac-confirm':'控制令牌无效或已过期，请在本人私聊生成新令牌并在 Mac 终端输入。',
  'life-link':'请先核对蛤蟆子的群身份，完成本人私聊关联。未导入历史记忆。',
  'life-replace':'已有不同档案，未覆盖。核对文件后可用 --life-replace 加文件路径整体替换。',
  'life-conflict':'候选档案或替代关系存在冲突。请指定单个已核对的文件。未写入。',
  'life-invalid':'档案格式或内容校验未通过，未写入。',
  'life-empty':'没有明确确认为私有且允许导入的条目。',
  'life-none':'未找到当前可用的私有相册，请检查身份关联、自动记忆开关及导入情况。',
  handoff:'自动接管未连通。请确认已配置最新授权、同一 QQ 机器人密钥且平台回调验证已通过。未启动直连。',
  'standby-config':'请先停止 QQ 后台，在本机交互式终端中操作。',
  'handoff-identity':'本机和云端的授权或时钟不一致，请检查系统时间及接管配置。',
  'handoff-link':'需要已核对的群成员及关联私聊。请先检查 --status。',
  'cf-setup':'未能确认配置。请核对账户 ID、Workers Scripts 编辑权限和备用服务所属账户。不要分享令牌。',
  'pair-key':'设备授权未通过。请检查本机时间、钥匙串和原云备份设备身份。不要重建密钥。',
  'pair-setup':'未能核实设备绑定。请再运行 --handoff-prepare 核对。不要重置密钥。',
  'handoff-exists':'已有未验证的接管配置。请用 --handoff-url 取回上次的地址，在 QQ 平台完成验证。',
  'standby-data':'跨渠道数据未通过校验或超过 8 MiB，未确认的回写会保留。请检查 --standby-status。',
  'standby-identity':'身份映射已改变，跨渠道同步已停止。',
  'standby-status':'云端备用服务暂时无法核验。',
  'cast missing':'没有找到角色包。请先下载 Yazi-Cast-v1.7.zip，或在 --cast-install 后指定文件的完整路径。',
  'cast permission':'终端无法读取角色包。请检查下载目录的访问权限，或选择你能读取的副本。',
  'cast source':'未通过三视图校验。请使用下载完整的原版 ZIP，或双击解压后选择其中的 yazi.png。',
  'cast picker':'无法打开文件选择窗口。请在 --cast-install 后加一个空格，把 ZIP 拖进终端再回车。',
  'cast cancelled':'已取消选择，原有角色设置未变。',
  'cast file':'三视图校验失败，请用原版角色包重新执行 --cast-install。',
  'draw cli':'当前 OpenClaw 缺少所需的 infer image generate 选项，请检查版本。没有开启新的生图授权。',
  'draw login':'生图登录或账户选择未成功。请核对 OpenClaw 的 OpenAI Codex OAuth 支持，原有文字聊天设置未更改。',
  'draw changed':'登录期间授权已变更，请核对 --status 后重试。',
  'draw disabled':'请先用 --draw-on 开启图片生成。',
  'draw test':'生图自测没有通过，未自动重试。',
  aliases:'请按师傅猫、蛤蟆子的顺序填写两个不同的简短昵称，不能输入 QQ 号。',
  'aliases exist':'群友档案已经存在。请先核对 --status。确需重新配对可用 --group-friends-clear 移除两位的关联。',
  ticket:'未确认。请核对两条消息的发言人、核对号和顺序，过期后重新自我介绍。已经确认的一位用 - 占位。',
  platform:'请在 Mac 上运行。',running:'后台正在运行，请先运行 '+script+'--stop。',
  stopped:'请先运行 '+script+'--online。',grant:'授权编号不存在，请先查看 --status。',
  'gpt grant':'请提供已绑定的私聊编号和 1 到 100 的调用上限。请先开通本人私聊，再单独选择群聊。',
  'gpt group':'请用 --status 核对已绑定的群聊编号。',
  'no gpt policy':'请先核对「我的授权编号」，再用 '+script+'--gpt-on 私聊编号 24小时次数 授权本人的私聊。',
  'missing claw':'未找到 ~/.openclaw/bin/openclaw，请检查安装位置。',
  'no paired group':'请先用真正的 @鸭仔 完成群绑定。',
  'group already paired':'已有一个群，请先查看 --status 并撤销旧群授权。',
  selection:'扫码未完成，请检查网络并只选择自己的一个机器人。',
  'wrong bot':'机器人与原授权不同，已取消。',unlinked:'本机尚未保存 QQ 凭据。请运行 '+script+'--online。',
  module:'无法加载钥匙串组件，请检查 npm 依赖和 Mac 架构。',
  keychain:'请解锁或允许访问登录钥匙串。未使用明文文件保存凭据。',
  install:'后台注册失败，请检查系统设置中的登录项和后台权限。'
}

if(import.meta.main??(process.argv[1]&&realpathSync(process.argv[1])===import.meta.filename)) main().catch(e=>{
  if(worker){
    try{report(['model','offline','keychain'].includes(e.message)?e.message:'error')}catch{}
  }else if(e.message?.startsWith('cloud:')) console.error('云备份 · '+problems[e.message.slice(6)])
  else console.error(errors[e.message]??'操作失败，请检查运行环境及本地数据目录权限。')
  process.exitCode=1
})
