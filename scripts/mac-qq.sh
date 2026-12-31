#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
if [[ $(uname -s) != Darwin ]]; then echo '请在 MacBook Pro 的终端中运行。'; exit 1; fi
export PATH="/opt/homebrew/opt/node@24/bin:/usr/local/opt/node@24/bin:/opt/homebrew/bin:/usr/local/bin:/Applications/Ollama.app/Contents/Resources:$PATH"
if ! command -v node >/dev/null || [[ $(node -p 'process.versions.node.split(".")[0]') != 24 ]] || ! command -v npm >/dev/null; then
  echo '请先安装 Node.js 24 和 npm。使用 Homebrew 可运行 brew install node@24，再重新启动脚本。'
  open https://nodejs.org/en/download
  exit 1
fi
if ! command -v ollama >/dev/null; then
  echo '请安装并打开 Ollama，完成首次设置，再重新启动脚本。'
  open https://ollama.com/download/mac
  exit 1
fi
export OLLAMA_HOST=127.0.0.1:11434
if ! ollama list >/dev/null 2>&1; then
  open -a Ollama 2>/dev/null || { echo '请在另一个终端运行 ollama serve，再重试。'; exit 1; }
  for i in {1..30}; do ollama list >/dev/null 2>&1 && break; sleep 1; done
fi
ollama list >/dev/null
if ! ollama show qwen3:8b >/dev/null 2>&1; then
  read -r -p '首次下载 qwen3:8b 约 5.2 GB，继续？[y/N] ' answer
  [[ "$answer" == y || "$answer" == Y ]] || exit 1
  ollama pull qwen3:8b
fi
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run doctor
echo '正在预热 Qwen，首次运行可能需要一点时间…'
node --input-type=module -e 'import {ollama} from "./src/ollama.ts"; const s=await ollama()({question:"你好", facts:[]}); if(!s?.trim())process.exit(1)' || { echo '本机推理失败或超过 25 秒，请关闭占用内存的程序后重试。'; exit 1; }
echo '预热成功。请保持窗口打开，按 Ctrl+C 停止。'
exec caffeinate -i node src/qq-live.ts
