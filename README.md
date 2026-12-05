# Commit Bot · 提交信息助手

在 VS Code 的「源代码管理」中暂存要提交的文件，点击仓库标题栏上的机器人图标。扩展会读取该仓库的暂存差异，调用本机 Codex CLI，并把生成的一行标题填入 Git 提交框。你可以编辑标题，再点击提交。也可以从命令面板运行 **Commit Bot: 生成提交信息**。

默认生成英文 Conventional Commit 标题，例如 `feat(order): add quantity lookup by product`。整行最多 72 个字符，摘要以小写祈使动词开头，末尾不加句号。scope 可省略，只有破坏性变更才在冒号前加 `!`。

生成期间可以在进度通知中取消。如果暂存内容或输入框在生成期间发生变化，扩展会提示重新生成。

## 安装

从 VS Code 扩展视图右上角的菜单选择 **Install from VSIX…**，打开本目录下的 `vscode-commit-bot-0.1.1.vsix`。从本目录重新打包可运行：

```sh
npx --yes --package=@vscode/vsce@3 vsce package --no-dependencies --allow-missing-repository --skip-license
```

## CLI 设置

默认使用 Codex CLI 当前的登录身份。希望使用 ChatGPT 套餐额度时，先用该 CLI 执行 `codex login status` 确认已通过 ChatGPT 登录。在 macOS 上，扩展优先探测 ChatGPT.app 内置的 Codex CLI，其他环境通过 PATH 查找 `codex`。在远程工作区中，CLI 需要安装在工作区所在的主机上。

| 设置 | 用途 |
| --- | --- |
| `commitBot.command` | 指定 CLI 的可执行文件名或绝对路径。 |
| `commitBot.provider` | 默认为 `codex`，也可选择 `claude` 或 `custom`。 |
| `commitBot.model` | 指定 Codex 或 Claude 模型。留空时使用 CLI 默认值。 |
| `commitBot.instructions` | 修改标题的语言和风格。 |
| `commitBot.maxDiffLines` | 默认最多发送 300 行差异，总大小上限为 48 KiB。设为 0 可取消行数上限。 |
| `commitBot.customArgs` | 自定义 CLI 的参数数组。CLI 应从标准输入读取提示词，并在标准输出中返回一行标题。 |
