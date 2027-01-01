import { constants,closeSync,fsyncSync,fstatSync,openSync,readSync,unlinkSync,writeFileSync } from 'node:fs'
import { maxEnvelope } from './snapshot-parts.ts'

// Never truncate another backup. Create a private regular file and flush it
// before reporting success. Only the authenticated encrypted envelope touches disk.
export function writeRecovery(path:string,payload:string){
  let fd:number|undefined
  try{
    fd=openSync(path,'wx',0o600)
    writeFileSync(fd,payload,'utf8')
    fsyncSync(fd)
    closeSync(fd)
    fd=undefined
  }catch{
    if(fd!==undefined){
      try{closeSync(fd)}catch{}
      try{unlinkSync(path)}catch{}
    }
    throw Error('file')
  }
}

export function readRecovery(path:string){
  let fd:number|undefined
  try{
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const info=fstatSync(fd)
    if(!info.isFile()||info.size<1||info.size>maxEnvelope)throw Error()
    const bytes=Buffer.alloc(info.size)
    let n=0
    while(n<info.size){
      const count=readSync(fd,bytes,n,info.size-n,null)
      if(!count)throw Error()
      n+=count
    }
    if(fstatSync(fd).size!==n)throw Error()
    return bytes.toString('utf8')
  }catch{throw Error('file')}
  finally{if(fd!==undefined)closeSync(fd)}
}
