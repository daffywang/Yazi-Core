import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline/promises'
import {Writable} from 'node:stream'

export async function readMacCode(){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('mac-confirm')
  console.log('只允许已核对的蛤蟆子主私聊控制 8 小时。可以查询电量、调整音量、打开计算器和时钟。')
  console.log('请在本人 QQ 私聊发送「生成Mac令牌」，粘贴最后一行 M- 开头的令牌并按回车。输入不会显示。')
  const sink=new Writable({write(_chunk,_enc,done){done()}})
  const reader=createInterface({input:process.stdin,output:sink,terminal:true,historySize:0})
  const stop=new AbortController()
  reader.on('SIGINT',()=>stop.abort())
  try{return (await reader.question('',{signal:AbortSignal.any([stop.signal,AbortSignal.timeout(300000)])})).trim()}
  catch{return ''}
  finally{reader.close();sink.end()}
}

// This temporary listener serves no album or chat data. Only the browser
// holding the random launch fragment can redeem a private QQ token.
export async function serveEntrance(redeem:(code:string)=>string|undefined){
  const key=randomBytes(32).toString('hex')
  const result=Promise.withResolvers<string|undefined>()
  let origin='',attempts=0,done=false
  const server=createServer(async(req,res)=>{
    const answer=(status:number,body='')=>{
      res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
        'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"})
      res.end(body)
    }
    try{
      if(done||!origin||'http://'+req.headers.host!==origin||req.socket.remoteAddress!=='127.0.0.1')return answer(403)
      if(req.method==='GET'&&req.url==='/')return answer(200,`<!doctype html><html lang="zh"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1"><title>鸭仔小屋 · 认个朋友</title>
        <style>body{background:#faf6ec;color:#24231f;font:17px/1.7 system-ui;margin:12vh auto;max-width:23em;padding:1.5em}
        h1{font-size:1.65em}input,button{box-sizing:border-box;width:100%;font:inherit;border:1px solid #beb79f;border-radius:12px;padding:.7em 1em}
        button{margin-top:12px;background:#ffbd48;color:#231c12;cursor:pointer;border:none}b{white-space:nowrap}</style>
        <main><h1>Nie～你来啦！</h1><p>在已关联的 QQ 私聊对鸭仔说<b>「生成网页令牌」</b>。把最后一行粘贴到这里，五分钟内有效。</p>
        <form autocomplete="off"><input type="password" aria-label="网页令牌" autocomplete="off" required maxlength="40" placeholder="W- 开头的令牌">
        <button>进入鸭仔小屋</button></form><p role="status"></p></main>
        <script>const key=location.hash.slice(1);history.replaceState(null,'','/')
        const form=document.querySelector('form'),field=document.querySelector('input'),notice=document.querySelector('[role=status]')
        form.onsubmit=async e=>{e.preventDefault();const value=field.value.trim();field.value=''
          try{const r=await fetch('/enter',{method:'POST',headers:{'X-Yazi-Entry':key},body:value})
            if(!r.ok)throw Error()
            form.remove();notice.textContent='已确认，请在本机新打开的页面继续。'
          }catch{notice.textContent='令牌无效、已过期或入口已关闭，请重新申请。'}}
        </script></html>`)
      if(req.url!=='/enter'||req.method!=='POST'||req.headers.origin!==origin||req.headers['x-yazi-entry']!==key)return answer(403)
      let body=''
      for await(const chunk of req){body+=chunk;if(body.length>64)return answer(400)}
      if(done||attempts>=5)return answer(403)
      attempts++
      const session=/^W-[0-9a-f]{32}$/.test(body)?redeem(body):undefined
      answer(session?204:403)
      if(session||attempts>=5)finish(session)
    }catch{answer(400)}
  })
  const finish=(session?:string)=>{
    if(done)return
    done=true
    clearTimeout(timer)
    server.close()
    result.resolve(session)
  }
  server.requestTimeout=10000
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address=server.address()
  if(!address||typeof address==='string')throw Error('loopback')
  origin='http://127.0.0.1:'+address.port
  const timer=setTimeout(finish,300000)
  return {origin,url:origin+'/#'+key,close:()=>finish(),session:result.promise}
}

export async function enterWeb(redeem:(code:string)=>string|undefined){
  const gate=await serveEntrance(redeem)
  console.log('请在本人 QQ 私聊申请网页令牌，回到本机网页输入。请勿分享此链接。\n'+gate.url)
  if(process.platform==='darwin')spawn('/usr/bin/open',[gate.url],{stdio:'ignore'}).on('error',()=>{})
  return gate.session
}
