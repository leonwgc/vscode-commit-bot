# Commit Bot 开发指引

- Use English for user-facing communication, extension UI text, and documentation.
- 在现有 checkout 和分支上开发。编辑前检查 `git status --short --branch`，保留工作区已有改动。仅在用户明确要求时提交、推送或发布。
- 扩展使用 CommonJS。[package.json](package.json) 注册命令、SCM 菜单和设置。改动配置项时同步检查 [extension.js](extension.js) 中读取该项的调用方。
- [extension.js](extension.js) 负责选择仓库、读取已跟踪文件的已暂存和未暂存差异、回填提交框。保留取消处理，并在回填前重新核对这两类差异和原输入值，以免覆盖用户正在编辑的标题。
- [generator.js](generator.js) 负责构造提示、调用本机 CLI 和校验输出。各提供方共用提交类型表和标题校验。通过标准输入传递 diff，并保留大小限制。
- 仓库提交标题遵循 [README 的提交规范](README.md#commit-conventions)。使用英文祈使句，按改动的主要目的选择类型。
- 修改 JavaScript 后，从仓库根目录运行 `node --check extension.js` 和 `node --check generator.js`。按任务要求运行测试。需要生成可安装的 VSIX 时，使用 [README 的打包命令](README.md#installation)。
- 每次成功生成新 VSIX 后，立即运行 `code --install-extension "<新包路径>" --force` 安装到本机 VS Code。用 `code --list-extensions --show-versions` 确认 `leonwgc.vscode-commit-bot` 的已安装版本与新包一致。
