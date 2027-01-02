#!/bin/bash
set -euo pipefail
umask 077
action=${1:-}
usage() {
  echo '用法：bash scripts/mac-qq.sh [--dm|--both|--online|--status|--why|--stop|--invite-dm|--invite-group|--revoke 编号|--gpt-group 群编号|--gpt-on 私聊编号 24小时次数|--gpt-auto|--gpt-manual|--gpt-off|--search-on|--search-off|--unlimited|--limited|--vision-on|--vision-off|--draw-on|--draw-off|--draw-test|--check-album|--confirm-memories|--cloud-album [相册]|--cloud-local|--cloud-on|--cloud-sync|--cloud-verify|--cloud-drill|--cloud-export|--cloud-check-file|--cloud-restore-file|--cloud-key|--cloud-off|--cloud-import|--cloud-pull|--cloud-restore|--cloud-erase|--mac-on|--mac-off|--room-memories-off|--circle-on|--friend-web|--life-web|--life-install [档案]|--life-replace [档案]|--life-remove|--cast-install [路径]|--cast-off|--group-test|--group-friends 猫昵称 蛙昵称|--group-confirm 猫核对号 蛙核对号|--group-friends-clear|--group-social|--group-smart|--group-at|--gpt-ungroup|--relink|--forget]'
  exit 2
}
case "$action" in
  --handoff-*|--standby-config)
    echo 'QQ 固定由 Mac 直连，旧版接管命令已停用。用 bash scripts/mac-qq.sh --online 启动。'
    exit 2 ;;
  --standby-status) [[ $# -eq 1 ]] || usage; echo 'QQ 云端接管已停用。以下显示本机状态。'; action=--status; set -- --status ;;
  --check-album|--cloud-memories|--cloud-album|--life-install|--life-replace|--cast-install|--cloud-export|--cloud-check-file|--cloud-restore-file) [[ $# -le 2 ]] || usage ;;
  --room-memories) [[ $# -gt 1 ]] || usage ;;
  --group-friends|--group-confirm) [[ $# -eq 3 ]] || usage ;;
  --gpt-on) [[ $# -eq 3 && "${2:-}" =~ ^[1-9][0-9]*$ && "${3:-}" =~ ^[1-9][0-9]*$ ]] || usage ;;
  --revoke|--gpt-group) [[ $# -eq 2 && "${2:-}" =~ ^[1-9][0-9]*$ ]] || usage ;;
  ''|--confirm-memories|--cloud-local|--dm|--both|--online|--status|--why|--stop|--cloud-on|--cloud-sync|--cloud-verify|--cloud-drill|--cloud-key|--cloud-off|--cloud-import|--cloud-pull|--cloud-restore|--cloud-erase|--invite-dm|--invite-group|--gpt-auto|--gpt-manual|--gpt-off|--search-on|--search-off|--unlimited|--limited|--vision-on|--vision-off|--draw-on|--draw-off|--draw-test|--mac-on|--mac-off|--room-memories-off|--circle-on|--friend-web|--life-web|--life-remove|--cast-off|--group-test|--group-friends-clear|--group-social|--group-smart|--group-at|--gpt-ungroup|--relink|--forget) [[ $# -le 1 ]] || usage ;;
  *) usage ;;
esac
cd "$(dirname "$0")/.."
if [[ $(uname -s) != Darwin ]]; then echo '请在 MacBook Pro 的终端中运行。'; exit 1; fi
label=com.daffywang.yazi.qq
target="gui/$(id -u)/$label"
plist="$HOME/Library/LaunchAgents/$label.plist"
loaded() { /bin/launchctl print "$target" >/dev/null 2>&1; }
if [[ "$action" == --stop ]]; then
  if loaded; then
    /bin/launchctl bootout "$target" || { echo '停止失败，请检查登录会话。'; exit 1; }
    # bootout can return while the old job is still visible. Do not let the
    # next --online skip setup on the basis of that transient registration.
    for i in {1..80}; do
      loaded || break
      sleep 0.25
    done
    if loaded; then
      echo '原后台仍在退出，尚未确认停止。请稍后再查 --status，未运行时用 --online 启动。'
      exit 1
    fi
  fi
  rm -f -- "$plist"
  echo '已关闭后台服务和登录自启。保留授权和配对。'
  exit 0
fi
if loaded; then
  case "$action" in
    --online|--check-album|--confirm-memories|--room-memories) ;;
    --cloud-on|--cloud-sync|--cloud-verify|--cloud-drill|--cloud-export|--cloud-check-file|--cloud-restore-file|--cloud-key|--cloud-off|--cloud-import|--cloud-pull|--cloud-restore|--cloud-erase|--life-install|--life-replace|--mac-on|--mac-off|--room-memories-off|--circle-on|--friend-web|--life-web|--life-remove|--cast-install|--cast-off|--group-friends|--group-confirm|--status|--why|--invite-dm|--invite-group|--revoke|--gpt-group|--gpt-on|--gpt-auto|--gpt-manual|--gpt-off|--search-on|--search-off|--unlimited|--limited|--vision-on|--vision-off|--draw-on|--draw-off|--draw-test|--group-test|--group-friends-clear|--group-social|--group-smart|--group-at|--gpt-ungroup) ;;
    *) echo '鸭仔后台已运行。请先用 bash scripts/mac-qq.sh --stop 停止。'; exit 1 ;;
  esac
fi
if [[ "$action" == --dm ]]; then echo '本次仅启用单人私聊测试，不接收群聊。'; fi
if [[ "$action" == --both ]]; then echo '本次临时支持一个群和多个独立私聊。'; fi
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
case "$action" in
  --online|--relink)
    # Run the real module preflight before touching a running service. No
    # network install, test suite or model warmup on ordinary reconnects.
    if ! node -e "Promise.all([import('./src/qq-online.ts'),import('@napi-rs/keyring')])" >/dev/null 2>&1; then
      if loaded; then
        echo '新版依赖检查未通过，保留原后台。请检查 Node 24、项目文件及依赖。'
        exit 1
      fi
      npm ci --ignore-scripts --no-audit --no-fund
    fi
    exec node src/qq-online.ts "$@" ;;
  --group-test) exec node src/group-check.ts ;;
  --room-memories|--check-album|--confirm-memories|--cloud-memories|--cloud-album|--cloud-local|--cloud-on|--cloud-sync|--cloud-verify|--cloud-drill|--cloud-export|--cloud-check-file|--cloud-restore-file|--cloud-key|--cloud-off|--cloud-import|--cloud-pull|--cloud-restore|--cloud-erase|--life-install|--life-replace|--mac-on|--mac-off|--room-memories-off|--circle-on|--friend-web|--life-web|--life-remove|--cast-install|--cast-off|--group-friends|--group-confirm|--status|--why|--invite-dm|--invite-group|--revoke|--gpt-group|--gpt-on|--gpt-auto|--gpt-manual|--gpt-off|--search-on|--search-off|--unlimited|--limited|--vision-on|--vision-off|--draw-on|--draw-off|--draw-test|--group-friends-clear|--group-social|--group-smart|--group-at|--gpt-ungroup|--forget) exec node src/qq-online.ts "$@" ;;
esac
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
selection=$(node --input-type=module -e 'import {qqProfile as p} from "./src/qq-profile.ts"; console.log(p.model,p.context,p.size)')
read -r YAZI_QQ_MODEL context size <<< "$selection"
export YAZI_QQ_MODEL
echo "QQ 模型 $YAZI_QQ_MODEL · 上下文 $context"
if ! ollama show "$YAZI_QQ_MODEL" >/dev/null 2>&1; then
  read -r -p "首次下载 ${YAZI_QQ_MODEL} 约 ${size}，继续？[y/N] " answer
  [[ "$answer" == y || "$answer" == Y ]] || exit 1
  ollama pull "$YAZI_QQ_MODEL"
fi
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run doctor -- --qq
node src/warmup.ts
echo '请保持窗口打开，按 Ctrl+C 停止。'
exec caffeinate -i node src/qq-live.ts "$@"
