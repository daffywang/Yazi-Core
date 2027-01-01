// The signed commit names every byte of one complete encrypted envelope.
// Small and existing snapshots continue to use the v2 wire representation.
export const partBytes=1024*1024, maxParts=48
export const maxEnvelope=partBytes*maxParts
export function manifest(sealed:string,sha:(s:string)=>string){
  if(sealed.length>maxEnvelope)throw Error('snapshot size')
  const parts:string[]=[]
  for(let i=0;i<sealed.length;i+=partBytes)parts.push(sha(sealed.slice(i,i+partBytes)))
  return JSON.stringify({format:'split23',bytes:sealed.length,parts})
}
