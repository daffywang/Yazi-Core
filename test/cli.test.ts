import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('CLI smoke test with isolated local model stub and fresh processes', {timeout:12000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'yazi-cli-'))
  const server=createServer(async(req,res)=>{
    if(req.url==='/api/tags') return res.end(JSON.stringify({models:[{name:'qwen3:8b'}]}))
    if(req.url!=='/api/chat') return res.writeHead(404).end()
    let body=''
    for await(const chunk of req) body+=chunk
    const {messages}=JSON.parse(body)
    const facts=messages.length>2?JSON.parse(messages[1].content.slice(messages[1].content.indexOf('['))):[]
    res.end(JSON.stringify({message:{content:JSON.stringify({reply:facts.join(',')||'empty'})}}))
  })
  t.after(()=>{server.close();rmSync(dir,{recursive:true,force:true})})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const addr=server.address()
  if(!addr||typeof addr==='string') throw Error('missing port')
  const port=addr.port
  async function run(line:string){
    const child=spawn(process.execPath,['--input-type=module','-e',`
      const request=globalThis.fetch
      globalThis.fetch=(url,opts)=>request(url.replace('127.0.0.1:11434','127.0.0.1:${port}'),opts)
      await import('./src/chat.ts')
    `],{env:{...process.env,YAZI_DATA_DIR:dir},timeout:5000})
    let output=''
    child.stdout.on('data',b=>{output+=b})
    child.stdin.end(line+'\n/quit\n')
    assert.equal((await once(child,'close'))[0],0)
    return output
  }
  assert.match(await run('记住群约定：周三集合'),/已保存/)
  assert.match(await run('哪天集合？'),/周三集合/)
  assert.match(await run('忘记群约定 1'),/已删除/)
  assert.match(await run('哪天集合？'),/empty/)
})
