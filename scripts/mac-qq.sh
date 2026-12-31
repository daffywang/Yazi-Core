#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
if [[ $(uname -s) != Darwin ]]; then echo '请在 MacBook Pro 的终端中运行。'; exit 1; fi
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/Applications/Ollama.app/Contents/Resources"

# Keep an existing version manager's selection if it already works.
node_ready() {
  [[ $(node -p 'process.versions.node.split(".")[0]' 2>/dev/null) == 24 ]] &&
    npm --version >/dev/null 2>&1
}
case "$(uname -m)" in
  arm64) arch=arm64; digest=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
  x86_64) arch=x64; digest=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
  *) echo '无法识别 Mac 架构。'; exit 1 ;;
esac
base="$HOME/Library/Application Support/YaziQQ/runtime"
name="node-v24.24.0-darwin-$arch"
for bin in "$base/$name/bin" /opt/homebrew/opt/node@24/bin /usr/local/opt/node@24/bin /opt/homebrew/bin /usr/local/bin; do
  if node_ready; then break; fi
  if [[ -x "$bin/node" && -x "$bin/npm" ]] && PATH="$bin:$PATH" node_ready; then
    export PATH="$bin:$PATH"
    break
  fi
done
if ! node_ready; then
  echo "当前 Node.js $(node -v 2>/dev/null || echo 未找到)，npm $(npm -v 2>/dev/null || echo 未找到)。"
  read -r -p '从 nodejs.org 下载鸭仔专用 Node.js 24 和 npm（约 55 MB，不修改系统版本）？[y/N] ' answer
  [[ "$answer" == y || "$answer" == Y ]] || exit 1
  mkdir -p "$base"
  if [[ -e "$base/$name" ]]; then
    echo "已有专用运行环境无法启动，请检查 macOS 版本和目录 $base/$name"
    exit 1
  fi
  stage=$(mktemp -d "$base/.install.XXXXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  curl --fail --show-error --location --proto '=https' --retry 2 --connect-timeout 20 \
    "https://nodejs.org/dist/v24.24.0/$name.tar.gz" -o "$stage/node.tar.gz"
  if [[ $(shasum -a 256 "$stage/node.tar.gz" | awk '{print $1}') != "$digest" ]]; then
    echo '下载文件校验失败，已停止，请稍后重试。'; exit 1
  fi
  tar -xzf "$stage/node.tar.gz" -C "$stage"
  if ! PATH="$stage/$name/bin:$PATH" node_ready; then
    echo 'Node.js 24 未能启动，请检查 macOS 兼容性。'; exit 1
  fi
  mv "$stage/$name" "$base/$name"
  rm -rf -- "$stage"
  trap - EXIT
  export PATH="$base/$name/bin:$PATH"
fi
echo "已就绪 · Node.js $(node -v) · npm $(npm -v)"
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
