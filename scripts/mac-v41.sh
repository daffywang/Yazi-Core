#!/bin/bash
# Run on the paired Mac only. Never put credentials in command-line arguments.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
qq() { bash scripts/mac-qq.sh "$@"; }
if [[ "$(uname -s)" != Darwin || ! -t 0 ]]; then
  echo "请在已经配对的 Mac 上用交互式终端运行。"
  exit 1
fi
if [[ "${1:-}" != "--resume" ]]; then
  status="$(qq --status)"
  # An older launch agent cannot serialize the new album. Quiesce it before
  # making the first v4.1 snapshot, then relaunch the upgraded agent.
  restart=0
  if grep -q '后台已加载' <<<"$status"; then
    qq --stop
    restart=1
    trap 'if [[ "$restart" == 1 ]]; then qq --online; fi' EXIT
  fi
  if [[ -n "${1:-}" ]]; then
    qq --life-install "$1"
  elif ! grep -q '私有相册 · [0-9]' <<<"$status"; then
    qq --life-install
  fi
  echo "将完整相册加入本机加密快照，并从 D1 和 R2 分别恢复演练。"
  qq --cloud-sync
  qq --cloud-verify
  qq --cloud-drill
  if [[ "$restart" == 1 ]]; then
    restart=0
    trap - EXIT
    qq --online
  fi
  echo "接下来将把机器人凭据和授权范围写入你的 Cloudflare 备用服务。"
  echo "云端值班会使用 Workers AI 处理聊天，并保留可解密检索副本。完整备份密钥留在 Mac。"
  echo "若首次配置，请准备 Cloudflare 账户 ID 和仅限本账户 Workers Scripts 编辑的短期 API 令牌。"
  echo "只在 Mac 的系统弹窗输入，完成后可撤销令牌。不要发到聊天。"
  qq --handoff-prepare
  echo "首次配置请先打开 QQ 机器人管理后台。确认能设置 Webhook 后再停止直连。"
  read -r -p "准备好切换时按回车，暂不切换可按 Ctrl+C " </dev/tty
  qq --stop
  echo "现在在 QQ 开放平台启用该机器人的 Webhook 回调，使用刚复制的地址。"
  echo "启用单聊、群聊 @ 和普通群消息事件，确认平台验证通过。已验证的配置不用重复设置。"
  echo "如果中断，可用 bash scripts/mac-qq.sh --handoff-url 重新复制，再运行 bash scripts/mac-v41.sh --resume。"
  read -r -p "回调验证通过后按回车继续 " </dev/tty
fi
# A control-plane challenge on its own cannot establish a live Mac relay.
# Only switch to relay mode after verifying both features.
check="$(qq --standby-status)"
printf '%s\n' "$check"
if ! grep -q '自动接管 · 已收到平台回调验证请求' <<<"$check" || ! grep -q '跨渠道记忆 ·' <<<"$check"; then
  echo '未确认回调和记忆功能。请检查配置后再用 --resume。若尚未启用 QQ 回调，可用 --online 恢复本机。'
  exit 1
fi
if [[ "${1:-}" == "--resume" ]]; then qq --stop; fi
if ! qq --handoff-on; then
  echo '接管连接尚未确认。请检查网络和 --standby-status 后重试 --resume。避免同时开启 QQ 直连和回调。'
  exit 1
fi
qq --standby-status
echo "请在私聊和群聊各发一次消息。要模拟关机，可先运行 bash scripts/mac-qq.sh --stop，测试后用 --online 重启。"
echo "使用 bash scripts/mac-qq.sh --standby-status 核对两路结果。请保留恢复密钥。"
