#!/bin/bash
# Only the reviewed 79-record edition can pass this migration.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
qq() { bash scripts/mac-qq.sh "$@"; }
if [[ $# -ne 0 ]]; then echo '用法：bash scripts/mac-memories.sh'; exit 2; fi
qq --check-album
resume_local(){
  trap - EXIT INT TERM HUP
  qq --online
}
qq --stop
trap resume_local EXIT
trap 'exit 130' INT TERM HUP
qq --cloud-memories
resume_local
qq --confirm-memories
