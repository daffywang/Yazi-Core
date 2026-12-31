import { qqProfile } from './qq-profile.ts'
const {model:modelName,context:qqContext}=qqProfile

const start=Date.now()
const seconds=()=>Math.floor((Date.now()-start)/1000)
console.log('正在预热 '+modelName+'，最多等待 180 秒…')
const progress=setInterval(()=>console.log('仍在等待本机 Ollama，已用 '+seconds()+' 秒…'),15000)
try{
  const response=await fetch('http://127.0.0.1:11434/api/chat',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(180000),
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
      model:modelName,stream:false,think:false,keep_alive:'15m',
      options:{num_ctx:qqContext,num_predict:8},
      messages:[{role:'user',content:'Reply only OK.'}]
    })
  })
  if(!response.ok){
    const detail=await response.text()
    const hint=/memory|allocat|out of space/i.test(detail)
      ? '内存或可用空间不足，请关闭大型应用并检查可用空间。'
      : response.status===404 ? '请用 ollama list 检查模型。' : '请检查本地 Ollama 服务日志。'
    console.error('Ollama 返回 HTTP '+response.status+'。'+hint)
    process.exitCode=1
  }else{
    const result=await response.json()
    if(typeof result.message?.content!=='string'||!result.message.content.trim()){
      console.error('Ollama 未返回有效文字，请尝试 ollama run '+modelName+' "你好"。')
      process.exitCode=1
    }else console.log('本地预热完成，用时 '+seconds()+' 秒。')
  }
}catch(error){
  if(error instanceof Error && error.name==='TimeoutError'){
    console.error('本地预热超过 180 秒。请运行 ollama ps 检查模型加载情况。')
  }else if(error instanceof SyntaxError){
    console.error('本机 11434 端口返回的数据格式异常，请检查 Ollama 服务。')
  }else console.error('连接本机 Ollama 失败，请检查 ollama list 是否正常。')
  process.exitCode=1
}finally{clearInterval(progress)}
