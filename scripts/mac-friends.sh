#!/bin/bash
# Keep QQ on the Mac. Only a verified owner with an existing room can opt in.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
bash scripts/mac-qq.sh --circle-on
bash scripts/mac-qq.sh --online
