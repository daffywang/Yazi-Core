import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

const run=promisify(execFile)
type Invocation=(file:string,argv:string[])=>Promise<string>
const execute:Invocation=async(file,argv)=>{
  if(process.platform!=='darwin')throw Error('mac-only')
  const result=await run(file,argv,{shell:false,timeout:5000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin',LANG:'C'}})
  return result.stdout.trim()
}
const help='可用指令：Mac 电量、Mac 音量、Mac 音量 30、Mac 静音、Mac 取消静音、Mac 打开计算器、Mac 打开时钟、Mac 停用控制。'
const volumeScript='on run argv\nset volume output volume ((item 1 of argv) as integer)\nreturn output volume of (get volume settings)\nend run'
export type MacAction=(line:string)=>Promise<string>

// Only a fixed executable and an enumerated action can cross this boundary.
// No paths, URLs, user-authored scripts or model output are accepted.
export async function macAction(line:string,invoke:Invocation=execute){
  const osa='/usr/bin/osascript'
  if(line==='电量'){
    const output=await invoke('/usr/bin/pmset',['-g','batt'])
    const charge=/\b(100|[0-9]{1,2})%/.exec(output)
    return charge?'Mac 电量 '+charge[1]+'%。':'没有读到电池电量。'
  }
  if(line==='音量'){
    const result=await invoke(osa,['-e','output volume of (get volume settings)'])
    if(!/^(100|[0-9]{1,2})$/.test(result))throw Error('volume')
    return 'Mac 输出音量 '+result+'%。'
  }
  const level=/^音量\s+(100|[0-9]{1,2})%?$/.exec(line)
  if(level){
    const result=await invoke(osa,['-e',volumeScript,String(Number(level[1]))])
    if(result!==String(Number(level[1])))throw Error('volume')
    return 'Mac 输出音量已调到 '+result+'%。'
  }
  if(line==='静音'||line==='取消静音'){
    const muted=line==='静音'
    const result=await invoke(osa,['-e',muted?'set volume with output muted':'set volume without output muted',
      '-e','output muted of (get volume settings)'])
    if(result!==String(muted))throw Error('mute')
    return 'Mac 已'+line+'。'
  }
  if(line==='打开计算器'||line==='打开时钟'){
    await invoke('/usr/bin/open',['-a',line==='打开计算器'?'/System/Applications/Calculator.app':'/System/Applications/Clock.app'])
    return '已向 Mac 发送'+line+'的请求。'
  }
  return help
}
