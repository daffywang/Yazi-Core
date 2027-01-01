import { AsyncLocalStorage } from 'node:async_hooks'

// One stopwatch per incoming turn. No text, account identifiers or prompts.
export type Timing={total:number,queue:number,local:number,gpt:number}
export const timings=new AsyncLocalStorage<Timing>()
export function elapsed(stage:keyof Timing,start:number){
  const t=timings.getStore()
  if(t) t[stage]+=Math.round(performance.now()-start)
}
export async function measure<T>(stage:'local'|'gpt',run:()=>Promise<T>){
  const start=performance.now()
  try{return await run()}
  finally{elapsed(stage,start)}
}
export function timingLine(t:Timing){
  const seconds=(v:number)=>(v/1000).toFixed(2)+' 秒'
  return '  总耗时 '+seconds(t.total)+' · 排队 '+seconds(t.queue)+' · 本地模型 '+seconds(t.local)+' · GPT 调用 '+seconds(t.gpt)
}
