import {homedir} from 'node:os'
import {join} from 'node:path'
import {constants,closeSync,fstatSync,lstatSync,openSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {limit} from './archive-input.ts'
import {digest,loadBook,parseBook,type Book} from './lifetime-store.ts'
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
