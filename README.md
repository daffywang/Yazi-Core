# Yazi Core

A local-first group assistant prototype for Node.js 24. TypeScript runs directly in Node. No dependency installation, external accounts or credentials required for the demo.

## MacBook Pro · QQ 单人私聊测试

已准备好 Ollama 和 QQ 机器人时，在仓库根目录运行 `bash scripts/mac-qq.sh --dm`。如有同一机器人进程，先按 Ctrl+C 停止。此模式要求机器人能收到 C2C 消息，无需加入群聊。

1. 在 Mac 上等预热完成，使用手机 QQ 扫码选择自己的机器人。不要分享二维码或配对码。
2. 在 10 分钟内将终端显示的整行“绑定 随机码”发到机器人的 QQ 私聊窗口。无需 @。配对码是本次访问凭证，最先发对的账号将独占本次测试。终端提示“私聊已绑定”后方可测试。
3. 先发“测试连接”验证 QQ 收发，再发“你好”测试本地大模型。可用“记住：周末骑车”“我的记录”“忘记 1”测试临时记录。每分钟最多 5 次。仅显式保存的测试记录供模型后续读取，普通对话不保留历史。
4. 此模式忽略群聊及其他私聊，临时记录仅在本次进程的内存中，Ctrl+C 退出即清除，不会删除 QQ 平台上的聊天记录。改测群聊时重新启动，不加 --dm。

## MacBook Pro · QQ 单群试运行

使用腾讯官方 SDK 和本机 Ollama。仅适用于已获得群 @ 权限、允许 WebSocket 接收的 QQ 机器人。不要同时运行绑定同一机器人的 OpenClaw 实例。此路径不使用 App 中继或付费 API。

1. 安装 [Node.js 24](https://nodejs.org/en/download) 和 [Ollama](https://ollama.com/download/mac)。打开 Ollama。用 Mac 终端进入本项目目录，执行 `bash scripts/mac-qq.sh`。
2. 脚本检查依赖、按需询问是否下载模型、安装锁定依赖并运行测试，完成一次真实本机推理后才显示扫码入口。QQ 启动脚本在 8 GB 及以下内存默认选 qwen3:4b（4096 上下文、最多输出 192 个 token），其余默认选 qwen3:8b（8192 上下文、最多输出 384 个 token）。如要继续使用已下载的 8B，可运行 `YAZI_QQ_MODEL=qwen3:8b bash scripts/mac-qq.sh`。不删除已有模型。预热最多 180 秒，每 15 秒显示进度。预热与群聊均请求保留模型 15 分钟。若预热超时，请运行 `ollama ps` 检查本地加载状态。只用自己的 QQ 扫码，选择一个机器人。账号凭据只在本次进程中使用。
3. 确保机器人已加入获准的测试群。终端提示连接后，在该群通过 QQ 的 @ 菜单选中机器人，空格后输入终端显示的“绑定 随机码”。十分钟内第一个正确配对的群获得本次会话权限。切勿将二维码或配对码发给他人。终端显示已绑定后，再 @ 机器人发送“你好”。普通消息、私聊、其他群和过期消息会被忽略。
4. Mac 需保持联网、开盖、终端运行。Ctrl+C 停止。重新启动须重新扫码和绑定。常规消息不写入聊天历史，显式群约定和去重元数据保存在本机 ~/Library/Application Support/YaziQQ/groups.sqlite，未加密。使用虚构测试数据。切换设备前先停止原进程。

若成功连接但没有配对提示，请检查群权限、机器人是否在群内、是否使用真正的 @ 和系统时间。若只有 Webhook 权限，请停止此流程。不要向公网开放本机端口。

## 离线运行

```sh
npm ci --ignore-scripts
npm test
npm run demo
```

演示用两名虚构群成员、两个群和临时 SQLite 数据库。模拟模型只回显当前群可见的约定。退出后清理演示数据。测试覆盖重启、删除、发言人权限、隔离、重复投递、限流、发送失败与本地 HTTP 模型替身。package.json 的 private 标记防止误发 npm。

## Mac 本地模型

安装 Node 24 并启动 Ollama，模型下载需要网络与磁盘空间。检查脚本只运行测试和探测，不修改系统配置。

```sh
ollama pull qwen3:8b
sh scripts/check.sh
npm run chat
```

输入 “记住群约定：周六三点打球”，再输入 “群约定” 或 “什么时候打球？”。输入 “忘记群约定 1” 删除本人创建的第 1 条，输入 /quit 退出。此 CLI 只有一个虚拟用户和一个测试群。默认数据库在 ~/.yazi-cli/sandbox.sqlite。停止程序后移除这个测试文件即可重置。目录权限 0700，数据库未加密，请使用虚构数据。

## 运行边界

- src/qq.ts 只转换已认证的群 @ 事件并绑定回复目标。QQ 试运行入口见 src/qq-live.ts。默认演示不会连接 QQ。集成前请读 [接入检查](docs/integration.md)。
- 每分钟每个群 20 次、每个成员 5 次，单进程串行处理，最多 10 个待处理任务。排队超过 25 秒不再启动推理，模型请求另设 25 秒超时。模型地址固定为本机 11434，禁止重定向。无工具执行或云端回退。
- 仅显式保存的群约定持久化，最多发送本群最近 10 条给模型。敏感词检查仅作提示，不能可靠识别全部隐私。不要保存个人资料或凭据。
- 同一消息 ID 七天内最多尝试发送一次。发送状态不明或进程在登记后异常退出时，可能漏答。当前适合单机开发测试。

MIT licensed.
