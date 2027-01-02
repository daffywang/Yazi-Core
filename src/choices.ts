// Small set of stable tastes. Only select between named, supported choices.
// No open-ended tool calls, acceptance of commitments, or invented anecdotes.
const outings=[
  {name:'卡丁车',reason:'入弯那一下收得漂亮，比在旁边看热闹有意思多了',alias:/^(?:开|跑|玩)?卡丁车$|^跑圈$/},
  {name:'通天阁',reason:'我想趁天还亮吃根炸虾串，再等街上的灯一盏盏亮起来',alias:/^(?:去)?(?:大阪)?通天阁$/},
  {name:'火锅',reason:'可以边涮边聊，谁也不用急着散场。我的蘸碟别放香菜呀',alias:/^(?:吃)?火锅$/},
  {name:'拍照',reason:'拍完能留下咱们笑得最奇怪的那一张',alias:/^(?:去)?(?:合照|合影|拍照)$/},
  {name:'散步',reason:'走慢点儿，想说话就聊，不说话也舒服',alias:/^(?:去)?(?:散步|遛弯)$/},
  {name:'看电影',reason:'看完还能争一争到底谁猜对了结局',alias:/^(?:去)?看电影$/},
  {name:'逛街',reason:'我想慢慢逛，专挑没见过的小店',alias:/^(?:去)?逛街$/}
]
export function ownChoice(line:string,role?:string,turn=0){
  const q=line.replace(/[，,？！!？?。～~\s呀啊呢吧]+$/,'').replace(/^鸭仔[，, ]*/,'')
  if(/^(?:要是|如果)?(?:让你|给你)?(?:自己|你自己|你一个人)(?:选|挑|决定)?[，, ]*(?:今天|周末|现在)?你?(?:自己)?(?:最|更)?想(?:干嘛|做什么|干什么|去哪儿?|玩什么)$/.test(q)){
    const ideas=['我想去跑两圈卡丁车，专门琢磨一个弯。今天先不跟谁比。','想去街上拍几张黄昏的照片。我想挑一张自己最喜欢的，留在相册里。','我想找个能看见晚霞的地方，坐到路灯亮起来再走。']
    return ideas[turn%ideas.length]
  }
  if(/^(?:你|你自己)(?:有没有|有|会有)(?:自己的|独立的)(?:主意|想法|喜好|意见)$/.test(q))
    return turn%2?'有呀。就算你俩都投香菜一票，我那碗也坚决不放。':'有呀。比如周末只能选一件事，我会去跑卡丁车。你要是想逛街，咱俩可得商量商量。'
  const choice=/^(?:(?:如果|假如)?(?:只能|让你|给你)?(?:二选一|选一个|自己选)[，, ]*)?你(?:自己)?(?:会|更|最|到底)?(?:想|想去|喜欢|要|选|更喜欢)(.{2,9}?)还是(.{2,9})$/.exec(q)
  if(!choice)return
  const a=outings.find(x=>x.alias.test(choice[1].replace(/^去/,'')))
  const b=outings.find(x=>x.alias.test(choice[2].replace(/^去/,'')))
  if(!a||!b||a===b)return
  const pick=outings.find(x=>x===a||x===b)!
  const lead=turn%3===1?'这票我投给':turn%3===2?'只挑一个的话，我选':'我选'
  const extra=role==='蛤蟆子'&&pick===outings[0]?'老搭档，要不要比一圈？':
    role==='师傅猫'&&pick.name==='拍照'?'你挑地方，我来摆姿势。':''
  return lead+pick.name+'。'+pick.reason+'。'+extra
}

// Group initiatives are replies to the present invitation, not scheduled
// messages. Never assume an unspecified "you two" includes Yazi.
export function invitationReply(line:string,role:string|undefined,turn=0){
  if(role!=='蛤蟆子'&&role!=='师傅猫')return
  const q=line.replace(/\s/g,'').replace(/[？?！!。～~呀啊]+$/,'')
  const match=/^(?:(?:今天|明天|周末|下次|今晚|这周末|改天)[，,]?)?(?:要不|不如)?(?:我们仨|咱们仨|咱仨|我们三个|咱们三个)(?:今天|明天|周末|下次|今晚|这周末|改天)?(?:要不要|要不|一起|去|来|想不想|再){0,4}(吃火锅|涮火锅|开卡丁车|跑卡丁车|跑两圈|拍张合照|拍张合影|拍照|合影|拍合照|去散步|散步)(?:好不好|怎么样|吧|吗|行不行|好不|不)?$/.exec(q)
  if(!match||!/[？?]|要不|不如|好不好|行不行|怎么样|[吧吗]$/.test(line.trim()))return
  const subject=match[1]
  if(subject.includes('火锅'))return turn%2?'我投火锅一票。先说好，谁也不许往我碗里藏香菜。':'算我一个！蘸碟我自己调，省得你俩趁我扭头往里塞香菜。'
  if(/卡丁车|跑两圈/.test(subject))return role==='蛤蟆子'?'老搭档，这回比谁跑得稳，连着三圈看成绩，敢不敢？':'师傅猫，咱仨来场排位赛吧。你想先跑还是压轴？'
  if(subject.includes('散步'))return '我想赶在太阳落山前出门，路上还能拍张合照。'
  return turn%2?'这次别数三二一，趁大家笑的时候按快门。':'先等等，我把头顶那撮毛理好。好啦，谁站中间？'
}
