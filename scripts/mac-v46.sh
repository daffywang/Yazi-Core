#!/bin/bash
# No implicit book installation. Default is diagnostic only.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
qq() { bash scripts/mac-qq.sh "$@"; }
case "${1:---check}" in
  --check) ;;
  --upgrade) qq --online ;;
  --handoff|--test-offline)
    echo 'QQ 只由 Mac 直连，已停用云端接管和关机演练。原后台保持不变。'
    exit 2 ;;
  *) echo '用法：bash scripts/mac-v46.sh [--check|--upgrade]'; exit 2 ;;
esac
status="$(qq --status)"
printf '%s\n' "$status"
issues=0
if grep -q 'Cloudflare 加密备份 · 开启' <<<"$status"; then
  if ! qq --cloud-verify; then
    echo '两份备份尚未证明与本机一致。请先检查前面的错误。'
    issues=1
  fi
  if ! qq --cloud-drill; then issues=1; fi
else
  echo '云备份未启用，跳过远端恢复演练。'
fi
if ! grep -q '后台已加载 · QQ 已连接' <<<"$status"; then
  echo '尚未确认 QQ 本机在线。请用 bash scripts/mac-qq.sh --online 启动或重试。'
  issues=1
fi
exit "$issues"
