import {homedir} from 'node:os'
import {join} from 'node:path'
import {closeSync,constants,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,writeFileSync} from 'node:fs'

// IDs only. Never copy album contents, account IDs, QQ credentials or
// recovery files into this user-facing folder.
export const defaults=[
  'F01','F02','F03','F06','F07','F08','F09','F13','F16','F19',
  'K01','K03','K04','YC001','R1','X10','T1','H1'
]
export function preferences(home=homedir()){
  const root=join(home,'Yazi'),path=join(root,'keep.txt')
  try{
    if(!lstatSync(root,{throwIfNoEntry:false}))mkdirSync(root,{mode:0o700})
    const dir=lstatSync(root)
    if(!dir.isDirectory()||dir.uid!==process.getuid!()||(dir.mode&0o022))throw Error('folder')
    if(!lstatSync(path,{throwIfNoEntry:false})){
      const message='# 离线常驻的相册编号，一行一个。更改后运行 bash scripts/mac-qq.sh --cloud-album 生效。\n'
      writeFileSync(path,message+defaults.join('\n')+'\n',{flag:'wx',mode:0o600})
    }
    const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try{
      const file=fstatSync(fd)
      if(!file.isFile()||file.uid!==process.getuid!()||file.nlink!==1||(file.mode&0o022)||file.size>512000)
        throw Error('folder')
      const ids=readFileSync(fd,'utf8').split(/\r?\n/).map(s=>s.split('#')[0].trim()).filter(Boolean)
      if(!ids.length||ids.some(id=>!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(id)))throw Error('selection')
      return new Set(ids)
    }finally{closeSync(fd)}
  }catch(err){
    if(err instanceof Error&&err.message==='selection')throw err
    throw Error('folder')
  }
}
