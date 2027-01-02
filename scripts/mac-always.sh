#!/bin/bash
# Resume an existing enrollment without taking a working direct bot offline
# while the operator is still setting up Tencent's webhook.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
qq() { bash scripts/mac-qq.sh "$@"; }
if [[ "$(uname -s)" != Darwin || ! -t 0 || $# -gt 1 ]]; then
  echo '请在原 Mac 终端运行 bash scripts/mac-always.sh [相册文件路径]'
  exit 1
fi
if [[ $# -eq 1 && ( ! -f "$1" || ! -r "$1" ) ]]; then
  echo '没有找到指定相册，跳过导入，继续设置在线接管。'
  set --
fi
local_state="$(qq --status)"
relay=0
if grep -q 'QQ 自动接管 · 单一回调入口' <<<"$local_state"; then relay=1; fi
recover_direct(){
  if [[ $relay -eq 0 ]] && ! grep -q '后台已加载' <<<"$local_state"; then
    read -r -p 'QQ 仍为直连且尚未启用 Webhook 吗？输入 1 可先恢复直连，已切换请直接回车 ' direct
    if [[ "$direct" == 1 ]]; then qq --online; fi
  fi
}
if ! cloud="$(qq --standby-status)"; then
  echo '暂时无法核对云端。不会更改接收方式。'
  if [[ $relay -eq 1 ]]; then qq --online; else recover_direct; fi
  exit 1
fi
verified() { grep -q '自动接管 · 已收到平台回调验证请求' <<<"$cloud"; }
available() { grep -q '跨渠道记忆 · 可用' <<<"$cloud"; }
if ! verified; then
  if [[ $relay -eq 1 ]]; then
    echo '原接管状态已变化。保留当前后台，请核对 --standby-status 和 QQ 平台。'
    exit 1
  fi
  recover_direct
  echo '本步骤需要使用已授权的 Cloudflare QQ 值班服务。完整备份密钥留在本机。'
  qq --handoff-prepare
  cloud="$(qq --standby-status)"
  if ! verified; then
    if ! available; then qq --handoff-prime; fi
    echo '本机直连未被停止。回调地址已复制，只粘贴到 QQ 机器人平台的 Webhook 请求地址。'
    echo '订阅 C2C_MESSAGE_CREATE 和 GROUP_AT_MESSAGE_CREATE，有权限时加 GROUP_MESSAGE_CREATE。'
    echo '在平台保存并验证后，回到此窗口按回车。'
    /usr/bin/open 'https://q.qq.com/qqbot/#/developer/webhook-setting' || true
    read -r
    cloud="$(qq --standby-status)"
  fi
fi
if ! verified; then echo '尚未收到 QQ 回调验证，没有停止后台。请完成验证后重跑。'; exit 1; fi
if ! available; then
  if [[ $relay -eq 0 ]]; then qq --handoff-prime; else qq --online; fi
  cloud="$(qq --standby-status)"
fi
if ! verified || ! available; then echo '尚未完成回调或首次记忆同步，保留当前后台。'; exit 1; fi
# Tencent is now delivering to the Worker. From here on, only use the
# relay, including on interruption. Do not start a competing direct job.
start_relay(){
  trap - EXIT INT TERM HUP
  if ! qq --handoff-on; then
    echo '云端已收到回调，本机通道未确认。请重跑本脚本，避免开启两路收信。'
    exit 1
  fi
}
if [[ $relay == 0 || $# == 1 ]]; then
  qq --stop
  trap start_relay EXIT
  trap 'exit 130' INT TERM HUP
  if [[ $# == 1 ]]; then qq --cloud-album "$1"; fi
  start_relay
else
  qq --online
fi
qq --status
YAZI_DRILL=rejoin qq --standby-status
echo '接管通道已就绪。请在 QQ 私聊和群里各测试一次。要验证 Mac 离线接管，运行 bash scripts/mac-v46.sh --test-offline。'
