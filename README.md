# Yazi Core

A local-first group assistant prototype for Node.js 24. TypeScript runs directly in Node. No dependency installation, external accounts or credentials required for the demo.

## 离线运行

```sh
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

- src/qq.ts 只转换已认证的群 @ 事件并绑定回复目标。当前没有连接真实 QQ、OpenClaw、App 或云端服务。集成前请读 [接入检查](docs/integration.md)。
- 每分钟每个群 20 次、每个成员 5 次，单进程串行处理，最多 10 个待处理任务。排队超过 25 秒不再启动推理，模型请求另设 25 秒超时。模型地址固定为本机 11434，禁止重定向。无工具执行或云端回退。
- 仅显式保存的群约定持久化，最多发送本群最近 10 条给模型。敏感词检查仅作提示，不能可靠识别全部隐私。不要保存个人资料或凭据。
- 同一消息 ID 七天内最多尝试发送一次。发送状态不明或进程在登记后异常退出时，可能漏答。当前适合单机开发测试。

MIT licensed.
