const vscode = require('vscode');
const path = require('node:path');
const { generateMessage, generatorConfig, localSubject, prewarm, usesDefaultInstructions } = require('./generator');
const { readChanges, changeFingerprint, projectStyle } = require('./changes');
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

function sameSelection(a, b) {
  return a.scope === b.scope && a.patch === b.patch && a.revision === b.revision;
}

// Git may refresh for unrelated edits. Confirm the selected content changed
// before stopping a model request, and always validate again before writing.
function watchSelection(repository, gitPath, patterns, changes, request, log) {
  const probe = new AbortController();
  let timer;
  let checking = false;
  let dirty = false;
  function schedule() {
    dirty = true;
    if (!timer && !checking && !probe.signal.aborted) timer = setTimeout(check, 250);
  }
  async function check() {
    timer = undefined;
    checking = true;
    dirty = false;
    try {
      const current = await readChanges(repository, gitPath, probe.signal, patterns);
      if (!probe.signal.aborted && !sameSelection(changes, current)) {
        log.appendLine('Stopped generation because the selected files or edits changed. Kept the draft.');
        request.abort();
      }
    } catch {
      // A transient read failure is not evidence of an edit.
    } finally {
      checking = false;
      if (dirty) schedule();
    }
  }
  const git = repository.state.onDidChange(schedule);
  const saved = vscode.workspace.onDidSaveTextDocument(document => {
    const relative = path.relative(repository.rootUri.fsPath, document.uri.fsPath);
    if (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) schedule();
  });
  return () => {
    clearTimeout(timer);
    probe.abort();
    git.dispose();
    saved.dispose();
  };
}

async function generate(repository, gitPath, previous, force, log, request, report) {
  const { signal } = request;
  const original = repository.inputBox.value;
  const config = generatorConfig(vscode.workspace.getConfiguration('commitBot', repository.rootUri));
  const { patterns } = config;
  report('Reading changes');
  prewarm(config);
  const changes = await timed(log, 'Read changes', () =>
    readChanges(repository, gitPath, signal, patterns, scope =>
      log.appendLine('Summarizing ' + scope)));
  if (signal.aborted) return;
  if (!changes.patch && !changes.files.length) {
    log.appendLine('No changes found in this repository.');
    return;
  }

  const fingerprint = changeFingerprint(changes, config);
  const subjects = previous?.subjects ?? new Map();
  const cached = force ? undefined : subjects.get(fingerprint);
  let message = force ? undefined : cached ?? localSubject(changes, config);
  if (cached) {
    log.appendLine('Reused a cached subject.');
    if (message === original && repository.inputBox.value === original) return;
  } else if (message) {
    log.appendLine('Generated a subject locally.');
  } else {
    const providerLabel = { codex: 'Codex', claude: 'Claude', custom: 'the custom CLI' }[config.provider];
    report('Generating with ' + providerLabel);
    const stopWatching = watchSelection(repository, gitPath, patterns, changes, request, log);
    try {
      const style = usesDefaultInstructions(config)
        ? await projectStyle(repository.rootUri.fsPath, gitPath, signal) : undefined;
      message = await timed(log, 'Generate subject', () => generateMessage(changes, config, signal, style));
    } finally {
      stopWatching();
    }
  }
  if (signal.aborted) return;

  report('Checking for edits');
  const current = await timed(log, 'Recheck changes', () =>
    readChanges(repository, gitPath, signal, patterns));
  if (signal.aborted) return;
  const currentConfig = generatorConfig(vscode.workspace.getConfiguration('commitBot', repository.rootUri));
  if (JSON.stringify(config) !== JSON.stringify(currentConfig)) {
    log.appendLine('Settings changed during generation. Generate a new message to try again.');
    return;
  }
  if (!sameSelection(changes, current) || repository.inputBox.value !== original) {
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
  const status = vscode.window.createStatusBarItem('commitBot.progress', vscode.StatusBarAlignment.Left, 100);
  status.name = 'Commit Bot';
  status.command = 'commitBot.cancel';
  context.subscriptions.push(log, status);
  const pending = new Map();
  const history = new Map();
  let showTimer;
  let clock;
  function renderStatus() {
    const first = pending.values().next().value;
    if (!first) return;
    const phase = pending.size > 1 ? 'Generating in ' + pending.size + ' repositories' : first.phase;
    const seconds = ((performance.now() - first.started) / 1000).toFixed(1);
    status.text = '$(loading~spin) Commit Bot: ' + phase + '… ' + seconds + 's';
  }
  function updateStatus() {
    if (!pending.size) {
      clearTimeout(showTimer);
      clearInterval(clock);
      showTimer = undefined;
      status.hide();
      return;
    }
    renderStatus();
    status.tooltip = pending.size > 1 ? 'Click to choose a generation to cancel' : 'Click to cancel generation';
    // Avoid flashing the status bar for cached subjects and empty repositories.
    showTimer ??= setTimeout(() => {
      renderStatus();
      status.show();
      clock = setInterval(renderStatus, 250);
    }, 150);
  }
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
    clearTimeout(showTimer);
    clearInterval(clock);
    for (const { request } of pending.values()) request.abort();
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
            pending.get(key)?.request.abort();
          }));
        }
      }
      const cancelling = command === 'commitBot.cancel';
      repository = await chooseRepository(api, source, log, cancelling ? pending : undefined);
      if (!repository || inputToken?.isCancellationRequested) return;
      const key = repository.rootUri.toString();
      if (cancelling || (command === 'commitBot.generate' && pending.has(key))) {
        pending.get(key)?.request.abort();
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
      const entry = { request, phase: '', started: performance.now() };
      pending.set(key, entry);
      function report(phase) {
        entry.phase = phase;
        log.appendLine(phase);
        updateStatus();
      }
      try {
        const result = await generate(repository, api.git.path, previous, command === 'commitBot.regenerate',
          log, request, report);
        if (result && !request.signal.aborted) history.set(key, result);
      } catch (error) {
        if (!request.signal.aborted) throw error;
      } finally {
        request.abort();
        inputCancellation?.dispose();
        pending.delete(key);
        updateStatus();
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
