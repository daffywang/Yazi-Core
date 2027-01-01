// Operator-only, read-only preflight. No bindings to QQ, credentials, SQLite
// or the cloud. Neither an ID nor a name in a file grants a speaker identity.
import { realpathSync } from 'node:fs'
import { limit, requiredFile, readArchive } from './archive-input.ts'
import { parseBook } from './lifetime-store.ts'
import { lifeStats } from './lifetime.ts'
import { sensitive } from './sensitive.ts'
export {readArchive}

const maxRows=50000
const known=['REAL_EVENT','CANON_STORY','CHARACTER_FACT','RELATIONSHIP','PREFERENCE','INSIDE_JOKE']
const excluded=['PLAN','INFERENCE','DRAFT','REJECTED']
const reasons=['格式错误','重复编号','更正关联','排除类型','需核对类型','待确认','缺来源或内容','需检查隐私','需核对范围','候选'] as const
type Reason=typeof reasons[number]
const str=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()
const evidence=(v:unknown)=>str(v)||Array.isArray(v)&&!!v.length&&v.every(str)
const validId=(id:unknown):id is string=>str(id)&&id.trim()===id&&id.length<=128&&!/[\s\p{C}]/u.test(id)
export function preview(text:string){
  if(Buffer.byteLength(text)>limit)throw Error('size')
  const ids=new Set<string>(),dupes=new Set<string>(),changes=new Set<string>()
  const rows:{line:number,item:Record<string,unknown>,id:string,flagged:boolean,revision:boolean}[]=[]
  let line=0
  for(const match of text.matchAll(/[^\n]*\n|[^\n]+$/g)){
    line++
    const raw=match[0].trim()
    if(!raw)continue
    if(rows.length>=maxRows)throw Error('rows')
    let item:Record<string,unknown>={}
    let flagged=false
    try{
      const parsed=JSON.parse(raw,(_k,v)=>{
        if(str(v)&&sensitive.test(v))flagged=true
        return v
      })
      if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))item=parsed
    }catch{}
    const id=validId(item.memory_id)?item.memory_id:''
    if(id&&ids.has(id))dupes.add(id)
    if(id)ids.add(id)
    const refs=Array.isArray(item.supersedes)?item.supersedes:[item.supersedes]
    for(const ref of refs)if(validId(ref))changes.add(ref)
    rows.push({line,item,id,flagged,revision:refs.some(v=>v!=null&&v!=='')})
  }
  if(!rows.length)throw Error('empty')
  const summary=new Map<Reason,{count:number,lines:number[]}>()
  const kinds=new Map<string,number>()
  for(const {line,item,id,flagged,revision} of rows){
    const type=item.memory_type
    const reason:Reason=!id?'格式错误':dupes.has(id)?'重复编号':revision||changes.has(id)?'更正关联':
      !str(type)?'需核对类型':excluded.includes(type)?'排除类型':!known.includes(type)?'需核对类型':
      item.confirmed!==true?'待确认':!str(item.event)||!evidence(item.source)||!evidence(item.source_evidence)?'缺来源或内容':
      flagged?'需检查隐私':item.visibility!==undefined&&item.visibility!=='private'?'需核对范围':'候选'
    const entry=summary.get(reason)??{count:0,lines:[]}
    entry.count++
    if(entry.lines.length<10)entry.lines.push(line)
    summary.set(reason,entry)
    if(reason==='候选'&&str(type))kinds.set(type,(kinds.get(type)??0)+1)
  }
  return [
    '只读预检 · 共 '+rows.length+' 条 · 未写入或上传任何记忆',
    ...reasons.flatMap(reason=>{
      const bucket=summary.get(reason)
      return bucket?[reason+' '+bucket.count+' 条 · 行 '+bucket.lines.join('、')+(bucket.count>10?' 等':'')]:[]
    }),
    ...known.filter(k=>kinds.has(k)).map(k=>'  '+k+' · '+kinds.get(k)+' 条'),
    '候选默认仅私有，仍需核实来源、人物和可见范围。故事设定与真实经历分开核对。'
  ].join('\n')
}

if(import.meta.main??(process.argv[1]&&realpathSync(process.argv[1])===import.meta.filename)){
  try{
    if(process.argv.length!==3)throw Error('args')
    const text=readArchive(process.argv[2])
    if(/"eligible_for_import"\s*:/.test(text)){
      const b=parseBook(text),s=lifeStats(b.rows)
      console.log('只读预检 · 共 '+b.reviewed+' 条 · 私有候选 '+s.total+' 条 · 跳过 '+b.excluded+' 条')
      console.log('亲历 '+s.real+' 条 · 定稿故事 '+s.canon+' 条 · 合并后 '+s.scenes+' 段 · 未写入或上传')
    }else console.log(preview(text))
  }catch{
    console.error('未能预检。请提供非空 UTF-8 JSONL，或含唯一 '+requiredFile+' 的未加密 ZIP。未写入记忆。')
    process.exitCode=1
  }
}
