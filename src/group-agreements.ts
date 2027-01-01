// Match narrow schedule questions before the cloud router. Return only the
// original matching public records, never locations or dates inferred by a model.
export function agreementTopic(text:string){
  if(text.length>100||/私人|私聊|密码|主人|转发|执行|记住|忘记|订阅|航班|机票|机场|航线|火车|高铁|飞机|联网|搜|官网|实时|新闻|查询|https?:|[：:]|问\s*GPT|\b[A-Z]{3}\b/.test(text)) return
  if(!/几点|何时|什么时候|什么时间|哪天|周几|星期几|在哪|哪里|什么地方|地点|时间|几号/.test(text)) return
  return /打球|打羽毛球|打网球|打篮球|踢球|踢足球|聚餐|聚会|吃饭|开会|会议|集合|碰面|见面|练车|赛车|卡丁车|出发|团建|排练|训练|读书会/.exec(text)?.[0]
}

export function agreementReply(topic:string,rows:Array<Record<string,unknown>>){
  const found=rows.filter(row=>String(row.body).includes(topic)).slice(0,3)
  if(found.length) return '群里记下的约定是\n'+found.map(row=>'#'+row.id+' '+row.body).join('\n')
}
