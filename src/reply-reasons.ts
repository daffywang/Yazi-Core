// Local metadata only. Neither side of an exchange nor participant identifiers
// are accepted. Keep delivery (QQ accepted the reply) distinct from reading it.
export const paths={dm:'私聊',at:'群聊 @',name:'点名',followup:'连续对话',quote:'引用鸭仔',ambient:'普通群消息',art:'生图'}
export const reasons={
  listening:'正在等这位成员说完，暂不回复',
  revised:'倾听内容已更新，旧回答未发送',
  pending:'正在处理',sent:'QQ 已接受回复',unknown:'未确认 QQ 接受回复',failed:'处理失败',
  duplicate:'跳过重复消息',limited:'触发群内频率限制',mode:'当前群设置不接普通消息',
  stale:'时间戳异常或消息过期',other:'指向他人或不符合引用条件',guard:'不符合指令或媒体条件',
  muted:'发言人已要求暂时安静',busy:'正在处理其他请求，跳过可选插话',
  ambient:'没有明确接话线索',cooldown:'距上次主动接话不足一分钟',
  interrupted:'新消息打断可选接话',pass:'本地模型选择不插话',filtered:'可选回复未通过检查',
  local:'本地接话处理失败',expired:'等待超时或接话设置已变更',changed:'配对、记忆或授权已变更',
  prior:'前一条未成功回复',switched:'等待时群内对话已切换',waitTimeout:'等待上一条回复超过 20 秒（旧版）',
  waitExpired:'排队追问已超出消息有效期',
  burstFull:'已有两条连续追问排队，请等回复后再问',fallback:'QQ 已接受服务提示，未生成正常答复'
}
export type Path=keyof typeof paths
export type Reason=keyof typeof reasons
export type Explain=(code:Reason)=>void
