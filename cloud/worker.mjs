import { stage,commit,readPart,cleanReplaced,removed,sweep } from './segments.mjs'
import { themes, vocabulary } from '../src/themes.ts'

const cap=8*1024*1024, chunk=240000
const enc=new TextEncoder()
const bytes=s=>enc.encode(s)
const un64=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
const digest=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes(s))),n=>n.toString(16).padStart(2,'0')).join('')
const answer=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
const error=status=>answer({error:status},status)
const pattern=/^[A-Za-z0-9_-]{43}$/
const objectName=(pub,hash)=>'v2/'+pub+'/'+hash
async function body(req){
  if(!req.body) return ''
  const reader=req.body.getReader(),decode=new TextDecoder('utf-8',{fatal:true})
  let size=0,value=''
  for(;;){
    const {done,value:part}=await reader.read()
    if(done) return value+decode.decode()
    if((size+=part.length)>cap){await reader.cancel();throw Error('size')}
    value+=decode.decode(part,{stream:true})
  }
}

async function handle(req,env){
  const url=new URL(req.url),path=url.pathname
  if(path==='/health'&&req.method==='GET') return answer({service:'yazi-memory',version:2,transfer:'2.3'})
  if(req.method!=='POST'||url.search||!['/head','/push','/pull','/recover','/graph','/purge','/stage','/commit','/part'].includes(path)) return error(404)
  const pub=req.headers.get('x-yazi-key')??'',stamp=req.headers.get('x-yazi-time')??'',signature=req.headers.get('x-yazi-signature')??''
  if(!pattern.test(pub)||!/^\d{13}$/.test(stamp)||Math.abs(Date.now()-Number(stamp))>90000||!/^[a-zA-Z0-9_-]{86}$/.test(signature)) return error(401)
  const payload=await body(req)
  if(!['/push','/purge','/stage','/commit','/part'].includes(path)&&payload!=='') return error(400)
  const key=await crypto.subtle.importKey('raw',un64(pub),{name:'Ed25519'},false,['verify'])
  const msg=['yazi-v2',path,stamp,await digest(payload)].join('\n')
  if(!await crypto.subtle.verify('Ed25519',key,un64(signature),bytes(msg))) return error(401)
  const db=env.DB
  const head=await db.prepare('SELECT rev,digest,updated FROM vaults WHERE pub=?').bind(pub).first()
  if(!head) return error(403)
  if(path==='/head') return answer(head)
  if(path==='/stage')return stage(env,pub,head,JSON.parse(payload),digest,answer,error)
  if(path==='/commit')return commit(env,pub,head,JSON.parse(payload),digest,answer,error,objectName)
  if(path==='/part')return readPart(env,pub,head,JSON.parse(payload),digest,answer,error)
  if(path==='/graph'){
    const edition=req.headers.get('x-yazi-vocabulary')??'v20a'
    if(edition==='v20a'){
      const old=await db.prepare('SELECT data FROM service WHERE name=?').bind(edition).first()
      if(old) return answer(JSON.parse(old.data))
    }
    // Also bootstrap on an authenticated request, without waiting for cron.
    if(!await db.prepare('SELECT 1 FROM service WHERE name=?').bind(vocabulary).first()) await maintain(env)
    const row=await db.prepare('SELECT data FROM service WHERE name=?').bind(vocabulary).first()
    return answer(row?JSON.parse(row.data):{})
  }
  if(path==='/purge'){
    if(JSON.parse(payload).rev!==head.rev) return error(409)
    const cleared=await db.batch([
      db.prepare("UPDATE vaults SET rev=rev+1,digest='',updated=? WHERE pub=? AND rev=?").bind(Date.now(),pub,head.rev),
      db.prepare('DELETE FROM blocks WHERE pub=? AND rev<=?').bind(pub,head.rev),removed(db,pub,head.rev)
    ])
    if(!cleared[0].meta.changes) return error(409)
    await cleanReplaced(env,pub,head,objectName)
    return answer({rev:head.rev+1})
  }
  if(path==='/push'){
    const pkg=JSON.parse(payload)
    if(pkg.rev!==head.rev+1) return error(409)
    if(!/^[A-Za-z0-9_-]{16}$/.test(pkg.iv)||typeof pkg.box!=='string'||pkg.box.length<24||!/^[A-Za-z0-9_-]+$/.test(pkg.box)||
      JSON.stringify({rev:pkg.rev,iv:pkg.iv,box:pkg.box})!==payload) return error(400)
    const hash=await digest(payload)
    // Stage an immutable, client-encrypted copy before advancing the D1 pointer.
    await env.BACKUPS.put(objectName(pub,hash),payload)
    const now=Date.now(),next=pkg.rev
    const statements=[db.prepare('UPDATE vaults SET rev=?,digest=?,updated=? WHERE pub=? AND rev=?').bind(next,hash,now,pub,head.rev)]
    for(let at=0;at<payload.length;at+=chunk){
      statements.push(db.prepare('INSERT OR IGNORE INTO blocks SELECT pub,rev,?,? FROM vaults WHERE pub=? AND rev=? AND digest=?')
        .bind(at/chunk,payload.slice(at,at+chunk),pub,next,hash))
    }
    statements.push(db.prepare('DELETE FROM blocks WHERE pub=? AND rev<?').bind(pub,next))
    statements.push(removed(db,pub,head.rev))
    const result=await db.batch(statements)
    if(!result[0].meta.changes) return error(409)
    await cleanReplaced(env,pub,head,objectName)
    return answer({rev:next,digest:hash,updated:now})
  }
  if(!head.digest) return error(404)
  let sealed
  if(path==='/recover'){
    const item=await env.BACKUPS.get(objectName(pub,head.digest))
    if(item&&item.size<=cap) sealed=await item.text()
  }else{
    const res=await db.prepare('SELECT data FROM blocks WHERE pub=? AND rev=? ORDER BY slot').bind(pub,head.rev).all()
    sealed=res.results.map(r=>r.data).join('')
  }
  if(!sealed||await digest(sealed)!==head.digest) return error(503)
  if(sealed.startsWith('{"format":"split23",')&&req.headers.get('x-yazi-transfer')!=='23')return error(413)
  return answer({head,sealed})
}

