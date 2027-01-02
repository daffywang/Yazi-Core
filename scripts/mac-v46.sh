#!/bin/bash
# No implicit book installation. Default is diagnostic only.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
qq() { bash scripts/mac-qq.sh "$@"; }
case "${1:---check}" in
  --check) ;;
  --upgrade)
    status="$(qq --status)"
    if ! grep -q '后台已加载' <<<"$status"; then
      echo '后台未运行。要恢复直连并设置云端接管，请用 bash scripts/mac-always.sh。'
      exit 1
    fi
    qq --stop
    qq --online
    ;;
  --handoff)
    echo '跳过文件导入，核对云端接管。'
    exec bash scripts/mac-always.sh
    ;;
  --test-offline) exec bash scripts/mac-v41.sh --test-offline ;;
  *) echo '用法：bash scripts/mac-v46.sh [--check|--upgrade|--handoff|--test-offline]'; exit 2 ;;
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
if ! standby="$(qq --standby-status)"; then
  echo '未能核对备用服务，请检查网络和原 Mac 的授权。'
  issues=1
fi
printf '%s\n' "$standby"
if ! grep -q 'QQ 自动接管 · 单一回调入口' <<<"$status" || ! grep -q '自动接管 · 已收到平台回调验证请求' <<<"$standby"; then
  echo '尚未确认自动接管。准备切换 QQ 回调时再用 --handoff。'
elif ! grep -q '跨渠道记忆 · 可用 · 待写回 0 条' <<<"$standby" || ! grep -q 'Mac 通道 · 已连接' <<<"$standby"; then
  echo '接管配置存在，尚未就绪。检查连接和待写回条数。'
  issues=1
else
  echo '回调和数据通道已就绪。真实离线回复需用 --test-offline 验收。'
fi
exit "$issues"
