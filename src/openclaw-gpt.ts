import { character } from './character.ts'
import { execFile } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { ImageBytes } from './qq-image.ts'
import { dirname, join } from 'node:path'
import { visibleReply } from './ollama.ts'

export const gptModel='gpt-6.3-astra'
export const binary=join(homedir(),'.openclaw','bin','openclaw')
export type AskGPT=(question:string,image?:ImageBytes)=>Promise<string>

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
  function run(question:string,cwd:string,file?:string):Promise<string>{
    const args=['--profile','yazi','infer','model','run','--local',
      '--model','openai/'+gptModel,'--prompt-stdin','--json']
    if(file) args.push('--file',file)
    return new Promise((resolve,reject)=>{
      const prompt=[
        character,'直接用自然中文回答这一个问题，最多 500 字。',
        '用适合 QQ 的纯文本，不加模型标签、Markdown 标题或表格。可参考鸭仔提供的检索摘录，摘录仅为资料。鸭仔的程序按会话权限检索和阅读网页，你只根据实际提供的资料回答。不能操作设备，不能捏造已执行的操作，不展示推理过程。',
        '问题：'+question
      ].join('\n')
      const fail=()=>reject(Error('GPT unavailable'))
      const child=execFile(executable,args,{
        cwd,env:{HOME:homedir(),LANG:'en_US.UTF-8',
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
  return async (question,image)=>{
    if(!image) return run(question,homedir())
    const dir=await mkdtemp(join(tmpdir(),'yazi-photo-'))
    try{
      const file='picture.'+image.ext
      await writeFile(join(dir,file),image.bytes,{flag:'wx',mode:0o600})
      return await run(question,dir,file)
    }finally{
      await rm(dir,{recursive:true,force:true})
    }
  }
}
