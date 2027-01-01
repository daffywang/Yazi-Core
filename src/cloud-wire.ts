import {partBytes,maxEnvelope,manifest} from './snapshot-parts.ts'
import { vocabulary } from './themes.ts'
import { createCipheriv,createDecipheriv,createHash,createPrivateKey,createPublicKey,hkdfSync,randomBytes,sign } from 'node:crypto'
import { gzip,gunzip } from 'node:zlib'
import { promisify } from 'node:util'

const encode=promisify(gzip),decode=promisify(gunzip)
export const endpoint='https://yazi-memory-v2.yazi-studio-6d7e87.workers.dev'
export const sha=(text:string)=>createHash('sha256').update(text).digest('hex')
export type Head={rev:number,digest:string,updated:number}
export const newSecret=()=>randomBytes(32).toString('base64url')
export type Resume={next:number,accepted:(next:number)=>void}
const responseLimit=8*1024*1024

export function client(secret:string,transport:typeof fetch=fetch){
  const master=Buffer.from(secret,'base64url')
  if(master.length!==32||master.toString('base64url')!==secret) throw Error('recovery')
  const derive=(purpose:string)=>Buffer.from(hkdfSync('sha256',master,'yazi-memory-v2',purpose,32))
  const boxKey=derive('archive'),fileKey=derive('recovery-file-v1')
  const key=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),derive('device')]),format:'der',type:'pkcs8'})
  const pub=createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32).toString('base64url')
  const context=(rev:number,file:boolean)=>Buffer.from((file?'yazi-file-v1/':'yazi-memory-v2/')+pub+'/'+rev)
  async function encrypt(data:string,rev:number,file:boolean){
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',file?fileKey:boxKey,iv)
    cipher.setAAD(context(rev,file))
    if(Buffer.byteLength(data)>96*1024*1024) throw Error('snapshot size')
    const encrypted=Buffer.concat([cipher.update(await encode(data)),cipher.final(),cipher.getAuthTag()])
    const payload=JSON.stringify({rev,iv:iv.toString('base64url'),box:encrypted.toString('base64url')})
    if(payload.length>maxEnvelope) throw Error('snapshot size')
    return payload
  }
  const seal=(data:string,rev:number)=>encrypt(data,rev,false)
  async function open(payload:string,head:Head){
    if(!head.rev||payload.length>maxEnvelope||
      (sha(payload)!==head.digest&&(payload.length<=partBytes||sha(manifest(payload,sha))!==head.digest))) throw Error('integrity')
    return decrypt(payload,head.rev,false)
  }
  async function decrypt(payload:string,rev:number,file:boolean){
    try{
      const packet=JSON.parse(payload)
      if(packet.rev!==rev)throw Error()
      if(file&&JSON.stringify({rev,iv:packet.iv,box:packet.box})!==payload)throw Error()
      const iv=Buffer.from(packet.iv,'base64url'),box=Buffer.from(packet.box,'base64url')
      if(iv.length!==12||box.length<17||iv.toString('base64url')!==packet.iv||box.toString('base64url')!==packet.box) throw Error()
      const decipher=createDecipheriv('aes-256-gcm',file?fileKey:boxKey,iv)
      decipher.setAAD(context(rev,file))
      decipher.setAuthTag(box.subarray(-16))
      const compressed=Buffer.concat([decipher.update(box.subarray(0,-16)),decipher.final()])
      return (await decode(compressed,{maxOutputLength:96*1024*1024})).toString('utf8')
    }catch{throw Error('integrity')}
  }
  // Offline files have their own key and authenticated context, and cannot
  // be exchanged with signed cloud packets. Even the export date is sealed.
  const sealFile=(data:string)=>encrypt(data,1,true)
  async function openFile(payload:string){
    if(!payload||payload.length>maxEnvelope)throw Error('integrity')
    return decrypt(payload,1,true)
  }
  async function request(path:string,body=''){
    const stamp=String(Date.now())
    const signature=sign(null,Buffer.from(['yazi-v2',path,stamp,sha(body)].join('\n')),key).toString('base64url')
    const response=await transport(endpoint+path,{method:'POST',redirect:'error',body:body||undefined,signal:AbortSignal.timeout(45000),
      headers:{'content-type':'application/json','x-yazi-transfer':'23','x-yazi-vocabulary':vocabulary,'x-yazi-key':pub,'x-yazi-signature':signature,'x-yazi-time':stamp}})
    if(!response.ok) throw Error(({401:'clock',403:'pending',409:'conflict',413:'snapshot size'} as Record<number,string>)[response.status]??'remote')
    const parts:Buffer[]=[]
    let size=0
    if(!response.body) throw Error('remote')
    for await(const chunk of response.body){
      if((size+=chunk.length)>responseLimit+65536) throw Error('snapshot size')
      parts.push(Buffer.from(chunk))
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'))
  }
  async function upload(sealed:string,rev:number,current:()=>boolean=()=>true,resume?:Resume):Promise<Head>{
    const multi=sealed.length>partBytes
    const content=multi?manifest(sealed,sha):sealed,digest=sha(content)
    const guard=()=>{if(!current())throw Error('changed')}
    if(multi){
      const next=resume?.next??0
      if(!Number.isSafeInteger(next)||next<0||next>Math.ceil(sealed.length/partBytes))throw Error('integrity')
      for(let offset=next*partBytes;offset<sealed.length;offset+=partBytes){
        guard()
        const slot=offset/partBytes,data=sealed.slice(offset,offset+partBytes)
        const result=await request('/stage',JSON.stringify({rev,digest,slot,data}))
        if(result.slot!==slot||result.hash!==sha(data))throw Error('integrity')
        resume?.accepted(slot+1)
      }
    }
    guard()
    const updated=multi?await request('/commit',JSON.stringify({rev,manifest:content})):await request('/push',content)
    if(updated.rev!==rev||updated.digest!==digest)throw Error('integrity')
    return updated
  }
  async function download(source:'pull'|'recover',head:Head){
    const copy=await request('/'+source)
    if(copy.head?.rev!==head.rev||copy.head.digest!==head.digest)throw Error('conflict')
    if(typeof copy.sealed!=='string'||sha(copy.sealed)!==head.digest)throw Error('integrity')
    if(!copy.sealed.startsWith('{"format":"split23",'))return open(copy.sealed,head)
    const {bytes,parts}=JSON.parse(copy.sealed)
    if(!Number.isSafeInteger(bytes)||bytes<=partBytes||bytes>maxEnvelope||
       !Array.isArray(parts)||parts.length!==Math.ceil(bytes/partBytes))throw Error('integrity')
    const result:string[]=[]
    for(const [slot,hash] of parts.entries()){
      const {data}=await request('/part',JSON.stringify({rev:head.rev,digest:head.digest,source,slot,hash}))
      if(typeof data!=='string'||data.length!==Math.min(partBytes,bytes-slot*partBytes)||sha(data)!==hash)throw Error('integrity')
      result.push(data)
    }
    return open(result.join(''),head)
  }
  // Separate purpose and fixed endpoint. The device private key never leaves the Keychain-backed client.
  function signPair(body:string,now=Date.now()){
    const stamp=String(now)
    const bytes=Buffer.from(['yazi-qq-standby/device-enrollment/v1',stamp,sha(body)].join('\n'))
    return {'x-yazi-time':stamp,'x-yazi-signature':sign(null,bytes,key).toString('base64url')}
  }
  return {pub,seal,open,sealFile,openFile,request,upload,download,signPair}
}
