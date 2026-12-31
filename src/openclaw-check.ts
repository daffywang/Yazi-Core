import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { chatPayload, finalReply, InvalidReply, ready } from './ollama.ts'

const model='qwen3:4b'
export function checkConfig(){
  const {format}=chatPayload({question:'',facts:[]},'qq')
  return {models:{providers:{ollama:{
    baseUrl:'http://127.0.0.1:11434',api:'ollama',apiKey:'ollama-local',
    models:[{id:model,name:'Qwen3 4B',maxTokens:192,
      params:{think:false,num_ctx:4096,temperature:0,format}}]
  }}}}
}

// Only consume a single, structured reply from the selected local provider.
// Never recover a "last line" out of unstructured text or print raw CLI logs.
export function readAnswer(raw:string){
  let data
  try{data=JSON.parse(raw)}catch{throw new InvalidReply()}
  if(data?.ok!==true||data.capability!=='model.run'||data.transport!=='local'||
     data.provider!=='ollama'||data.model!==model||!Array.isArray(data.outputs)||
     data.outputs.length!==1||data.outputs[0]?.mediaUrl) throw new InvalidReply()
  const reply=finalReply({message:{content:data.outputs[0]?.text}})
  if(reply.length>120||/[\u0000-\u001f\u007f-\u009f]/u.test(reply)||
     /用户.{0,10}(要求|指令|让我|希望|问的是)|我(需要|必须|应该)(计算|输出|回答|遵守)|最终(回答|答案)[：:]/u.test(reply))
    throw new InvalidReply()
  return reply
}

function localRun(binary:string,dir:string,question:string){
  const prompt='你是鸭仔，一只爱开玩笑的黑色小鸭。请直接回答，简短自然，只用一句话。'+
    '返回 JSON 对象，只有 reply 一个字符串字段，里面只放要给对方看的答案。不要描述用户、规则、分析过程或动作。\n'+question
  let output
  try{
    output=execFileSync(binary,['infer','model','run','--local','--model','ollama/'+model,
      '--thinking','off','--prompt-stdin','--json'],{
      input:prompt,encoding:'utf8',stdio:'pipe',timeout:180000,maxBuffer:1024*1024,
      cwd:dir,env:{HOME:homedir(),PATH:process.env.PATH,LANG:process.env.LANG||'en_US.UTF-8',
        OPENCLAW_STATE_DIR:dir,OPENCLAW_CONFIG_PATH:join(dir,'openclaw.json')}
    })
  }catch{
    throw Error('cli')
  }
  return readAnswer(output)
}

async function main(){
  const [binary,mode,...rest]=process.argv.slice(2)
  if(!binary||rest.length||(mode&&mode!=='--ask')) throw Error('usage')
  if(!await ready(model).catch(()=>false)) throw Error('model')
  const dir=mkdtempSync(join(tmpdir(),'yazi-check-'))
  try{
    writeFileSync(join(dir,'openclaw.json'),JSON.stringify(checkConfig()),{mode:0o600})
    if(mode==='--ask'){
      const input=createInterface({input:process.stdin,output:process.stdout})
      let question
      try{question=(await input.question('本地提问（单行）> ')).trim()}finally{input.close()}
      if(!question||question.length>500) throw Error('input')
      console.log(localRun(binary,dir,question))
      return
    }
    console.log('1/2 正在检查算术回答…')
    const number=localRun(binary,dir,'2 加 3 等于几？reply 中只写数字。')
    if(number!=='5') throw Error('number')
    console.log(number)
    console.log('2/2 正在检查日常对话…')
    const hello=localRun(binary,dir,'鸭仔，你在吗？请用一句简短的中文回应我。')
    if(!/[\u4e00-\u9fff]/u.test(hello)||hello.length>60) throw new InvalidReply()
    console.log(hello)
    console.log('本地检查通过。')
  }finally{rmSync(dir,{recursive:true,force:true})}
}

const messages:Record<string,string>={
  usage:'用法：bash scripts/mac-openclaw.sh [--ask]',
  input:'请输入 1 到 500 个字符。',
  model:'未发现本机 qwen3:4b，请检查 Ollama 和 ollama list。',
  cli:'OpenClaw 本地调用失败或超时，请检查安装版本及 Ollama 服务。',
  number:'算术回答不符合要求，已拦截。'
}
if(import.meta.main??(process.argv[1]===import.meta.filename)) main().catch(error=>{
  console.error(error instanceof InvalidReply?'未收到合格的简短答复，已拦截原文。':
    messages[error.message]??'未能完成本地检查。')
  process.exitCode=1
})
