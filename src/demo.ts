import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Core } from './core.ts'
import { dispatch } from './qq.ts'
import assert from 'node:assert/strict'

const dir=mkdtempSync(join(tmpdir(),'yazi-demo-'))
const open=()=>new Core({
  bot:'demo',groups:['球友群','读书群'],role:'demo',path:join(dir,'demo.sqlite'),
  model:async ({facts})=>facts.join('、')||'本群还没有相关记录。'
})
let core=open()
let n=0
async function say(who:string,content:string,group='球友群'){
  console.log(group+' / '+who+' > '+content)
  const d={group_openid:group,author:{member_openid:who},id:String(++n),content}
  let reply=''
  const state=await dispatch(core,'demo',{t:'GROUP_AT_MESSAGE_CREATE',d},async(to,text)=>{
    assert.equal(to.group,group)
    assert.equal(to.message,d.id)
    reply=text
    console.log('鸭仔 > '+text)
  })
  assert.equal(state,'sent')
  return reply
}
try{
  console.log('离线演示 · 模拟 QQ 和模型，使用真实 SQLite')
  assert.match(await say('甲','记住群约定：周六三点打球'),/#1/)
  assert.match(await say('乙','何时打球？'),/周六/)
  core.close()
  core=open()
  console.log('--- 重新打开数据库 ---')
  assert.match(await say('乙','何时打球？'),/周六/)
  assert.doesNotMatch(await say('甲','何时打球？','读书群'),/周六/)
  assert.match(await say('乙','查看主人私人日程'),/权限/)
  assert.match(await say('乙','忘记群约定 1'),/无权/)
  assert.match(await say('甲','忘记群约定 1'),/已删除/)
  assert.doesNotMatch(await say('乙','何时打球？'),/周六/)
}finally{
  core.close()
  rmSync(dir,{recursive:true,force:true})
}
