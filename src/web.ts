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

type PageRequest={query?:string,notice?:string,url?:string,urls?:string[],slots?:number[]}
const compare=/对比|比较|区别|异同|分歧|不同|更可信|差异|compare|differences?/i
const indexOf=(n:string)=>Number(n)||' 一二三'.indexOf(n)
const missing='这个窗口没有对应的近期来源，请发公开链接或先让我搜索。'
const distinct=(urls:string[])=>new Set(urls.map(url=>url.replace(/\/$/,''))).size===urls.length

export function pageRequest(text:string,previous?:string[]):PageRequest|undefined{
  const links=text.match(/(?:https?:\/\/|file:\/\/|ftp:\/\/)[^\s<>"，。！？、；）】」]+/gi)
  if(links){
    let query=text
    const urls:string[]=[]
    for(const link of links){
      const url=publicPage(link.replace(/[).,;]+$/,''))
      if(!url) return {notice:'请只发公开的 HTTPS 网页，去掉登录信息、私密参数和短期授权。'}
      urls.push(url)
      query=query.replace(link,'')
    }
    query=query.trim()
    if(urls.length===1) return {url:urls[0],query:query||'概括原文重点与关键依据'}
    if(!compare.test(query)||urls.length>3||!distinct(urls))
      return {notice:'一次阅读一个公开链接，或明确说「对比」并附上两个或三个不同的公开链接。'}
    return {urls,query}
  }
  if(compare.test(text)){
    const first=/(?:前|这)\s*([两二三23])\s*(?:条|篇|个)(?:来源|链接|报道|网页|文章|结果)?/.exec(text)
    const pair=/第\s*([一二三123])\s*[条篇个]?\s*(?:和|跟|与|、|及|对比)\s*第?\s*([一二三123])\s*[条篇个]/.exec(text)
    const slots=pair?[indexOf(pair[1]),indexOf(pair[2])]:first?
      (/[3三]/.test(first[1])?[1,2,3]:[1,2]):undefined
    if(slots){
      const urls=slots.map(n=>publicPage(previous?.[n-1])).filter((url):url is string=>!!url)
      if(urls.length!==slots.length) return {notice:missing}
      if(!distinct(urls)) return {notice:'请指定不同的来源进行对比。'}
      return {urls,slots,query:text}
    }
  }
  const m=/(?:打开|读一下|点开|看看|阅读|展开|总结|看一下|看下|查看|读读|细读|读)\s*(?:第\s*)?([一二三123])?\s*(?:条|篇|个)?(?:的)?(?:链接|原文|网页|来源|报道|文章)|(?:打开|点开|阅读|展开|读一下|看看|读读|读)\s*第([一二三123])[条篇个]/.exec(text)
  if(m&&!/搜索|搜一下|网上查|上网查/.test(text)){
    const index=m[1]||m[2]||'1'
    const slot=indexOf(index)
    const url=publicPage(previous?.[slot-1])
    if(url) return {url,query:text,slots:[slot]}
    if(m[1]||m[2]||/^(?:看看|打开|阅读|读一下|读读|读)(?:原文|网页|链接)[。！？?]?$/.test(text))
      return {notice:missing}
  }
}
