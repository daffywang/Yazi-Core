// Shared text gate. Keep this module independent of the Mac runtime.
export const sensitive=/YZ2-[a-zA-Z0-9_-]{40,}|L-[0-9a-f]{16}|密码|密钥|验证码|身份证|手机号|私聊|私人|令牌|护照|银行卡|家庭住址|api[ _-]?key|bearer\s|sk-|token|secret|password|\/auth\/callback|\d{8}|(?:\d[ -]?){10}|\S+@\S+|-----BEGIN|[\u0000-\u0008\u000e-\u001f]/i
