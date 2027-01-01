import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { extname, resolve } from 'node:path'

export const limit=16*1024*1024
export const requiredFile='07_Yazi_Memory_Database.jsonl'
const decode=(buf:Buffer)=>new TextDecoder('utf-8',{fatal:true}).decode(buf)

// Use an exact, plain member name, bounded output and a pipe. Never unpack
// the archive or pass caller-controlled patterns to the unzip matcher.
export function readArchive(path:string){
  const file=resolve(path)
  const stat=lstatSync(file)
  const type=extname(file).toLowerCase()
  if(!stat.isFile()||stat.size>(type==='.zip'?128*1024*1024:limit))throw Error('file')
  if(type==='.jsonl')return decode(readFileSync(file))
  if(type!=='.zip')throw Error('format')
  const unzip=(args:string[],maxBuffer:number)=>decode(execFileSync('/usr/bin/unzip',args,{
    env:{LANG:'C',LC_ALL:'C'},stdio:['ignore','pipe','pipe'],timeout:10000,maxBuffer
  }))
  const names=unzip(['-Z1',file],1024*1024).split(/\r?\n/).filter(n=>n.split('/').at(-1)===requiredFile)
  if(names.length!==1||!/^(?:[A-Za-z0-9_][A-Za-z0-9_ .-]*\/)*07_Yazi_Memory_Database\.jsonl$/.test(names[0]))
    throw Error('member')
  return unzip(['-p',file,names[0]],limit)
}
