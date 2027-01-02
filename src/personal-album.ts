import {createHash,randomUUID} from 'node:crypto'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {mkdirSync,fchmodSync,linkSync,unlinkSync,constants,closeSync,fstatSync,lstatSync,openSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {limit} from './archive-input.ts'
import {digest,loadBook,parseBook,portableRows,type Book} from './lifetime-store.ts'
import {voiceLine,type Life} from './lifetime.ts'

// Pin this one migration to the reviewed, parsed edition. Don't commit its
// records, trust a download name or silently ingest a different private file.
export const edition='43c9b6ee336d68099293ddb0a87bcd2c82ae55aba061832adec5635171909754'
export const size=79
export function complete(rows:Life[]){
  return rows.length===size&&digest({rows,reviewed:size,excluded:0,suppressed:0})===edition
}
export function publishedAlbum(home=homedir(),expected=edition,selected?:string):Book{
  function check(path:string){
    try{
      const stat=lstatSync(path)
      if(!stat.isFile()||stat.size>limit)return
      const book=/\.(?:jsonl|html)$/i.test(path)?loadBook(path):
        parseBook(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path)))
      if(!book.excluded&&digest(book)===expected)return book
    }catch{}
  }
  if(selected!==undefined){
    const chosen=check(selected)
    if(!chosen)throw Error('edition-selected')
    return chosen
  }
  for(const dir of [join(home,'Downloads'),join(home,'Yazi')]){
    let names:string[]
    try{names=readdirSync(dir)}catch{continue}
    for(const name of names){
      if(!/^(?:Yazi-Album-79(?:[ _-]?\(\d+\)|[ _-]\d+)?\.jsonl(?:\.txt)?|Yazi-4\.0(?:[ _-]?\(\d+\)|[ _-]\d+)?\.html)$/i.test(name))continue
      const book=check(join(dir,name))
      if(book)return book
    }
  }
  throw Error('edition-missing')
}

// The private full edition stays in the encrypted snapshots. The human-readable
// desk copy follows keep.txt, including when a custom selection is smaller.
export function deskCopy(rows:Life[],keep:Set<string>,home=homedir()){
  const root=join(home,'Yazi'),folder=lstatSync(root)
  if(!folder.isDirectory()||folder.uid!==process.getuid!()||(folder.mode&0o022))throw Error('desk')
  const notes=rows.filter(row=>keep.has(row.id))
  if(notes.length!==keep.size||!notes.length||notes.length>=rows.length)throw Error('desk')
  const text=['# 鸭仔的常驻回忆',
    '我在这里留了 '+notes.length+' 条。我的完整相册有 '+rows.length+' 条，在 QQ 私聊里问我「翻翻旧相册」就能核对。',
    ...notes.map(r=>'## '+r.title+'\n\n'+voiceLine(r)),
    '---','私人副本 · 仅反映导入时的选择。相册更新或删除后请一并处理这份副本。'].join('\n\n')+'\n'
  const key=digest({rows:notes,reviewed:notes.length,excluded:0,suppressed:0}).slice(0,10)
  const path=join(root,'鸭仔的常驻回忆-'+key+'.md')
  try{
    if(!lstatSync(path,{throwIfNoEntry:false}))writeFileSync(path,text,{flag:'wx',mode:0o600})
    const fd=openSync(path,constants.O_NOFOLLOW|constants.O_RDONLY|constants.O_NONBLOCK)
    try{
      const f=fstatSync(fd)
      if(!f.isFile()||f.uid!==process.getuid!()||f.nlink!==1||(f.mode&0o077)||f.size!==Buffer.byteLength(text)||
        readFileSync(fd,'utf8')!==text)throw Error('desk')
    }finally{closeSync(fd)}
  }catch{throw Error('desk')}
  return path
}

// Only an explicit list supplied locally by the operator. Refuse unknown
// editions, partial or duplicate selections, and non-episode records.
export function reviewedRoomIds(rows:Life[],ids:string[]){
  const legacy=rows.length===71&&digest({rows,reviewed:rows.length,excluded:0,suppressed:0})===
    '0dc875040d93cb5a5d45d29d6adf2e82dd7d3f0a4cd517ba0d7a79ba04026491'
  if(!legacy&&!complete(rows)||!ids.length||new Set(ids).size!==ids.length||
    ids.some(id=>!rows.some(r=>r.id===id&&['REAL_EVENT','CANON_STORY'].includes(r.type))))
    throw Error('room-edition')
  return ids
}

// Keep the original bytes when the released download is still present.
// Otherwise reconstruct the importable JSONL from the fully hydrated book.
// A previous copy or user edit is never replaced.
export function fileAlbum(rows:Life[],home=homedir()){
  if(!complete(rows))throw Error('edition-missing')
  const name='Yazi-Album-79.jsonl'
  const dir=join(home,'Yazi'),path=join(dir,name)
  mkdirSync(dir,{recursive:true,mode:0o700})
  const folder=lstatSync(dir)
  if(!folder.isDirectory()||folder.uid!==process.getuid!()||(folder.mode&0o022))throw Error('desk')
  const check=(buf:Buffer)=>{
    const book=parseBook(new TextDecoder('utf-8',{fatal:true}).decode(buf))
    if(book.excluded||!complete(book.rows))throw Error('desk')
  }
  if(!lstatSync(path,{throwIfNoEntry:false})){
    let buf=Buffer.from(portableRows(rows).map(row=>JSON.stringify(row)).join('\n')+'\n')
    try{
      const input=join(home,'Downloads',name),stat=lstatSync(input)
      if(stat.isFile()&&stat.size<=limit){
        const raw=readFileSync(input)
        if(createHash('sha256').update(raw).digest('hex')==='cbd346cbee6da1d8d7c061da5f8e1da3dff0f132a92b3450f64dd9cd2b073577')buf=raw
      }
    }catch{} // The Downloads folder can be inaccessible to a Mac service.
    check(buf)
    const tmp=join(dir,'.album-'+randomUUID())
    writeFileSync(tmp,buf,{mode:0o600,flag:'wx',flush:true})
    try{linkSync(tmp,path)}finally{unlinkSync(tmp)}
  }
  const fd=openSync(path,constants.O_NOFOLLOW|constants.O_RDONLY|constants.O_NONBLOCK)
  try{
    const stat=fstatSync(fd)
    if(!stat.isFile()||stat.size>limit||stat.uid!==process.getuid!()||stat.nlink!==1)throw Error('desk')
    check(readFileSync(fd))
    if((stat.mode&0o777)!==0o600)fchmodSync(fd,0o600)
  }finally{closeSync(fd)}
  return path
}
