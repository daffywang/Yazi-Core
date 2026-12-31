// Only attachments on this authenticated message, never quoted messages or chat URLs.
export type Photo={url:string}|{error:string}
export type ImageBytes={ext:'png'|'jpg'|'webp',bytes:Buffer}
const maxBytes=8*1024*1024
const tooLarge='图片超过 8 MB，请压缩后再发。'
const unsupported='请直接发送一张 JPG、PNG 或 WebP 静态图片。'
const cdn=/^(?:(?:[a-z0-9-]+\.)?multimedia\.nt\.qq\.com(?:\.cn)?|grouppro\.grouppro\.qq\.com|(?:gchat|c2cpicdw)\.qpic\.cn)$/i

export function attachment(raw:unknown):{photo?:Photo}{
  if(!Array.isArray(raw)||!raw.length) return {}
  if(raw.length!==1) return {photo:{error:'请一次发一张图片，这样我能逐张看清楚。'}}
  const item=raw[0]
  if(!item||typeof item.url!=='string'||typeof item.content_type!=='string'||
     !/^image\/(?:png|jpe?g|webp)(?:;|$)/i.test(item.content_type))
    return {photo:{error:unsupported}}
  if(Number(item.size)>maxBytes) return {photo:{error:tooLarge}}
  return {photo:{url:item.url}}
}

export class PhotoError extends Error {}
export async function downloadQQImage(raw:string,request:typeof fetch=fetch):Promise<ImageBytes>{
  const failure='没有取到 QQ 原图，请重新发送一张图片。'
  if(raw.length>8192||/[\s\\]/.test(raw)||!/^(?:https?:)?\/\//i.test(raw)) throw new PhotoError(failure)
  const url=new URL(raw.startsWith('//')?'https:'+raw:raw)
  if(url.username||url.password||url.port||!cdn.test(url.hostname)) throw new PhotoError(failure)
  url.protocol='https:'
  const response=await request(url,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(12000)})
  if(!response.ok||!response.body) throw new PhotoError(failure)
  if(Number(response.headers.get('content-length'))>maxBytes){
    await response.body.cancel()
    throw new PhotoError(tooLarge)
  }
  const chunks:Uint8Array[]=[]
  let size=0
  for await(const chunk of response.body){
    size+=chunk.byteLength
    if(size>maxBytes) throw new PhotoError(tooLarge)
    chunks.push(chunk)
  }
  const bytes=Buffer.concat(chunks)
  if(bytes.length>=24&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&bytes.toString('ascii',12,16)==='IHDR')
    return {bytes,ext:'png'}
  if(bytes.length>=12&&bytes.subarray(0,3).toString('hex')==='ffd8ff') return {bytes,ext:'jpg'}
  if(bytes.length>=20&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'&&
     !(bytes.toString('ascii',12,16)==='VP8X'&&(bytes[20]&2))) return {bytes,ext:'webp'}
  throw new PhotoError(unsupported)
}
