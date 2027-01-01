import { vocabulary } from './themes.ts'
import { createCipheriv,createDecipheriv,createHash,createPrivateKey,createPublicKey,hkdfSync,randomBytes,sign } from 'node:crypto'
import { gzip,gunzip } from 'node:zlib'
import { promisify } from 'node:util'

const encode=promisify(gzip),decode=promisify(gunzip)
export const endpoint='https://yazi-memory-v2.yazi-studio-6d7e87.workers.dev'
export const sha=(text:string)=>createHash('sha256').update(text).digest('hex')
export type Head={rev:number,digest:string,updated:number}
export const newSecret=()=>randomBytes(32).toString('base64url')
const limit=8*1024*1024

export function client(secret:string,transport:typeof fetch=fetch){
  const master=Buffer.from(secret,'base64url')
  if(master.length!==32||master.toString('base64url')!==secret) throw Error('recovery')
  const derive=(purpose:string)=>Buffer.from(hkdfSync('sha256',master,'yazi-memory-v2',purpose,32))
  const boxKey=derive('archive')
  const key=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),derive('device')]),format:'der',type:'pkcs8'})
  const pub=createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32).toString('base64url')
  const context=(rev:number)=>Buffer.from('yazi-memory-v2/'+pub+'/'+rev)
  async function seal(data:string,rev:number){
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',boxKey,iv)
    cipher.setAAD(context(rev))
    if(Buffer.byteLength(data)>96*1024*1024) throw Error('snapshot size')
    const encrypted=Buffer.concat([cipher.update(await encode(data)),cipher.final(),cipher.getAuthTag()])
    const payload=JSON.stringify({rev,iv:iv.toString('base64url'),box:encrypted.toString('base64url')})
    if(payload.length>limit) throw Error('snapshot size')
    return payload
  }
  async function open(payload:string,head:Head){
    if(!head.rev||payload.length>limit||sha(payload)!==head.digest) throw Error('integrity')
    try{
      const packet=JSON.parse(payload)
      if(packet.rev!==head.rev) throw Error()
      const iv=Buffer.from(packet.iv,'base64url'),box=Buffer.from(packet.box,'base64url')
      if(iv.length!==12||box.length<17) throw Error()
      const decipher=createDecipheriv('aes-256-gcm',boxKey,iv)
      decipher.setAAD(context(head.rev))
      decipher.setAuthTag(box.subarray(-16))
      const compressed=Buffer.concat([decipher.update(box.subarray(0,-16)),decipher.final()])
      return (await decode(compressed,{maxOutputLength:96*1024*1024})).toString('utf8')
    }catch{throw Error('integrity')}
  }
  async function request(path:string,body=''){
    const stamp=String(Date.now())
    const signature=sign(null,Buffer.from(['yazi-v2',path,stamp,sha(body)].join('\n')),key).toString('base64url')
    const response=await transport(endpoint+path,{method:'POST',redirect:'error',body:body||undefined,signal:AbortSignal.timeout(45000),
      headers:{'content-type':'application/json','x-yazi-vocabulary':vocabulary,'x-yazi-key':pub,'x-yazi-signature':signature,'x-yazi-time':stamp}})
    if(!response.ok) throw Error(({401:'clock',403:'pending',409:'conflict',413:'snapshot size'} as Record<number,string>)[response.status]??'remote')
    const parts:Buffer[]=[]
    let size=0
    if(!response.body) throw Error('remote')
    for await(const chunk of response.body){
      if((size+=chunk.length)>limit+65536) throw Error('snapshot size')
      parts.push(Buffer.from(chunk))
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'))
  }
  return {pub,seal,open,request}
}
