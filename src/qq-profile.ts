import { totalmem } from 'node:os'

const profiles = {
  'qwen3:4b': {model:'qwen3:4b', context:4096, predict:192, size:'2.5 GB'},
  'qwen3:8b': {model:'qwen3:8b', context:8192, predict:384, size:'5.2 GB'}
} as const

// Physical memory is stable across the launcher's separate Node processes.
export function selectQQProfile(bytes:number, override?:string) {
  if(override && override!=='qwen3:4b' && override!=='qwen3:8b')
    throw Error('YAZI_QQ_MODEL 仅支持 qwen3:4b 或 qwen3:8b')
  if(override) return profiles[override]
  return profiles[bytes<=8*1024**3 ? 'qwen3:4b' : 'qwen3:8b']
}
export const qqProfile=selectQQProfile(totalmem(),process.env.YAZI_QQ_MODEL)
