#!/bin/bash
# The legacy relay setup is retired. No callback URLs or credential exports.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  --test-offline|--handoff) exec bash scripts/mac-v46.sh "$@" ;;
  --current|--resume|'') exec bash scripts/mac-qq.sh --online ;;
  --*) echo '请用 bash scripts/mac-qq.sh --online 启动本机 QQ。'; exit 2 ;;
  *) bash scripts/mac-qq.sh --life-install "$@"
     exec bash scripts/mac-qq.sh --online ;;
esac
