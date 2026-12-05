const vscode = require('vscode');
const path = require('node:path');
const { generateMessage } = require('./generator');

async function chooseRepository(source) {
  const git = await vscode.extensions.getExtension('vscode.git').activate();
  const api = git.getAPI(1);
  if (!api.repositories.length) {
    vscode.window.showInformationMessage('Open a Git repository in VS Code to generate a commit message.');
    return;
  }
  // The input box passes a URI; the toolbar passes a SourceControl.
  const rootUri = source instanceof vscode.Uri ? source : source?.rootUri;
  if (rootUri) return api.getRepository(rootUri);
  if (api.repositories.length === 1) return api.repositories[0];
  const choice = await vscode.window.showQuickPick(api.repositories.map(repository => ({
    label: path.basename(repository.rootUri.fsPath),
    description: repository.rootUri.fsPath,
    repository
  })), { placeHolder: 'Select a repository for the commit message' });
  return choice?.repository;
}

async function readTrackedChanges(repository) {
  const [staged, unstaged] = await Promise.all([repository.diff(true), repository.diff(false)]);
  return [
    staged && 'Staged changes:\n' + staged,
    unstaged && 'Unstaged changes:\n' + unstaged
  ].filter(Boolean).join('\n');
}

function activate(context) {
  const pending = new Map();
  context.subscriptions.push({ dispose() {
    for (const request of pending.values()) request.abort();
  } });
  context.subscriptions.push(vscode.commands.registerCommand('commitBot.generate', async (source, _groups, inputToken) => {
    try {
      const repository = await chooseRepository(source);
      if (!repository || inputToken?.isCancellationRequested) return;
      const key = repository.rootUri.toString();
      if (pending.has(key)) {
        vscode.window.showInformationMessage('Commit Bot is already generating a message for this repository.');
        return;
      }
      const request = new AbortController();
      const inputCancellation = inputToken?.onCancellationRequested(() => request.abort());
      pending.set(key, request);
      try {
        await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: 'Generating commit message',
          cancellable: true
        }, async (_, token) => {
          const cancellation = token.onCancellationRequested(() => request.abort());
          try {
            const original = repository.inputBox.value;
            const diff = await readTrackedChanges(repository);
            if (request.signal.aborted) return;
            if (!diff.trim()) {
              vscode.window.showInformationMessage('No tracked files have changed in this repository.');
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
            const currentDiff = await readTrackedChanges(repository);
            if (request.signal.aborted) return;
            if (diff !== currentDiff || repository.inputBox.value !== original) {
              vscode.window.showInformationMessage('The tracked changes or commit message changed during generation. Generate a new message to try again.');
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
        inputCancellation?.dispose();
        pending.delete(key);
      }
    } catch (error) {
      vscode.window.showErrorMessage('Commit Bot: ' + error.message);
    }
  }));
}

module.exports = { activate };
