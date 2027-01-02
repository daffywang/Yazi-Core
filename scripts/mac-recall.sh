#!/bin/bash
# Verify the current QQ process before granting the local room access.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
if [[ $# -eq 0 ]]; then echo '请指定允许群聊回忆的相册经历编号，用空格分开。'; exit 2; fi
bash scripts/mac-qq.sh --online
bash scripts/mac-qq.sh --room-memories "$@"
bash scripts/mac-qq.sh --confirm-memories
