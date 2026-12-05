const vscode = require('vscode');
const path = require('node:path');
const { generateMessage } = require('./generator');

async function chooseRepository(sourceControl) {
  const git = await vscode.extensions.getExtension('vscode.git').activate();
  const api = git.getAPI(1);
  if (!api.repositories.length) {
    vscode.window.showInformationMessage('请先在 VS Code 中打开 Git 仓库。');
    return;
  }
  if (sourceControl?.rootUri) return api.getRepository(sourceControl.rootUri);
  if (api.repositories.length === 1) return api.repositories[0];
  const choice = await vscode.window.showQuickPick(api.repositories.map(repository => ({
    label: path.basename(repository.rootUri.fsPath),
    description: repository.rootUri.fsPath,
    repository
  })), { placeHolder: '选择要生成提交信息的 Git 仓库' });
  return choice?.repository;
}

function activate(context) {
  const pending = new Map();
  context.subscriptions.push({ dispose() {
    for (const request of pending.values()) request.abort();
  } });
  context.subscriptions.push(vscode.commands.registerCommand('commitBot.generate', async sourceControl => {
    try {
      const repository = await chooseRepository(sourceControl);
      if (!repository) return;
      const key = repository.rootUri.toString();
      if (pending.has(key)) {
        vscode.window.showInformationMessage('正在为这个仓库生成提交信息。');
        return;
      }
      const request = new AbortController();
      pending.set(key, request);
      try {
        await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: 'Commit Bot 正在生成提交信息',
          cancellable: true
        }, async (_, token) => {
          const cancellation = token.onCancellationRequested(() => request.abort());
          try {
            const original = repository.inputBox.value;
            const diff = await repository.diff(true);
            if (request.signal.aborted) return;
            if (!diff.trim()) {
              vscode.window.showInformationMessage('请先点击文件旁的 + 暂存改动，再生成提交信息。');
              return;
            }
            const settings = vscode.workspace.getConfiguration('commitBot', repository.rootUri);
            const message = await generateMessage(diff, {
              provider: settings.get('provider'),
              command: settings.get('command').trim(),
              customArgs: settings.get('customArgs'),
              model: settings.get('model').trim(),
              instructions: settings.get('instructions'),
              maxDiffLines: settings.get('maxDiffLines')
            }, request.signal);
            if (request.signal.aborted) return;
            const currentDiff = await repository.diff(true);
            if (request.signal.aborted) return;
            if (diff !== currentDiff || repository.inputBox.value !== original) {
              vscode.window.showInformationMessage('生成期间暂存区或提交框已变动，请重新生成。');
              return;
            }
            repository.inputBox.value = message;
          } finally {
            cancellation.dispose();
          }
        });
      } catch (error) {
        if (!request.signal.aborted) throw error;
      } finally {
        pending.delete(key);
      }
    } catch (error) {
      vscode.window.showErrorMessage('Commit Bot：' + error.message);
    }
  }));
}

module.exports = { activate };
