import { isIP } from 'node:net'

// Only the hosted reader sees links. No incoming link is opened by the Mac.
export function publicPage(input:unknown):string|undefined{
  if(typeof input!=='string'||input.length>300||!/^https:\/\//i.test(input)||
    /[\s\\<>\p{Cc}\p{Cf}]/u.test(input)||!URL.canParse(input)) return
  const url=new URL(input)
  const host=url.hostname.replace(/\.$/,'')
  if(url.protocol!=='https:'||url.port||url.username||url.password||isIP(host)||
    !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/i.test(host)||
    /\.(?:local|lan|internal|localhost|home|arpa|onion|test|invalid|corp|intranet|private|nip\.io|sslip\.io)$/i.test(host)) return
  // Drop fragments and tracking parameters, reject nonpublic/signed links.
  url.hash=''
  for(const key of [...url.searchParams.keys()]){
    if(/^(utm_.*|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key)
    else if(!/^(?:page|lang|locale|v|id|hl|p|article|ref|version)$/i.test(key)||
      url.searchParams.getAll(key).some(v=>!/^[\w.-]{1,50}$/.test(v))) return
  }
  let path
  try{path=decodeURIComponent(url.pathname)}catch{return}
  if(/(?:^|\/)(?:oauth|auth|login|logout|reset|confirm|invite|unsubscribe|account|private|callback|session|token|share)(?:\/|$)|@|[\p{Cc}\\]|[a-zA-Z0-9_-]{64,}/iu.test(path)) return
  if(url.href.length<=300) return url.href
}

export function pageRequest(text:string,previous?:string[]){
  const links=text.match(/(?:https?:\/\/|file:\/\/|ftp:\/\/)[^\s<>"，。！？、；）】」]+/gi)
  if(links){
    const url=publicPage(links[0].replace(/[).,;]+$/,''))
    if(links.length!==1||!url) return {notice:'请只发一个公开的 HTTPS 网页，去掉登录信息、私密参数和短期授权。'}
    return {url,query:text.replace(links[0],'').trim()||'概括原文重点与关键依据'}
  }
  const m=/(?:打开|读一下|点开|看看|阅读|展开|总结|看一下|看下|查看|读读|细读|读)\s*(?:第\s*)?([一二三123])?\s*(?:条|篇|个)?(?:的)?(?:链接|原文|网页|来源|报道|文章)|(?:打开|点开|阅读|展开|读一下|看看|读读|读)\s*第([一二三123])[条篇个]/.exec(text)
  if(m&&!/搜索|搜一下|网上查|上网查/.test(text)){
    const index=m[1]||m[2]||'1'
    const url=previous?.[Number(index)?Number(index)-1:'一二三'.indexOf(index)]
    if(url) return {url,query:text}
    if(m[1]||m[2]||/^(?:看看|打开|阅读|读一下|读读|读)(?:原文|网页|链接)[。！？?]?$/.test(text))
      return {notice:'这个窗口没有对应的近期来源，请发公开链接或先让我搜索。'}
  }
}
