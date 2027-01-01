import {clean,extract} from './friend-signals.ts'
import {trimReaction} from './episode.ts'
import {safe} from './listening.ts'

export const continuation=/^(?:后来|然后|接着|之后|最后|紧接着|再后来)[，, ]*/
export const noSave=/^(?:这次|这段|这件事)(?:先)?(?:别记|别存|不记|不要记住|不要记|别保存|不要保存)(?:了)?$|^只听不记$/

// Each clause must independently pass the ordinary first-person filter.
// A synthetic subject is used only to check an elliptical verb and is never
// stored. Reject the entire candidate on uncertainty, edits or a gap.
export function mergeEpisode(lines:string[],held=false){
  if(lines.length<2)return
  const pieces=lines.map(s=>trimReaction(clean(s)))
  const body=pieces.join('；')
  if(body.length>200||pieces.some(s=>!safe(s)||/[；;「」“”"]|别记|不要记|保密|私下|不对|说错|更正|改成|取消|没法|可能|假如|比如|假设|打算|听说|转述|他问|她问/.test(s)))return
  // Only within a single explicit handover can a location and an
  // unfinished verb phrase be joined without an intervening reply.
  if(held&&pieces.length===2&&/我(?:今天|昨天|前天|刚刚|上周|上周末)?(?:和|跟|与)(?:师傅猫|蛤蟆子|鸭仔)在[\p{Script=Han}A-Za-z]{2,12}$/u.test(pieces[0])&&
    /^一起(?:吃|喝|拍|玩|看|买|逛|骑|爬|打卡)/.test(pieces[1])&&!extract(pieces[0])){
    const completed=extract(pieces.join(''))
    if(completed?.kind==='经历')return completed
    return
  }
  const first=extract(pieces[0])
  if(first?.kind!=='经历'||!pieces[0].includes('我'))return
  for(const piece of pieces.slice(1)){
    const shared=held&&/(?:我们|我(?:今天|昨天|前天|刚刚|上周|上周末)?(?:和|跟|与)(?:师傅猫|蛤蟆子|鸭仔))/.test(pieces[0])&&/^我们(?:在|又|还|一起)/.test(piece)
    if(!shared&&!continuation.test(piece))return
    const clause=piece.replace(continuation,'')
    const explicit=/^(?:我|咱|师傅猫和我|蛤蟆子和我)/.test(clause)
    if(!explicit&&!/^(?:又|还|一起|顺便)?(?:吃|喝|拍|看|玩|去了|跑|买|打卡|逛|坐|爬|骑|练|合影|合照|学会|完成|赢了)/.test(clause))return
    if(extract(explicit?clause:'我'+clause)?.kind!=='经历')return
  }
  return {kind:'经历' as const,subject:first.subject,body}
}
