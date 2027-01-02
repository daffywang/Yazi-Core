// Only the current user's words can opt into URLs. A URL pasted for
// reading, the prior prompt, retrieved text and model output cannot opt in.
const noun=/(?:超?链接|网址|网页地址|原文地址|官网地址|网站地址|\b(?:urls?|links?)\b)/i
const deny=/(?:不想|不需|无需|不用|不必|不带|不附|不要|不提供|不发|别|去掉|省略|隐藏|禁止|不含|去除|除非)[^，。！？,;\n]{0,16}(?:链接|网址|地址|urls?|links?)|(?:链接|网址|地址|urls?|links?)(?:就|也|都)?(?:不要|不用|不必|别|去掉|省略|就算了)|\b(?:no|without|omit|exclude|avoid|don['’]?t|do not)\b.{0,28}\b(?:urls?|links?)\b/i
const deliver=/(?:发(?:给我|我|一下|下|来|个|送)?|给我|给个|附(?:带|上|加)?|带(?:上|个)?|提供|贴(?:上|出|一下)?|列(?:出|一下)|分享|想要|要|加上|包含|放上|显示|补(?:发|上)?|求)(?:一下|一份|一个|个|相关|对应|所有|网页|网站|官方|官网|报道|原文|参考|来源|预订|购票|购买|订票|下载|\s){0,6}(?:超?链接|网址|地址|url|link)/i
const afterNoun=/(?:链接|网址|地址)(?:也|都|再)?(?:发(?:给我|我|下|一下|来|[吗吧，。？！!?]|$)|给(?!我?(?:总结|概括|解释|归纳|分析|解读|翻译|读|看))|贴|附|提供|带上|列出|在哪|是什么)/
const english=/\b(?:give|send|provide|show|include|share|add|with)\s+(?:(?:me|the|a|relevant|original|source|web|all|their|direct)\s+){0,5}(?:links?|urls?)\b/i
const slot=/第([一二三四五六七八九\d]+)(?:个|篇|条|项|份)?/
const clean=(text:string)=>text.trim().replace(/^(?:小?鸭仔[，, ]*)/,'').replace(/[，,。！!？?～~\s]/g,'')

// A standalone request gets the saved sources, without a new search. Keep
// full questions such as "搜索 X，附上链接" on the normal search path.
export function linkOnly(text:string){
  if(text.length>120||!noun.test(text)||deny.test(text)||/https?:\/\//i.test(text))return false
  if(/^(?:please\s+)?(?:(?:send|give|show|share|provide)(?:\s+me)?\s+)?(?:the\s+)?(?:source\s+)?(?:links?|urls?)(?:\s+please)?[?!. ]*$/i.test(text.trim()))return true
  if(/打开|阅读|读一下|查看|分析|解释|总结|^看|帮我看/.test(clean(text)))return false
  const rest=clean(text).replace(slot,'').replace(noun,'')
    .replace(/麻烦你?|请问|请你?|可以|能不能|能否|帮我|刚才|刚刚|上一?[条篇个]|上面|上次|之前|前面|相关|查到的|搜到的|结果|[这那](?:些|几条|个|篇|条|几个)|所有|全部|对应|原文|新闻|报道|文章|参考|来源|官方|官网|网页|网站|预订|购买|购票|订票|下载|给我看看|给我看|给我|发给|发送|提供|分享|附上|附带|加上|列出|补发|带上?|一下|一个|需要|想要|有没有|在哪儿?|是什么|再|下|那|我|要|吗|嘛|给|发|附|把|来|个|贴|求|呢|的|有|也|都|吧|呗|呀|啊|么|能|想看|想|只/g,'')
  return rest===''
}
export function wantsLinks(text:string){
  if(!noun.test(text)||deny.test(text))return false
  const words=text.replace(/https?:\/\/[^\s，。！？、；）】」]+|「[^」]*」|“[^”]*”/gi,'')
  if(linkOnly(text))return true
  // A request to read a supplied link, or a question about how to share
  // links, does not authorize attaching URLs to the answer.
  const request=words.replace(/(?:我|你|他|她)?(?:提供|发来|分享|给出|附上|带上)的(?:网页|原文)?(?:链接|网址)/g,'')
    .replace(/(?:如何|怎样|怎么)(?:在[^，。！？]{0,12})?(?:分享|发送|发|附上|添加|提供)(?:网页|原文)?链接/g,'')
  return deliver.test(request)||afterNoun.test(request)||english.test(request)||/(?:官网|原文|下载|购票|预订|购买|订票)(?:的)?(?:网址|链接|地址)(?:[呢吗呀吧\s。？！?!]|$)/.test(words)&&
    !/(?:阅读|看|打开|读|总结|分析|对比|检查|解释)/.test(words)&&!text.includes('://')
}
export function requestedSlot(text:string){
  const n=slot.exec(clean(text))?.[1]
  return n===undefined?undefined:/^\d+$/.test(n)?Number(n):' 一二三四五六七八九'.indexOf(n)
}

// Keep readable anchor text and adjacent Chinese punctuation. Avoid detached
// source numbers, empty references sections and addresses invented by a model.
const address=/(?:\b(?:https?|ftp):\/\/|www\.|(?:[a-z0-9-]+\.)+(?:com|org|net|gov|edu|io|cn|co|dev|app|ai|me|news|info|tech|cloud|xyz|us|uk|jp|de|fr|tv|cc|invalid|test|example)(?![a-z0-9-]))[^\s，。！？、；：”’」》】）<>"'()\[\]\p{Script=Han}]*/giu
export function summaryText(text:string){
  return text.replace(/[\u200b-\u200f\ufeff]/g,'')
    .replace(/!?\[([^\]\n]*)\]\(\s*<?(?:https?:\/\/|www\.|\/\/)[^)\n]*\)/gi,'$1')
    .replace(/<https?:\/\/[^>\n]+>/gi,'')
    .replace(/^\s*\[\d{1,2}\]\s*(?:摘要|正文)\s*(?:\d{4}-\d\d-\d\d\s*)?https?:\/\/\S+\s*$/gim,'')
    .replace(address,'')
    .replace(/(?:[，,；;]\s*)?(?:来源见|链接见|更多信息[：:]|详情见|原文见|参考链接[：:])\s*$/gm,'')
    .replace(/[ \t]*[\[【［]\s*(?:(?:来源|参考|资料|引用|source)\s*)?\d{1,2}(?:\s*[,、，–-]\s*\d{1,2})*\s*[\]】］]/gi,'')
    .replace(/(?:\(\s*\)|（\s*）|<\s*>)/g,'')
    .split('\n').map(line=>line.trim().replace(/[ \t]+([。！？，、；])/g,'$1'))
    .filter(line=>!line||!/^(?:[-*•]\s*)?(?:\d+[.、]\s*)?(?:参考(?:资料|来源|链接)?|资料来源|来源|原文(?:链接)?|相关链接|点击这里|链接|网址|网页链接|sources?|links?|url)?[：:，。·\s]*$/i.test(line))
    .join('\n').replace(/\n{3,}/g,'\n\n').trim()
}
