// Shared by the QQ transport, offline Worker and local web chat. Never pass
// a credential, its surrounding prose or a device instruction to a model.
export const credential=/(?:[LPRWTXM]-[0-9a-f]{8,}|(?:签发|生成)(?:私聊|网页|Mac)令牌|确认身份|确认网页|确认是我\s+[PW]-|认证身份)/i
export const deviceLine=/^(?:小?鸭仔[\s，,！!：:]*)?(?:\/mac\b|mac[ \t：:]+(?:帮助|电量|音量|静音|取消静音|打开|停用控制))/i
export const reserved=(text:string)=>credential.test(text)||deviceLine.test(text)
