import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, chmodSync, lstatSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { Core } from './core.ts'
import { qqProfile } from './qq-profile.ts'
import { ready, modelName, ollama } from './ollama.ts'

process.umask(0o077)
const selected=process.argv.includes('--doctor') && process.argv.includes('--qq')
  ? qqProfile.model : modelName
const available=await ready(selected).catch(()=>false)
if(!available) {
  console.error('请启动本机 Ollama，检查 11434 端口，并确认已下载 '+selected)
  process.exitCode=1
} else if(process.argv.includes('--doctor')) {
  console.log('已发现本地模型 '+selected)
} else {
  const dir=join(process.env.YAZI_DATA_DIR || homedir(),'.yazi-cli')
  mkdirSync(dir,{recursive:true,mode:0o700})
  if(!lstatSync(dir).isDirectory()) throw Error('Expected local directory')
  chmodSync(dir,0o700)
  const path=join(dir,'sandbox.sqlite')
  const core=new Core({path,role:'demo',bot:'offline',groups:['sandbox'],model:ollama()})
  const lines=createInterface({input:process.stdin,crlfDelay:Infinity})
  console.log('本机测试群 · 输入 /quit 退出，输入 群约定 查看已保存的条目。')
  try {
    for await(const text of lines){
      if(text==='/quit') break
      const state=await core.handle({text,bot:'offline',id:randomUUID(),sender:'local',
        group:'sandbox',mentioned:true},async reply=>console.log(reply))
      if(state==='limited') console.log('请下一分钟再试。')
    }
  } finally {lines.close();core.close()}
}
