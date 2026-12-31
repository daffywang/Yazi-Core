import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { visibleReply } from './ollama.ts'

export const gptModel='gpt-6.3-astra'
export const binary=join(homedir(),'.openclaw','bin','openclaw')
export type AskGPT=(question:string)=>Promise<string>

export function gptText(raw:string){
  const data=JSON.parse(raw)
  if(data?.ok!==true||data.capability!=='model.run'||data.transport!=='local'||
    data.provider!=='openai'||data.model!==gptModel||!Array.isArray(data.outputs)||
    data.outputs.length!==1||data.outputs[0]?.mediaUrl||typeof data.outputs[0]?.text!=='string')
    throw Error('unexpected response')
  const answer=visibleReply(data.outputs[0].text)
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(answer)||
     /(?:sk-[a-zA-Z0-9_-]{16,}|Bearer\s+\S+|\/auth\/callback\?|<@)/i.test(answer))
    throw Error('unsafe response')
  return answer
}

// No agent, local memory, desktop tools, command evaluation or credentials from QQ.
// The executable and profile are local choices. Prompt text only travels on stdin.
export function openClawGPT(executable=binary,timeout=55000):AskGPT{
  return question=>new Promise((resolve,reject)=>{
    const args=['--profile','yazi','infer','model','run','--local',
      '--model','openai/'+gptModel,'--prompt-stdin','--json']
    const prompt=[
      '你是鸭仔，一只小傲娇的黑色小鸭，偶尔说「Nie～」。直接用自然中文回答这一个问题，最多 500 字。',
      '只根据本次提供的问题和背景作答。你没有联网检索、文件或设备权限。不要声称已查询实时资料或执行操作。不要展示推理过程。',
      '问题：'+question
    ].join('\n')
    const fail=()=>reject(Error('GPT unavailable'))
    const child=execFile(executable,args,{
      cwd:homedir(),env:{HOME:homedir(),LANG:'en_US.UTF-8',
        PATH:[dirname(process.execPath),'/usr/bin','/bin','/usr/sbin','/sbin'].join(':')},
      timeout,killSignal:'SIGKILL',maxBuffer:512*1024,encoding:'utf8',shell:false
    },(error,out)=>{
      if(error) return fail()
      try{resolve(gptText(out))}catch{fail()}
    })
    child.stdin?.on('error',fail)
    child.stdin?.end(prompt)
  })
}
