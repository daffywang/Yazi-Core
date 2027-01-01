import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { ImageBytes } from './qq-image.ts'

// Only the operator's three original PNGs are accepted. Never discover files
// from a prompt, follow an attachment URL, or unpack arbitrary archive entries.
const manifest={
  鸭仔:['yazi.png',917774,'37b0615a0606a64b9a758f5bda8617d2b8764e22fac7144911f7ec1eeef12e20'],
  师傅猫:['cat.png',1737315,'023d56ffbf5b89ceace1476b5dc5cee839e0c6dcf1b932b452ba10cd5efcf27e'],
  蛤蟆子:['frog.png',2038807,'b7571ad2beb804c95a84b6335b97c26629ffbdbed92b26f6bbc22eeb795e7827']
} as const
export type Character=keyof typeof manifest
export const cast=Object.keys(manifest) as Character[]
export type Sheets=(roles:readonly Character[])=>ImageBytes[]
const packName=/^Yazi-Cast-v1\.7(?:[ _-]*\(\d+\)|[ _-]+\d+)?(?:\.zip)?$/i
const prefix='cast-v1.7-'

function read(file:string,size:number){
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const stat=fstatSync(fd)
    if(!stat.isFile()||stat.size!==size) throw Error('cast file')
    return readFileSync(fd)
  }finally{closeSync(fd)}
}
function checked(role:Character,bytes:Buffer):ImageBytes{
  const [,size,hash]=manifest[role]
  if(bytes.length!==size||createHash('sha256').update(bytes).digest('hex')!==hash) throw Error('cast file')
  return {ext:'png',bytes}
}
function write(file:string,bytes:Buffer){
  const tmp=file+'.'+randomUUID()
  try{
    writeFileSync(tmp,bytes,{flag:'wx',mode:0o600})
    renameSync(tmp,file)
  }finally{rmSync(tmp,{force:true})}
}

function sourceError(error:unknown){
  const code=(error as NodeJS.ErrnoException)?.code
  if(code==='EACCES'||code==='EPERM') return new Error('cast permission')
  if(code==='ENOENT') return new Error('cast missing')
  return new Error('cast source')
}

function readPack(input:string):ImageBytes[]{
  let path=resolve(input)
  let stat
  try{
    stat=lstatSync(path)
    // The macOS picker accepts one file. When the browser has expanded the
    // archive, picking any one of the three original PNGs selects its parent.
    if(stat.isFile()&&cast.some(role=>manifest[role][0]===basename(path))){
      path=dirname(path)
      stat=lstatSync(path)
    }
  }catch(error){throw sourceError(error)}
  if(!stat.isDirectory()&&(!stat.isFile()||stat.size>8*1024*1024)) throw Error('cast source')
  try{
    return cast.map(role=>{
      const [file,size]=manifest[role]
      const bytes=stat.isDirectory()?read(join(path,file),size):
        execFileSync('/usr/bin/unzip',['-p',path,file],{timeout:5000,maxBuffer:size+1024,
          env:{PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','pipe']})
      return checked(role,bytes)
    })
  }catch(error){
    if(sourceError(error).message==='cast permission') throw Error('cast permission')
    throw Error('cast source')
  }
}

// Limit automatic discovery to this pack in Downloads. An invalid or partial
// earlier download must never mask a valid later copy or extracted folder.
function discover(downloads:string){
  let names:string[]
  try{names=readdirSync(downloads).filter(name=>packName.test(name))}
  catch(error){throw sourceError(error)}
  let failure=Error('cast missing')
  for(const name of names){
    try{return readPack(join(downloads,name))}
    catch(error){
      if(failure.message!=='cast permission') failure=error as Error
    }
  }
  throw failure
}

export function characterSheets(storage:string,downloads=join(homedir(),'Downloads')){
  const enabled=join(storage,prefix+'enabled')
  const local=(role:Character)=>join(storage,prefix+manifest[role][0])
  const load:Sheets=roles=>{
    if(!roles.length||!lstatSync(enabled,{throwIfNoEntry:false})) return []
    if(read(enabled,1).toString()!=='1') throw Error('cast file')
    return roles.map(role=>checked(role,read(local(role),manifest[role][1])))
  }
  return {
    load,
    status(){
      try{return load(cast).length?'角色三视图已开启 · 鸭仔、师傅猫、蛤蟆子 · 按出场角色自动附图。':'角色三视图未开启。'}
      catch{return '角色三视图校验失败，请重新执行 --cast-install。'}
    },
    install(source?:string,choose?:(reason:string)=>string){
      let images:ImageBytes[]
      if(source) images=readPack(source)
      else{
        try{images=discover(downloads)}
        catch(error){
          if(!choose) throw error
          const path=choose((error as Error).message)
          if(!path) throw Error('cast cancelled')
          images=readPack(path)
        }
      }
      // Validate all inputs before touching a working install. The only valid
      // replacement for each file in this version is byte-for-byte identical.
      cast.forEach((role,i)=>write(local(role),images[i].bytes))
      write(enabled,Buffer.from('1'))
      load(cast)
    },
    remove(){
      rmSync(enabled,{force:true})
      for(const role of cast) rmSync(local(role),{force:true})
    }
  }
}
