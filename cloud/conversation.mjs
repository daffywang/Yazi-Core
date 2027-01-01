import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto'
import {Buffer} from 'node:buffer'

export const ttl=600000

// The standby model can see this short exchange, never the Mac archive.
export class Conversation {
  constructor(store,secret,route){
    this.store=store
    this.key=Buffer.from(hkdfSync('sha256',secret,route,'yazi-standby-chat-v22',32))
    store.sql.exec('CREATE TABLE IF NOT EXISTS turns(bucket TEXT PRIMARY KEY,until_ms INTEGER NOT NULL,packet TEXT NOT NULL)')
  }
  clear(bucket){this.store.sql.exec('DELETE FROM turns WHERE bucket=?',bucket)}
  read(bucket,now=Date.now()){
    const row=this.store.sql.exec('SELECT * FROM turns WHERE bucket=?',bucket).toArray()[0]
    if(!row) return []
    try{
      const bytes=Buffer.from(row.packet,'base64')
      const dec=createDecipheriv('aes-256-gcm',this.key,bytes.subarray(0,12))
      dec.setAAD(Buffer.from(bucket+':'+row.until_ms))
      dec.setAuthTag(bytes.subarray(-16))
      const list=JSON.parse(Buffer.concat([dec.update(bytes.subarray(12,-16)),dec.final()]).toString())
      const valid=list.filter(t=>t.at<=now&&t.at+ttl>now).slice(-4)
      if(valid.length!==list.length)this.write(bucket,valid)
      return valid
    }catch{this.clear(bucket);return []}
  }
  async append(bucket,question,reply,now=Date.now()){
    const list=this.read(bucket,now).slice(-3)
    list.push({at:now,question,reply})
    this.write(bucket,list)
    await this.schedule()
  }
  write(bucket,list){
    if(!list.length){this.clear(bucket);return}
    const until=Math.min(...list.map(t=>t.at))+ttl
    const iv=randomBytes(12),enc=createCipheriv('aes-256-gcm',this.key,iv)
    enc.setAAD(Buffer.from(bucket+':'+until))
    const packet=Buffer.concat([iv,enc.update(Buffer.from(JSON.stringify(list))),enc.final(),enc.getAuthTag()]).toString('base64')
    this.store.sql.exec('INSERT OR REPLACE INTO turns VALUES(?,?,?)',bucket,until,packet)
  }
  async schedule(){
    const now=Date.now()
    for(const row of this.store.sql.exec('SELECT bucket FROM turns WHERE until_ms<=?',now).toArray())
      this.read(row.bucket,now)
    const next=this.store.sql.exec('SELECT min(until_ms) AS due FROM turns').toArray()[0].due
    if(next) await this.store.setAlarm(next)
  }
}
