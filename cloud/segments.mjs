// Only the client can decrypt a snapshot. The commit digest binds the ordered
// part hashes. Old v2 packets continue to live in blocks and at their v2 key.
const unit=1024*1024, max=48
const valid=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const position=x=>Number.isSafeInteger(x)&&x>=0&&x<max
const key=(pub,rev,batch,slot,hash)=>'v23/'+pub+'/'+rev+'/'+batch+'/'+slot+'-'+hash
const stale=(db,pub,rev)=>db.prepare('DELETE FROM segments WHERE pub=? AND rev<=?').bind(pub,rev)
export const removed=stale

export async function stage(env,pub,head,packet,digest,answer,error){
  const {rev,digest:batch,slot,data}=packet
  if(rev!==head.rev+1)return error(409)
  if(!valid(batch)||!position(slot)||typeof data!=='string'||!data.length||data.length>unit)return error(400)
  const prefix='{"rev":'+rev+',"iv":"'
  if(slot===0){
    if(data.length!==unit||!data.startsWith(prefix)||!/^[-_A-Za-z0-9]{16}","box":"[-_A-Za-z0-9]+$/.test(data.slice(prefix.length)))return error(400)
  }else if(!/^(?:[-_A-Za-z0-9]+(?:"})?|"\}|\})$/.test(data))return error(400)
  const hash=await digest(data)
  await env.BACKUPS.put(key(pub,rev,batch,slot,hash),data)
  // A replay of an identical part is harmless. Another payload cannot take
  // its place or update the age of a previously staged version.
  const saved=await env.DB.prepare(`INSERT OR IGNORE INTO segments
    SELECT pub,rev+1,?,?,?,?,? FROM vaults WHERE pub=? AND rev=?`)
    .bind(batch,slot,hash,data,Date.now(),pub,head.rev).run()
  if(!saved.meta.changes){
    const prev=await env.DB.prepare('SELECT hash FROM segments WHERE pub=? AND rev=? AND batch=? AND slot=?')
      .bind(pub,rev,batch,slot).first()
    if(prev?.hash!==hash)return error(409)
  }
  return answer({slot,hash})
}

export async function readPart(env,pub,head,packet,digest,answer,error){
  const {rev,digest:batch,slot,hash,source}=packet
  if(!head.digest||rev!==head.rev||batch!==head.digest)return error(409)
  if(!position(slot)||!valid(hash)||!['pull','recover'].includes(source))return error(400)
  let data
  if(source==='recover'){
    const obj=await env.BACKUPS.get(key(pub,rev,batch,slot,hash))
    if(obj&&obj.size<=unit)data=await obj.text()
  }else{
    const row=await env.DB.prepare('SELECT data FROM segments WHERE pub=? AND rev=? AND batch=? AND slot=? AND hash=?')
      .bind(pub,rev,batch,slot,hash).first()
    data=row?.data
  }
  if(!data||await digest(data)!==hash)return error(503)
  return answer({data})
}
export async function commit(env,pub,head,packet,digest,answer,error,objectName){
  const {rev,manifest}=packet
  if(rev!==head.rev+1)return error(409)
  if(typeof manifest!=='string'||manifest.length>4096)return error(400)
  const {bytes,parts}=JSON.parse(manifest)
  if(!Number.isSafeInteger(bytes)||bytes<=unit||bytes>unit*max||!Array.isArray(parts)||
    parts.length!==Math.ceil(bytes/unit)||!parts.every(valid)||JSON.stringify({format:'split23',bytes,parts})!==manifest)return error(400)
  const batch=await digest(manifest),now=Date.now(),db=env.DB
  const rows=await db.prepare(`SELECT slot,hash,length(data) AS n,staged FROM segments
    WHERE pub=? AND rev=? AND batch=? ORDER BY slot`).bind(pub,rev,batch).all()
  if(rows.results.length!==parts.length||rows.results.some(({slot,hash,n,staged},i)=>
    slot!==i||hash!==parts[i]||n!==Math.min(unit,bytes-i*unit)||staged<now-1800000))return error(409)
  await env.BACKUPS.put(objectName(pub,batch),manifest)
  // Stage writes are immutable and younger than the one-hour sweeper.
  // The CAS and replacement of the old pointer share one D1 transaction.
  const result=await db.batch([
    db.prepare(`UPDATE vaults SET rev=?,digest=?,updated=? WHERE pub=? AND rev=? AND
      (SELECT count(*) FROM segments WHERE pub=? AND rev=? AND batch=?)=?`)
      .bind(rev,batch,now,pub,head.rev,pub,rev,batch,parts.length),
    db.prepare('INSERT OR IGNORE INTO blocks SELECT pub,rev,0,? FROM vaults WHERE pub=? AND rev=? AND digest=?')
      .bind(manifest,pub,rev,batch),
    db.prepare('DELETE FROM blocks WHERE pub=? AND rev<? AND EXISTS(SELECT 1 FROM vaults WHERE pub=? AND rev=?)').bind(pub,rev,pub,rev),
    db.prepare('DELETE FROM segments WHERE pub=? AND rev<? AND EXISTS(SELECT 1 FROM vaults WHERE pub=? AND rev=?)').bind(pub,rev,pub,rev)
  ])
  if(!result[0].meta.changes)return error(409)
  await cleanReplaced(env,pub,head,objectName)
  return answer({rev,digest:batch,updated:now})
}
export async function cleanReplaced(env,pub,head,objectName){
  if(!head.digest)return
  const old=objectName(pub,head.digest)
  const list=await env.BACKUPS.list({prefix:'v23/'+pub+'/'+head.rev+'/'+head.digest+'/',limit:100})
  const keys=list.objects.map(o=>o.key)
  keys.push(old)
  await env.BACKUPS.delete(keys)
}

export async function sweep(env){
  const db=env.DB,cutoff=Date.now()-3600000
  await db.prepare(`DELETE FROM segments WHERE staged<? AND NOT EXISTS
    (SELECT 1 FROM vaults v WHERE v.pub=segments.pub AND v.rev=segments.rev AND v.digest=segments.batch)`).bind(cutoff).run()
  const page=await db.prepare('SELECT data FROM service WHERE name=?').bind('parts-cursor').first()
  const listing=await env.BACKUPS.list({prefix:'v23/',limit:100,...(page?.data?{cursor:page.data}:{})})
  const remove=[],heads=new Map()
  for(const o of listing.objects){
    if(+o.uploaded>=cutoff)continue
    const [,pub,rev,batch,name,extra]=o.key.split('/')
    if(extra!==undefined||!/^[-_A-Za-z0-9]{43}$/.test(pub)||!/^\d+$/.test(rev)||!valid(batch)||!/^\d+-[a-f0-9]{64}$/.test(name))continue
    if(!heads.has(pub))heads.set(pub,await db.prepare('SELECT rev,digest FROM vaults WHERE pub=?').bind(pub).first())
    const live=heads.get(pub)
    if(live&&(String(live.rev)!==rev||live.digest!==batch))remove.push(o.key)
  }
  if(remove.length)await env.BACKUPS.delete(remove)
  if(page||listing.truncated)await db.prepare('INSERT OR REPLACE INTO service VALUES(?,?,?)')
    .bind('parts-cursor',listing.truncated?listing.cursor:'',Date.now()).run()
}
