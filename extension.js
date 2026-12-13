const vscode = require('vscode');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { generateMessage, generatorConfig } = require('./generator');
const { readChanges } = require('./changes');
const { stopServer } = require('./codex-server');
const { watchForRestart } = require('./restart');

async function chooseRepository(api, source, log, pendingToCancel) {
  if (!api.repositories.length) {
    log.appendLine('Open a Git repository in VS Code to generate a commit message.');
    return;
  }
  const rootUri = source instanceof vscode.Uri ? source : source?.rootUri;
  if (rootUri) {
    const repository = api.getRepository(rootUri);
    if (!repository) log.appendLine('This Git repository is no longer open.');
    return repository;
  }
  const repositories = pendingToCancel
    ? api.repositories.filter(repo => pendingToCancel.has(repo.rootUri.toString()))
    : api.repositories;
  if (!repositories.length) {
    log.appendLine('No generation is in progress.');
    return;
  }
  if (repositories.length === 1) return repositories[0];
  const choice = await vscode.window.showQuickPick(repositories.map(repository => ({
    label: path.basename(repository.rootUri.fsPath),
    description: repository.rootUri.fsPath,
    repository
  })), { placeHolder: pendingToCancel ? 'Select a repository to cancel generation' : 'Select a repository for the commit message' });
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

async function generate(repository, gitPath, previous, force, log, signal) {
  const original = repository.inputBox.value;
  const config = generatorConfig(vscode.workspace.getConfiguration('commitBot', repository.rootUri));
  const { patterns } = config;
  log.appendLine('Reading changes');
  const changes = await timed(log, 'Read changes', () =>
    readChanges(repository, gitPath, signal, patterns, scope =>
      log.appendLine('Summarizing ' + scope)));
  if (signal.aborted) return;
  if (!changes.patch && !changes.files.length) {
    log.appendLine('No changes found in this repository.');
    return;
  }

  const fingerprint = createHash('sha256')
    .update(JSON.stringify([changes.scope, changes.revision, config]))
    .update(changes.patch).digest('hex');
  let message;
  const subjects = previous?.subjects ?? new Map();
  if (!force && subjects.has(fingerprint)) {
    message = subjects.get(fingerprint);
    log.appendLine('Reused a cached subject.');
    if (message === original && repository.inputBox.value === original) return;
  } else {
    const providerLabel = { codex: 'Codex', claude: 'Claude', custom: 'the custom CLI' }[config.provider];
    log.appendLine('Waiting for ' + providerLabel);
    message = await timed(log, 'Generate subject', () => generateMessage(changes, config, signal));
  }
  if (signal.aborted) return;

  log.appendLine('Checking for edits');
  const current = await timed(log, 'Recheck changes', () =>
    readChanges(repository, gitPath, signal, patterns));
  if (signal.aborted) return;
  if (changes.scope !== current.scope || changes.patch !== current.patch ||
      changes.revision !== current.revision || repository.inputBox.value !== original) {
    log.appendLine('The changes or commit message changed during generation. Generate a new message to try again.');
    return;
  }
  const draft = original && original !== previous?.message ? original : previous?.draft;
  repository.inputBox.value = message;
  subjects.delete(fingerprint);
  subjects.set(fingerprint, message);
  if (subjects.size > 4) subjects.delete(subjects.keys().next().value);
  return { subjects, message, draft };
}

function activate(context) {
  const log = vscode.window.createOutputChannel('Commit Bot');
  context.subscriptions.push(log);
  const pending = new Map();
  const history = new Map();
  let api;
  let restartPending = false;
  function restartWhenIdle() {
    restartPending = pending.size > 0;
    if (restartPending) return;
    vscode.commands.executeCommand('workbench.action.reloadWindow').then(undefined, () => {
      log.appendLine('Run Developer: Reload Window to finish updating Commit Bot.');
    });
  }
  if (context.extensionMode === vscode.ExtensionMode.Production) {
    context.subscriptions.push(watchForRestart(context.extensionPath, restartWhenIdle, log));
  }
  context.subscriptions.push({ dispose() {
    for (const request of pending.values()) request.abort();
    stopServer();
  } });
  async function run(command, source, inputToken) {
    let repository;
    try {
      if (inputToken?.isCancellationRequested) return;
      if (!api) {
        const gitExtension = vscode.extensions.getExtension('vscode.git');
        if (!gitExtension) throw new Error('Enable the built-in Git extension to generate commit messages.');
        const git = await gitExtension.activate();
        if (!api) {
          api = git.getAPI(1);
          context.subscriptions.push(api.onDidCloseRepository(closed => {
            const key = closed.rootUri.toString();
            history.delete(key);
            pending.get(key)?.abort();
          }));
        }
      }
      const cancelling = command === 'commitBot.cancel';
      repository = await chooseRepository(api, source, log, cancelling ? pending : undefined);
      if (!repository || inputToken?.isCancellationRequested) return;
      const key = repository.rootUri.toString();
      if (cancelling) {
        pending.get(key)?.abort();
        return;
      }
      if (pending.has(key)) {
        log.appendLine('Commit Bot is already generating a message for this repository.');
        return;
      }
      const previous = history.get(key);
      if (command === 'commitBot.restoreDraft') {
        if (!previous?.draft) {
          log.appendLine('No previous draft is available for this repository.');
        } else if (repository.inputBox.value && repository.inputBox.value !== previous.message) {
          log.appendLine('Clear the edited message before restoring the previous draft.');
        } else {
          repository.inputBox.value = previous.draft;
          previous.draft = undefined;
        }
        return;
      }
      const request = new AbortController();
      const inputCancellation = inputToken?.onCancellationRequested?.(() => request.abort());
      pending.set(key, request);
      try {
        const result = await generate(repository, api.git.path, previous, command === 'commitBot.regenerate',
          log, request.signal);
        if (result && !request.signal.aborted) history.set(key, result);
      } catch (error) {
        if (!request.signal.aborted) throw error;
      } finally {
        request.abort();
        inputCancellation?.dispose();
        pending.delete(key);
        if (restartPending) restartWhenIdle();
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
        await vscode.commands.executeCommand(command, repository.rootUri);
      }
    }
  }
  for (const command of ['commitBot.generate', 'commitBot.regenerate', 'commitBot.restoreDraft', 'commitBot.cancel']) {
    context.subscriptions.push(vscode.commands.registerCommand(command, (source, _groups, token) =>
      run(command, source, token)));
  }
}

module.exports = { activate };
