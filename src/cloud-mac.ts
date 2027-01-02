import {deskCopy,complete,size} from './personal-album.ts'
import {loadBook,type Book} from './lifetime-store.ts'
import {preferences} from './album-preferences.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readRecovery, writeRecovery } from './recovery-file.ts'
import { themes } from './themes.ts'
import { execFileSync } from 'node:child_process'
import { client,newSecret } from './cloud-wire.ts'
import { MemoryCloud,problems,problem } from './cloud-memory.ts'

type Keys={getPassword:()=>string|null,setPassword:(value:string)=>void}
function useKey(store:Keys,cloud:MemoryCloud,create=false){
  const saved=store.getPassword()
  if(!saved&&(!create||cloud.state())) throw Error('keychain')
  const key=saved??newSecret()
  const wire=client(key)
  if(cloud.state()&&cloud.state()!.pub!==wire.pub) throw Error('keychain')
  if(!saved){
    store.setPassword(key)
    if(store.getPassword()!==key) throw Error('keychain')
  }
  return wire
}
export async function warmAlbum(cloud:MemoryCloud,keys:Keys){
  if(cloud.cold())await cloud.hydrate(useKey(keys,cloud))
}
export function signStandby(store:Keys,cloud:MemoryCloud,body:string){
  const wire=useKey(store,cloud)
  if(!cloud.state()?.at||cloud.state()?.pub!==wire.pub)throw Error('pair-key')
  return wire.signPair(body)
}
export function cloudStatus(cloud:MemoryCloud){
  const s=cloud.state()
  const status=s?.enabled?'开启':'关闭'
  const saved=s?.at?' · 已同步版本 '+s.rev+' · '+new Date(s.at).toLocaleString():' · 尚无已验证的本机同步'
  console.log('语义回忆 · '+themes.length+' 组主题 · '+(cloud.graphReady()?'Vectorize 主题图已同步':'内置 Vectorize 主题图')+' · 人物关系随已保存的经历更新')
  console.log('Cloudflare 加密备份 · '+status+saved+(s?.error?' · '+(problems[s.error]??'待检查'):''))
  const book=cloud.albumStatus()
  if(book)console.log('历史相册 · '+book.total+' 条 · '+(book.synced?'已纳入加密快照':'待同步')+(book.pending?' · 待本人重新关联解锁':''))
  if(book?.resident)console.log('相册分层 · 完整 '+book.total+' 条 · 本机常驻 '+book.resident+' 条 · 常驻编号 ~/Yazi/keep.txt')
  const {row,pending,current}=cloud.auditStatus()
  if(s?.enabled){
    const message=pending?'本机有待同步内容或同步异常':!row||row.rev!==s.rev?'本版本待核验':
      current?'两份均已解密核对 · 历史记忆 '+row.album+' 条':'未通过 · '+(problems[row.error]??'请检查')
    console.log('D1 与 R2 自动核验 · '+message+(row?' · 上次检查 '+new Date(row.at).toLocaleString():''))
  }
  const p=cloud.uploadStatus()
  if(p)console.log('  备份版本 '+p.rev+' · 已确认 '+p.next+'/'+p.total+' 段 · '+
    (p.resumable?'中断后可续传':'续传窗口已过，下次从头上传'))
  if(s?.enabled&&s.error==='pending') console.log('设备公钥 '+s.pub)
}
function promptKey(){
  const recovery=execFileSync('/usr/bin/osascript',['-e',
    'text returned of (display dialog "在本机输入鸭仔恢复密钥，不要发给他人" default answer "" with hidden answer)'],
    {encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()
  if(!recovery.startsWith('YZ2-')) throw Error('recovery')
  return recovery.slice(4)
}
export const fileAction=(command:string)=>['--cloud-export','--cloud-check-file','--cloud-restore-file'].includes(command)
function chooseRecovery(){
  try{
    return execFileSync('/usr/bin/osascript',['-e','POSIX path of (choose file with prompt "选择鸭仔加密恢复文件")'],
      {encoding:'utf8',stdio:['ignore','pipe','ignore']}).trimEnd()
  }catch{throw Error('file')}
}
async function offline(command:string,cloud:MemoryCloud,keys:Keys,running:boolean,path?:string){
  const restore=command==='--cloud-restore-file'
  if(restore&&running)throw Error('locked')
  const save=command==='--cloud-export'
  const file=path||(save?join(homedir(),'Downloads','Yazi-Memory-'+randomUUID()+'.yazi'):chooseRecovery())
  if(save){
    const wire=useKey(keys,cloud)
    const {payload}=await cloud.exportFile(wire)
    writeRecovery(file,payload)
    if(readRecovery(file)!==payload)throw Error('file')
    console.log('已导出并核验加密恢复文件',file)
    console.log('请将文件另存至独立介质，并把恢复密钥分开保管。文件不会随以后的记忆更正或删除而更新。')
    return
  }
  const payload=readRecovery(file)
  // A replacement Mac can verify and restore with the separately saved key.
  // Never accept a recovery key in command-line arguments or log it.
  const stored=keys.getPassword()
  const wire=client(stored??promptKey())
  const result=await cloud.checkFile(wire,payload,restore)
  console.log(restore?'离线恢复完成，自动同步保持关闭。':'离线演练通过，未修改本机记忆。',
    new Date(result.created).toLocaleString(),'· 自动记忆',result.notes,'条 · 手动记忆',result.manual,'条 · 角色档案',result.contacts,'个')
  if(restore&&!stored)console.log('恢复密钥未写入钥匙串。如需重新连接云备份，请在云端可用后执行 --cloud-import。')
}
export async function cloudCommand(command:string,cloud:MemoryCloud,keys:Keys,running:boolean,path?:string,reviewed?:Book){
  try{
    if(fileAction(command))return await offline(command,cloud,keys,running,path)
    if(command==='--cloud-memories'){
      if(running)throw Error('locked')
      const wire=useKey(keys,cloud)
      const keep=preferences()
      if(reviewed&&!complete(reviewed.rows))throw Error('integrity')
      const info=await cloud.arrange(wire,keep,reviewed)
      if(info.total!==size)throw Error('integrity')
      console.log('D1 与 R2 · 两份均已解密核验并恢复演练 · '+size+'/'+size+' 条 · 版本 '+info.rev+' · 本机常驻 '+info.resident+' 条。')
      const rows=cloud.unlockedAlbum()
      if(!complete(rows))throw Error('integrity')
      console.log('本机私人文档 · '+deskCopy(rows,keep))
      return
    }
    if(command==='--cloud-album'||command==='--cloud-local'){
      if(running)throw Error('locked')
      const wire=useKey(keys,cloud)
      if(command==='--cloud-local'){
        console.log('已恢复完整本地相册 · '+await cloud.fullLocal(wire)+' 条，云端快照保留。')
        return
      }
      let incoming
      if(path){
        try{incoming=loadBook(path)}catch{throw Error('album-input')}
      }
      const info=await cloud.arrange(wire,preferences(),incoming)
      console.log('D1、R2 均通过解密和隔离恢复 · 版本 '+info.rev+' · 云端完整 '+info.total+' 条 · 本机常驻 '+info.resident+' 条')
      console.log('~/Yazi/keep.txt 只含编号。下载的明文原件、旧网页和个人备份未删除。')
      return
    }
    if(command==='--cloud-off'){
      cloud.disable()
      console.log('已停止后续同步，原有云端密文和本机记忆保留。')
      return
    }
    if(command==='--cloud-import'){
      if(running) throw Error('locked')
      const key=promptKey()
      const wire=client(key)
      const local=keys.getPassword()
      if(local&&local!==key||cloud.state()&&cloud.state()!.pub!==wire.pub) throw Error('keychain')
      const head=await wire.request('/head')
      if(!head.digest) throw Error('missing')
      keys.setPassword(key)
      if(keys.getPassword()!==key) throw Error('keychain')
      cloud.attach(wire.pub,false)
      console.log('恢复密钥已验证，尚未加载数据。请用 --cloud-pull 从 D1 同步或 --cloud-restore 从 R2 恢复。')
      return
    }
    const wire=useKey(keys,cloud,command==='--cloud-on')
    if(command==='--cloud-key'){
      if(!process.stdin.isTTY) throw Error('keychain')
      execFileSync('/usr/bin/pbcopy',[],{input:'YZ2-'+keys.getPassword()!,stdio:['pipe','ignore','ignore']})
      console.log('恢复密钥已复制到剪贴板。立即存入私人密码管理器并清空剪贴板。不要发给任何人或贴到聊天中。')
      return
    }
    if(command==='--cloud-on'){
      cloud.attach(wire.pub,true)
      console.log('设备公钥 '+wire.pub)
      console.log('只登记上面的公钥。请另行使用 --cloud-key 保存恢复密钥。云端只接收加密快照。')
    }
    if(command==='--cloud-drill'){
      const {rev,d1,r2}=await cloud.drill(wire)
      console.log('版本 '+rev+' 恢复演练 · 独立内存数据库 · 本机和云端资料未改动')
      const report=(name:string,result:typeof d1)=>console.log(name+' · '+(result.ok?
        '恢复通过 · 自动记忆 '+result.notes+' 条 · 手动记忆 '+result.manual+' 条 · 角色档案 '+result.contacts+' 个 · 历史记忆 '+(result.life??0)+' 条':
        '演练失败 · '+problems[result.error]))
      report('D1',d1)
      report('R2',r2)
      if(!d1.ok||!r2.ok)process.exitCode=1
      return
    }
    if(command==='--cloud-verify'){
      const rev=await cloud.verify(wire)
      console.log('已分别从 D1、R2 取回并解密版本 '+rev+'，均与本机记忆一致。未修改数据。')
      return
    }
    if(command==='--cloud-erase'){
      if(running) throw Error('locked')
      await cloud.erase(wire)
      console.log('已移除当前云端快照并停止同步，保留设备密钥和本机记忆。')
      return
    }
    const mode=command==='--cloud-restore'?'recover':command==='--cloud-pull'?'pull':'push'
    if(mode!=='push'&&running) throw Error('locked')
    await cloud.sync(wire,mode)
    cloudStatus(cloud)
  }catch(e){
    const reason=problem(e)
    if(reason==='pending'&&command==='--cloud-on'){
      console.log('等待公钥登记。登记后后台会自动同步。只有公钥可以回传。')
      return
    }
    throw Error('cloud:'+reason)
  }
}
export function scheduleCloud(cloud:MemoryCloud,keys:Keys){
  let job:Promise<void>|undefined,active=true
  let retry=0
  const check=()=>{
    const s=cloud.state()
    if(!active||job||!s?.enabled||Date.now()<retry||(!cloud.cold()&&Date.now()-s.checked<(s.error?120000:60000))) return
    job=Promise.resolve().then(async()=>{
      const wire=useKey(keys,cloud)
      await cloud.sync(wire,'auto')
      if(active&&cloud.state()?.enabled&&!cloud.auditStatus().pending)await cloud.audit(wire)
    })
      .catch(e=>{retry=Date.now()+30000;console.warn('云备份 · '+problems[problem(e)])})
      .finally(()=>{job=undefined})
  }
  const timer=setInterval(check,20000)
  timer.unref()
  check()
  return async()=>{active=false;clearInterval(timer);await job}
}
