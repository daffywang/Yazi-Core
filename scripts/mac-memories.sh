#!/bin/bash
# Only the reviewed 79-record edition can pass this migration.
set -euo pipefail
umask 077
if [[ $# -gt 1 ]]; then echo '用法：bash scripts/mac-memories.sh [文件路径]'; exit 2; fi
if [[ $# -eq 1 && "$1" != /* ]]; then set -- "$PWD/$1"; fi
cd "$(dirname "$0")/.."
qq() { bash scripts/mac-qq.sh "$@"; }
if qq --check-album "$@"; then
  :
else
  rc=$?
  if [[ $rc -ne 3 || $# -gt 0 || ! -t 0 ]]; then exit "$rc"; fi
  chosen=$(/usr/bin/osascript -e 'POSIX path of (choose file with prompt "选择已下载的 Yazi-Album-79.jsonl 或新版 Yazi-4.0.html")') || exit 1
  [[ -n "$chosen" ]] || exit 1
  set -- "$chosen"
  qq --check-album "$@"
fi
resume_local(){
  trap - EXIT INT TERM HUP
  qq --online
}
qq --stop
trap resume_local EXIT
trap 'exit 130' INT TERM HUP
qq --cloud-memories "$@"
resume_local
qq --confirm-memories
