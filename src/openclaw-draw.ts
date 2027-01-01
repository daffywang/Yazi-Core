import { execFile, spawnSync, type ExecFileException } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { DrawImage, Picture } from './draw.ts'
import { binary } from './openclaw-gpt.ts'

const profile=['--profile','yazi-art']
const authId='openai:yazi-art'
const model='gpt-image-2'
const maxFile=8*1024*1024
export class ArtFailure extends Error {}

function environment(){
  return {HOME:homedir(),LANG:'en_US.UTF-8',PATH:[dirname(process.execPath),'/usr/bin','/bin','/usr/sbin','/sbin'].join(':')}
}

// Only launched interactively on the Mac. Keep the SIWC text profile untouched.
// Select exactly one OpenClaw Codex OAuth login. No API key prompt or key fallback.
export function connectArt(executable=binary){
  const options={env:{...environment(),TERM:process.env.TERM??'xterm-256color'},cwd:homedir(),shell:false}
  const help=spawnSync(executable,[...profile,'infer','image','generate','--help'],{...options,encoding:'utf8',timeout:30000})
  if(help.status!==0||!['--output','--prompt','--model'].every(flag=>help.stdout?.includes(flag)))
    throw Error('draw cli')
  const login=spawnSync(executable,[...profile,'models','auth','login','--provider','openai','--method','oauth','--profile-id',authId],
    {...options,stdio:'inherit'})
  if(login.status!==0) throw Error('draw login')
  const order=spawnSync(executable,[...profile,'models','auth','order','set','--provider','openai',authId],
    {...options,timeout:30000,stdio:'ignore'})
  if(order.status!==0) throw Error('draw login')
}

function classify(error:ExecFileException,info:string){
  if(error.code==='ENOENT'||/unknown (?:option|command)|unrecognized (?:command|argument)/i.test(info))
    return '本机 OpenClaw 还不支持这条生图命令，请在 Mac 上检查生图设置。'
  if(/policy|moderation|safety|content_filter/i.test(info)) return '这次没能通过图片内容检查，请换一个画面描述。'
  if(/quota|limit|too many requests|429|billing/i.test(info)) return '当前生图额度不足或请求过多，请查看账号用量后再试。'
  if(/token|login|oauth|credential|auth|access|permission|401|403|not configured|not available|not supported/i.test(info))
    return '当前生图授权不可用，请在 Mac 上检查 Codex 登录和账户权限。'
  if(/timeout|timed out|deadline/i.test(info)||error.killed) return '这次画图用时太久，没能及时完成，请稍后再试。'
  return '这次没能生成图片，请稍后再试或在 Mac 上运行生图自测。'
}

// Do not send arbitrary paths/URLs returned by a provider. Only read one bounded
// regular file in this request's private directory, never the original attachment.
export async function readArtwork(cwd:string,raw:string,edit:boolean):Promise<Picture>{
  const result=JSON.parse(raw)
  if(result?.ok!==true||result.transport!=='local'||result.capability!==(edit?'image.edit':'image.generate')||
    result.provider!=='openai'||result.model!==model||!Array.isArray(result.outputs)||result.outputs.length!==1)
    throw Error('unexpected response')
  const item=result.outputs[0]
  if(typeof item?.path!=='string'||!/^(?:render)\.(?:png|jpe?g|webp)$/i.test(basename(item.path))) throw Error('unexpected path')
  const file=resolve(cwd,item.path)
  if(dirname(file)!==cwd||await realpath(file)!==file) throw Error('outside workspace')
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const stat=await handle.stat()
    if(!stat.isFile()||stat.nlink!==1||stat.size<24||stat.size>maxFile) throw Error('invalid file')
    const bytes=Buffer.alloc(stat.size)
    let pos=0
    while(pos<bytes.length){
      const {bytesRead}=await handle.read(bytes,pos,bytes.length-pos,pos)
      if(!bytesRead) throw Error('incomplete file')
      pos+=bytesRead
    }
    const ext=file.toLowerCase().endsWith('.png')?'png':file.toLowerCase().endsWith('.webp')?'webp':'jpg'
    const mime=ext==='jpg'?'image/jpeg':'image/'+ext
    if(item.mimeType&&item.mimeType!==mime) throw Error('wrong MIME')
    if(ext==='png'&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&
      bytes.toString('ascii',12,16)==='IHDR'&&
      bytes.subarray(-8).toString('hex')==='49454e44ae426082') return {bytes,ext}
    if(ext==='jpg'&&bytes.subarray(0,3).toString('hex')==='ffd8ff'&&bytes.readUInt16BE(bytes.length-2)===0xffd9) return {bytes,ext}
    if(ext==='webp'&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'&&
      bytes.readUInt32LE(4)+8===bytes.length&&!(bytes.toString('ascii',12,16)==='VP8X'&&(bytes[20]&2))) return {bytes,ext}
    throw Error('invalid image')
  }finally{await handle.close()}
}

export function openClawArt(executable=binary,timeout=118000):DrawImage{
  return async(prompt,reference,signal,sheets=[])=>{
    const dir=await mkdtemp(join(tmpdir(),'yazi-art-'))
    try{
      const cwd=await realpath(dir)
      if(sheets.length>3) throw Error('unexpected sheet count')
      const edit=!!reference||sheets.length>0
      const args=[...profile,'infer','image',edit?'edit':'generate','--model','openai/'+model,
        '--count','1','--quality','medium','--output-format','png','--output','./render.png',
        '--timeout-ms',String(Math.max(1000,timeout-5000)),'--json']
      if(reference){
        const file='input.'+reference.ext
        await writeFile(join(cwd,file),reference.bytes,{flag:'wx',mode:0o600})
        args.push('--file','./'+file)
      }
      // Each --file is a separate input. Preserve the same order as the
      // numbered prompt, with a user-supplied photo always first.
      for(const [i,sheet] of sheets.entries()){
        signal.throwIfAborted()
        const file='sheet-'+(i+1)+'.png'
        await writeFile(join(cwd,file),sheet.bytes,{flag:'wx',mode:0o600})
        args.push('--file','./'+file)
      }
      // infer image takes --prompt. Pass one argument directly without a shell.
      args.push('--prompt',prompt)
      signal.throwIfAborted()
      const raw=await new Promise<string>((resolve,reject)=>{
        const child=execFile(executable,args,{cwd,env:environment(),shell:false,timeout,signal,killSignal:'SIGKILL',
          maxBuffer:512*1024,encoding:'utf8'},(error,out,err)=>{
            if(error) return reject(new ArtFailure(classify(error,out+'\n'+err)))
            resolve(out)
          })
        child.stdin?.end()
      })
      signal.throwIfAborted()
      const result=await readArtwork(cwd,raw,edit)
      if(sheets.some(sheet=>sheet.bytes.equals(result.bytes))) throw Error('unchanged sheet')
      return result
    }catch(error){
      if(error instanceof ArtFailure) throw error
      throw new ArtFailure('没有拿到可发送的图片。请在 Mac 上运行生图自测。')
    }finally{
      await rm(dir,{recursive:true,force:true})
    }
  }
}
