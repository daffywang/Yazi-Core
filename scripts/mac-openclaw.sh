#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

# Use full paths so a fresh Bash window also works after install-cli.sh.
claw="$HOME/.openclaw/bin/openclaw"
if [[ ! -x "$claw" ]]; then
  claw=$(command -v openclaw || true)
fi
if [[ ! -x "$claw" ]]; then echo '未找到 OpenClaw，请先安装命令行工具。'; exit 1; fi
for runtime in "$HOME/Library/Application Support/YaziQQ/runtime/node-v24.24.0-darwin-$(uname -m)/bin/node" \
    "$HOME"/.openclaw/tools/node-v*/bin/node /opt/homebrew/opt/node@24/bin/node "$(command -v node || true)"; do
  if [[ -x "$runtime" ]] && "$runtime" -e 'process.exit(Number(process.versions.node.split(".")[0])>=24?0:1)'; then
    export YAZI_QQ_MODEL=qwen3:4b
    exec "$runtime" src/openclaw-check.ts "$claw" "$@"
  fi
done
echo '未找到 Node.js 24 或更新版本。'
exit 1
