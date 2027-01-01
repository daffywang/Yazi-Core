import { createRequire } from 'node:module'
import type { ImageBytes } from './qq-image.ts'

// Only for digest-checked character sheets. QQ attachments never enter the
// decoder. Keep these imports lazy so --status can run before an npm upgrade.
const load=createRequire(import.meta.url)
type Raster={width:number,height:number,data:Buffer}
export function castBoard(sheets:readonly ImageBytes[]):ImageBytes|undefined{
  if(!sheets.length) return
  if(sheets.length===1) return sheets[0]
  if(sheets.length>3) throw Error('unexpected cast')
  const {PNG}=load('pngjs') as {PNG:{sync:{read:(bytes:Buffer)=>Raster}}}
  const jpeg=load('jpeg-js') as typeof import('jpeg-js')
  const rows=sheets.map(({ext,bytes})=>{
    if(ext!=='png'||bytes.length<24||bytes.readUInt32BE(16)>1536||bytes.readUInt32BE(20)>1086)
      throw Error('invalid sheet')
    const row=PNG.sync.read(bytes)
    if(row.width%2||row.height%2) throw Error('unexpected sheet dimensions')
    return row
  })
  // Preserve all three views and original proportions. Each 2x2 block of the
  // opaque source becomes one pixel. White gutters separate the characters.
  const gap=16
  const width=Math.max(...rows.map(row=>row.width/2))
  const height=rows.reduce((h,row)=>h+row.height/2,0)+gap*(rows.length-1)
  const data=Buffer.alloc(width*height*4,255)
  let top=0
  for(const row of rows){
    const left=Math.floor((width-row.width/2)/2)
    const src=row.data,stride=row.width*4
    for(let y=0;y<row.height/2;y++){
      let start=y*2*stride,offset=((top+y)*width+left)*4
      for(let x=0;x<row.width/2;x++,start+=8,offset+=4){
        for(let channel=0;channel<3;channel++){
          const i=start+channel
          data[offset+channel]=(src[i]+src[i+4]+src[i+stride]+src[i+stride+4]+2)>>2
        }
      }
    }
    top+=row.height/2+gap
  }
  return {ext:'jpg',bytes:jpeg.encode({width,height,data},92).data}
}
