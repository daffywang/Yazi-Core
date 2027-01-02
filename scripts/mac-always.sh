#!/bin/bash
# Backward-compatible entry point. Only an explicit album argument may
# interrupt the local receiver. Its restart never depends on a cloud check.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
qq() { bash scripts/mac-qq.sh "$@"; }
if [[ $# -gt 1 || "${1:-}" == --* ]]; then
  echo '用法：bash scripts/mac-always.sh [相册文件路径]'
  exit 2
fi
if [[ $# -eq 0 ]]; then exec bash scripts/mac-qq.sh --online; fi
if [[ ! -f "$1" || ! -r "$1" ]]; then
  echo '没有找到指定相册，跳过导入，继续启动本机 QQ。'
  qq --online
  exit 1
fi
# Validate access before stopping. Do not wait on a webhook or cloud login.
qq --status >/dev/null
resume_qq(){
  trap - EXIT INT TERM HUP
  qq --online
}
qq --stop
trap resume_qq EXIT
trap 'exit 130' INT TERM HUP
qq --cloud-album "$1"
resume_qq
