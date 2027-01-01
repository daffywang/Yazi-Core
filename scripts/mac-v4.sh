#!/bin/bash
# Existing paired Mac only. Fail before stopping QQ if identity or data checks fail.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/mac-qq.sh --life-install "$@"
bash scripts/mac-qq.sh --stop
bash scripts/mac-qq.sh --online
bash scripts/mac-qq.sh --status
exec bash scripts/mac-qq.sh --life-web
