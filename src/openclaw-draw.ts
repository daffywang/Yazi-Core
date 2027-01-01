import { execFile, spawnSync, type ExecFileException } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { DrawImage, Picture } from './draw.ts'
import { castBoard } from './cast-board.ts'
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

// The OpenAI image provider prints "image auth selected" and "timeoutMs"
// on normal requests. Neither is a failure. Never copy CLI text to QQ.
export function artError(error:ExecFileException,raw:string){
  const info=raw.replace(/\x1b\[[0-9;]*m/g,'').replace(/image auth selected:[^\r\n]*/gi,'')
  if(error.killed||error.code==='ETIMEDOUT'||/\b(?:timeout|timed out|deadline exceeded|aborted|ETIMEDOUT|UND_ERR_(?:HEADERS|BODY|CONNECT)_TIMEOUT)\b|\b(?:408|504)\b/i.test(info))
    return '生图超时了，没能及时拿到图片。可以稍后重试或简化画面。'
  if(error.code==='ENOENT'||/unknown (?:option|command)|unrecognized (?:command|argument)/i.test(info))
    return '本机 OpenClaw 还不支持这条生图命令，请在 Mac 上检查生图设置。'
  if(/content[_ -]?(?:filter|policy)|moderation[_ -]?(?:blocked|failed)|safety (?:violation|system|policy)|blocked by (?:the )?policy/i.test(info))
    return '这次没能通过图片内容检查，请换一个画面描述。'
  if(/\b413\b|too (?:many (?:input |reference )?images|large)|(?:payload|image|request|response|input|context).{0,35}(?:exceeds?|exceeded|size limit|maximum|too long)|invalid_image|unsupported_image|only (?:one|1) (?:input |reference )?image/i.test(info))
    return '生图服务无法处理这次的图片数量、格式或大小。请检查参考图后再试。'
  if(/\b429\b|quota|(?:rate|usage|billing|spend)[ _-]?limit|too many requests|insufficient credits/i.test(info))
    return '当前生图额度不足或请求过多，请查看账号用量后再试。'
  if(/\b401\b|\bunauthorized\b|invalid[_ -](?:grant|token|api[_ -]?key)|(?:oauth|credentials?|access token|refresh token|api key|authentication)(?: is)?[ _:-]+(?:missing|invalid|expired|failed|required|revoked)|(?:no|missing|expired|invalid) (?:api key|credentials?|access token|refresh token|oauth)|(?:please )?log in again/i.test(info))
    return '生图登录缺失或已失效，请在 Mac 上检查 Codex 登录。'
  if(/\b403\b|\bforbidden\b|permission_denied/i.test(info))
    return '生图服务拒绝了这次请求，请检查账号权限或服务可用范围。'
  if(/\b5\d\d\b|service unavailable|overloaded|server_error/i.test(info))
    return '生图服务暂时不可用，请稍后再试。'
  if(/fetch failed|network error|ECONN|EAI_AGAIN|ENOTFOUND|socket hang up|connection (?:error|reset|closed)/i.test(info))
    return '没有连上生图服务，请检查 Mac 的网络后再试。'
  if(/not supported|unsupported|not configured|not available|model_not_found|invalid_request|\b400\b/i.test(info))
    return '生图模型或请求参数当前不可用，请在 Mac 上运行生图自测。'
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

export function openClawArt(executable=binary,timeout=210000):DrawImage{
  return async(prompt,reference,signal,sheets=[])=>{
    const dir=await mkdtemp(join(tmpdir(),'yazi-art-'))
    try{
      const cwd=await realpath(dir)
      signal.throwIfAborted()
      let board
      try{board=castBoard(sheets)}
      catch{throw new ArtFailure('本机没能拼好角色三视图，请在 Mac 上检查更新和角色包。')}
      const edit=!!reference||!!board
      const args=[...profile,'infer','image',edit?'edit':'generate','--model','openai/'+model,
        '--count','1','--quality','medium','--output-format','png','--output','./render.png',
        '--timeout-ms',String(Math.max(1000,timeout-5000)),'--json']
      if(reference){
        const file='input.'+reference.ext
        await writeFile(join(cwd,file),reference.bytes,{flag:'wx',mode:0o600})
        args.push('--file','./'+file)
      }
      // A single ordered reference for the entire cast. Never merge a
      // user's editable original into the character sheet.
      if(board){
        const file='cast.'+board.ext
        await writeFile(join(cwd,file),board.bytes,{flag:'wx',mode:0o600})
        args.push('--file','./'+file)
      }
      // infer image takes --prompt. Pass one argument directly without a shell.
      args.push('--prompt',prompt)
      signal.throwIfAborted()
      const raw=await new Promise<string>((resolve,reject)=>{
        const child=execFile(executable,args,{cwd,env:environment(),shell:false,timeout,signal,killSignal:'SIGKILL',
          maxBuffer:512*1024,encoding:'utf8'},(error,out,err)=>{
            if(error) return reject(new ArtFailure(artError(error,out+'\n'+err)))
            resolve(out)
          })
        child.stdin?.end()
      })
      signal.throwIfAborted()
      const result=await readArtwork(cwd,raw,edit)
      if(board?.bytes.equals(result.bytes)||sheets.some(sheet=>sheet.bytes.equals(result.bytes))) throw Error('unchanged sheet')
      return result
    }catch(error){
      if(error instanceof ArtFailure) throw error
      throw new ArtFailure('没有拿到可发送的图片。请在 Mac 上运行生图自测。')
    }finally{
      await rm(dir,{recursive:true,force:true})
    }
  }
}
