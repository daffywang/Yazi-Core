import { combined } from './qq-combined.ts'
import { Directory } from './qq-access.ts'
import { ollama,ready } from './ollama.ts'
import { qqProfile } from './qq-profile.ts'
import type { Model } from './core.ts'

// Volatile fixtures. No bot transport, real grant, web service or cloud model.
export async function checkGroup(model:Model){
  const access=new Directory(':memory:','test')
  let now=Date.now()
  access.redeem('group','demo',access.issue('group',now),now)
  access.setGroupSmart('social',now)
  const replies:string[]=[]
  let decisions=0,failed=false,elapsed=0
  const hub=combined({app:'test',access,path:':memory:',clock:()=>now,pause:async()=>{},
    model:async input=>{
      if(!input.social) throw Error('unexpected route')
      const start=performance.now()
      decisions++
      try{return await model(input)}catch(error){failed=true;throw error}
      finally{elapsed+=performance.now()-start}
    },
    send:async(_,text)=>{replies.push(text)}})
  let seq=0
  const post=(who:string,content:string)=>hub.receive('GROUP_MESSAGE_CREATE',{
    id:String(++seq),author:{member_openid:who},group_openid:'demo',content,timestamp:new Date(now).toISOString()})
  try{
    await post('A','今天吃什么？')
    await post('B','我在楼下等你。')
    if(replies.length||decisions>0) throw Error('interrupted')
    now+=25000
    await Promise.all([post('A','我是师傅猫'),post('A','我拿胶带来了')])
    if(failed||decisions!==1||replies.length>1) throw Error('local')
    return {answer:replies[0],elapsed:Math.round(elapsed)}
  }finally{hub.close();access.close()}
}

if(import.meta.main){
  console.log('群聊自测 · 仅用模拟消息和本机模型，不连接 QQ。')
  try{
    if(!await ready(qqProfile.model)) throw Error('model')
    const result=await checkGroup(ollama(fetch,'qq'))
    console.log('普通闲聊未打断。师傅猫说「我拿胶带来了」后，本机判断耗时 '+result.elapsed+' 毫秒。')
    console.log(result.answer?'鸭仔回复「'+result.answer+'」':'这轮没有发送回复。模型选择安静或输出未通过检查。')
  }catch{
    console.error('群聊自测未通过。请检查 Ollama 和 '+qqProfile.model+' 是否就绪，模型预热后再试。')
    process.exitCode=1
  }
}
