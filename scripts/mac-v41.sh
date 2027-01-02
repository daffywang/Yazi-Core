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
if [[ "${1:-}" == "--test-offline" ]]; then
  # Only restart an agent we actually saw connected. Never touch QQ settings.
  status="$(qq --status)"
  if ! grep -q '后台已加载' <<<"$status" || ! grep -q 'QQ 自动接管 · 单一回调入口' <<<"$status"; then
    echo "请先在原 Mac 上启用自动接管并确认后台运行。"
    exit 1
  fi
  YAZI_DRILL=preflight qq --standby-status
  echo "接下来会暂时停止 Mac 后台。测试完成或按 Ctrl+C 后会尝试恢复。"
  read -r -p "请打开手机 QQ，准备好后按回车 " </dev/tty
  restore_mac(){
    trap - EXIT INT TERM HUP
    echo "正在恢复 Mac 后台。"
    if ! qq --online; then
      echo "Mac 重启未确认，请运行 bash scripts/mac-qq.sh --online 检查。"
      exit 1
    fi
  }
  trap restore_mac EXIT
  trap 'exit 130' INT TERM HUP
  qq --stop
  if ! mark="$(YAZI_DRILL=baseline qq --standby-status)"; then
    echo "$mark"
    exit 1
  fi
  start="$(sed -n 's/^YAZI_START=//p' <<<"$mark")"
  [[ "$start" =~ ^[0-9]{13}$ ]] || { echo "未取得云端测试起点。"; exit 1; }
  echo "现在请用手机私聊问「鸭仔，你还记得我们在无锡过圣诞节发生了什么吗？」"
  echo "再在授权群里直接发「鸭仔，你还记得师傅猫和蛤蟆子是谁吗？」"
  read -r -p "收到两条回复，或未收到想检查结果时，按回车（15 分钟内） " </dev/tty
  YAZI_DRILL="$start" qq --standby-status
  restore_mac
  YAZI_DRILL=rejoin qq --standby-status
  qq --cloud-sync
  qq --cloud-verify
  exit 0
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
  if [[ "${1:-}" == "--current" ]]; then
    echo "只使用已经保存的记忆，跳过文件导入。"
  elif [[ -n "${1:-}" ]]; then
    qq --life-install "$1"
  elif ! grep -q '私有相册 · [0-9]' <<<"$status"; then
    qq --life-install
  fi
  echo "将当前已安装的记忆加入本机加密快照，并从 D1 和 R2 分别恢复演练。"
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
  echo "本账户已预登记原备份设备。使用钥匙串在本机签名，无需手动填写 Cloudflare 令牌。"
  echo "打开 https://q.qq.com/#/apps?tab=1 选择鸭仔，进入开发设置 → 事件订阅与回调。暂不切换。"
  read -r -p "准备好复制 Webhook 地址时按回车 " </dev/tty
  qq --circle-on
  qq --handoff-prepare
  echo "确认能设置 Webhook 后再停止直连。切换时请不要复制其他内容。"
  read -r -p "准备好切换时按回车，暂不切换可按 Ctrl+C " </dev/tty
  qq --stop
  echo "现在选择 Webhook，在回调配置的请求地址栏按 Cmd+V。保留整个路径，https:// 只出现一次。"
  echo "接收事件配置 → 部分接收。选择 C2C_MESSAGE_CREATE、GROUP_AT_MESSAGE_CREATE，有全量权限再选 GROUP_MESSAGE_CREATE。"
  echo "保存并等 QQ 验证通过。已验证的配置不用重复设置。"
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
echo "请在私聊和群聊各发一次消息。模拟关机并自动恢复可运行 bash scripts/mac-v41.sh --test-offline。"
echo "使用 bash scripts/mac-qq.sh --standby-status 核对两路结果。请保留恢复密钥。"
