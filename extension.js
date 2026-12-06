const vscode = require('vscode');
const path = require('node:path');
const { generateMessage, generatorConfig } = require('./generator');
const { readChanges } = require('./changes');

async function chooseRepository(api, source) {
  if (!api.repositories.length) {
    vscode.window.showInformationMessage('Open a Git repository in VS Code to generate a commit message.');
    return;
  }
  const rootUri = source instanceof vscode.Uri ? source : source?.rootUri;
  if (rootUri) {
    const repository = api.getRepository(rootUri);
    if (!repository) vscode.window.showInformationMessage('This Git repository is no longer open.');
    return repository;
  }
  if (api.repositories.length === 1) return api.repositories[0];
  const choice = await vscode.window.showQuickPick(api.repositories.map(repository => ({
    label: path.basename(repository.rootUri.fsPath),
    description: repository.rootUri.fsPath,
    repository
  })), { placeHolder: 'Select a repository for the commit message' });
  return choice?.repository;
}

async function timed(log, phase, work) {
  const start = performance.now();
  try {
    return await work();
  } finally {
    log.appendLine(phase + ': ' + Math.round(performance.now() - start) + ' ms');
  }
}

function activate(context) {
  const log = vscode.window.createOutputChannel('Commit Bot');
  context.subscriptions.push(log);
  const pending = new Map();
  context.subscriptions.push({ dispose() {
    for (const request of pending.values()) request.abort();
  } });
  context.subscriptions.push(vscode.commands.registerCommand('commitBot.generate', async (source, _groups, inputToken) => {
    let repository;
    try {
      if (inputToken?.isCancellationRequested) return;
      const gitExtension = vscode.extensions.getExtension('vscode.git');
      if (!gitExtension) throw new Error('Enable the built-in Git extension to generate commit messages.');
      const git = await gitExtension.activate();
      const api = git.getAPI(1);
      repository = await chooseRepository(api, source);
      if (!repository || inputToken?.isCancellationRequested) return;
      const key = repository.rootUri.toString();
      if (pending.has(key)) {
        vscode.window.showInformationMessage('Commit Bot is already generating a message for this repository.');
        return;
      }
      const request = new AbortController();
      const inputCancellation = inputToken?.onCancellationRequested?.(() => request.abort());
      pending.set(key, request);
      try {
        await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: 'Commit Bot',
          cancellable: true
        }, async (progress, token) => {
          const cancellation = token.onCancellationRequested(() => request.abort());
          try {
            const original = repository.inputBox.value;
            const settings = vscode.workspace.getConfiguration('commitBot', repository.rootUri);
            const patterns = settings.get('untrackedNameOnlyPatterns');
            progress.report({ message: 'Reading changes' });
            const changes = await timed(log, 'Read changes', () =>
              readChanges(repository, api.git.path, request.signal, patterns, scope =>
                progress.report({ message: 'Summarizing ' + scope })));
            if (request.signal.aborted) return;
            if (!changes.patch && !changes.files.length) {
              vscode.window.showInformationMessage('No changes found in this repository.');
              return;
            }
            const config = generatorConfig(settings);
            const providerLabel = { codex: 'Codex', claude: 'Claude', custom: 'the custom CLI' }[config.provider];
            progress.report({ message: changes.scope + ' · Waiting for ' + providerLabel });
            const message = await timed(log, 'Generate subject', () => generateMessage(changes, config, request.signal));
            if (request.signal.aborted) return;
            progress.report({ message: 'Checking for edits' });
            const current = await timed(log, 'Recheck changes', () =>
              readChanges(repository, api.git.path, request.signal, patterns));
            if (request.signal.aborted) return;
            if (changes.scope !== current.scope || changes.patch !== current.patch || changes.revision !== current.revision || repository.inputBox.value !== original) {
              vscode.window.showInformationMessage('The changes or commit message changed during generation. Generate a new message to try again.');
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
        request.abort();
        inputCancellation?.dispose();
        pending.delete(key);
      }
    } catch (error) {
      const message = 'Commit Bot: ' + (error?.message || 'Generation failed. Try again.');
      if (!error?.action) {
        vscode.window.showErrorMessage(message);
        return;
      }
      const choice = await vscode.window.showErrorMessage(message, error.action);
      if (choice === 'Open Settings') {
        await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:leonwgc.vscode-commit-bot');
      } else if (choice === 'Retry') {
        await vscode.commands.executeCommand('commitBot.generate', repository.rootUri);
      }
    }
  }));
}

module.exports = { activate };