// Only this immutable public catalog is embedded. No chat, ID, preference or
// search phrase is accepted by this job. Cache the neighborhood map in D1.
const save=(env,name,value)=>env.DB.prepare('INSERT OR REPLACE INTO service VALUES(?,?,?)').bind(name,JSON.stringify(value),Date.now()).run()
export async function maintain(env){
  const previous=await env.DB.prepare('SELECT updated FROM service WHERE name=?').bind(vocabulary).first()
  if(!previous){
    const seed=await env.DB.prepare('SELECT data FROM service WHERE name=?').bind('seed-'+vocabulary).first()
    if(!seed){
      const records=[]
      for(let i=0;i<themes.length;i+=10){
        const part=themes.slice(i,i+10)
        const embedding=await env.AI.run('@cf/baai/bge-m3',{text:part.map(t=>t[1])},
          {gateway:{id:'yazi-memory-v2',collectLog:false,skipCache:true}})
        for(const [j,[id]] of part.entries()){
          const values=embedding.data[j]
          if(values.length!==1024) throw Error('dimension')
          records.push({id,values,namespace:vocabulary})
        }
      }
      await env.TOPICS.upsert(records)
      await save(env,'seed-'+vocabulary,{n:records.length})
      return
    }
    const key='progress-'+vocabulary
    const progress=await env.DB.prepare('SELECT data FROM service WHERE name=?').bind(key).first()
    const graph=progress?JSON.parse(progress.data):{}
    for(const [id] of themes.filter(([id])=>!graph[id]).slice(0,24)){
      const near=await env.TOPICS.queryById(id,{namespace:vocabulary,topK:5,returnValues:false,returnMetadata:'none'})
      if(!near.matches.some(x=>x.id===id)) break
      graph[id]=near.matches.filter(m=>m.id!==id&&m.score>0.42).slice(0,3).map(m=>[m.id,Math.round(1000*m.score)])
    }
    if(Object.keys(graph).length===themes.length){
      await save(env,vocabulary,graph)
      await env.DB.prepare('DELETE FROM service WHERE name=?').bind(key).run()
    }else if(Object.keys(graph).length) await save(env,key,graph)
  }
  // Remove orphaned uploads left by interrupted or racing commits. Keep
  // current objects, and keep unrecognized keys for operator investigation.
  const objects=await env.BACKUPS.list({prefix:'v2/',limit:100})
  for(const item of objects.objects){
    if(+item.uploaded>Date.now()-3600000) continue
    const [,pub,hash]=item.key.split('/')
    const head=await env.DB.prepare('SELECT digest FROM vaults WHERE pub=?').bind(pub).first()
    if(head&&hash!==head.digest) await env.BACKUPS.delete(item.key)
  }
  await sweep(env)
  await save(env,'heartbeat',{ok:true})
}
export default {
  async fetch(req,env){
    try{return await handle(req,env)}catch(e){return error(e instanceof SyntaxError?400:e.message==='size'?413:503)}
  },
  async scheduled(_event,env){
    try{await maintain(env)}catch(e){
      const kind=/dimension/.test(e.message)?'dimension':/vector|index|queryById/i.test(e.message)?'vector':/ai|gateway|model/i.test(e.message)?'embedding':'maintenance'
      await save(env,'heartbeat',{ok:false,kind,reason:String(e.message).slice(0,150)})
      throw Error(kind)
    }
  }
}
