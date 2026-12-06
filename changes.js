const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const { lstat, open } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { diffByteLimit, fileKind } = require('./diff-summary');
const { contributes } = require('./package.json');

const runGit = promisify(execFile);
const defaultNameOnlyPatterns = contributes.configuration.properties['commitBot.untrackedNameOnlyPatterns'].default;

function filenameMatcher(patterns) {
  let rules = defaultNameOnlyPatterns;
  if (Array.isArray(patterns)) {
    const strings = patterns.filter(pattern => typeof pattern === 'string');
    rules = strings.length === patterns.length ? strings : defaultNameOnlyPatterns.concat(strings);
  }
  // Match literal segments around '*' without constructing a regex from settings.
  const compiled = rules.map(rule => rule.toLowerCase().split('*'));
  return basename => {
    const name = basename.toLowerCase();
    return compiled.some(parts => {
      if (parts.length === 1) return name === parts[0];
      const first = parts[0];
      const last = parts[parts.length - 1];
      if (!name.startsWith(first) || !name.endsWith(last)) return false;
      let position = first.length;
      const end = name.length - last.length;
      for (let i = 1; i < parts.length - 1; i++) {
        const index = name.indexOf(parts[i], position);
        if (index < 0) return false;
        position = index + parts[i].length;
        if (position > end) return false;
      }
      return position <= end;
    });
  };
}

async function readPreview(file, size, allowance, budget) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const buffer = budget.buffer;
    const sample = await handle.read(buffer, 0, Math.min(512, allowance), 0);
    budget.remaining -= sample.bytesRead;
    if (!sample.bytesRead || buffer.subarray(0, sample.bytesRead).includes(0)) return '';
    let length = sample.bytesRead;
    if (length < allowance && BigInt(length) < size) {
      const rest = await handle.read(buffer, length, allowance - length, length);
      budget.remaining -= rest.bytesRead;
      length += rest.bytesRead;
    }
    const bytes = buffer.subarray(0, length);
    if (bytes.includes(0)) return '';
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: BigInt(length) < size });
  } finally {
    await handle.close();
  }
}

async function readUntracked(root, gitPath, signal, patterns) {
  let stdout;
  try {
    ({ stdout } = await runGit(gitPath, ['ls-files', '--others', '--exclude-standard', '-z'], {
      cwd: root, signal, windowsHide: true, timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024
    }));
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      throw new Error('Cannot run Git in this repository. Check the repository location and Git installation.');
    }
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new Error('The untracked file list is too large. Stage the intended changes or update your Git ignore rules.');
    }
    if (error.killed) throw new Error('Git timed out while listing untracked files. Retry when the repository is ready.');
    throw error;
  }
  const names = stdout.split('\0').filter(Boolean);
  const nameOnly = filenameMatcher(patterns);
  const eligible = name => !nameOnly(path.basename(name)) && fileKind(name) !== 'artifact';
  const share = Math.ceil(diffByteLimit / Math.max(1, names.filter(eligible).length));
  const budget = { remaining: diffByteLimit, buffer: Buffer.alloc(diffByteLimit) };
  const files = [];
  const revision = createHash('sha256');
  // Sample source files before lockfiles, which can consume the entire budget.
  const ordered = names.filter(name => fileKind(name) !== 'lock').concat(names.filter(name => fileKind(name) === 'lock'));
  for (const name of ordered) {
    signal?.throwIfAborted();
    const file = path.join(root, name);
    let stamp = 'unreadable';
    let content = '';
    try {
      const stat = await lstat(file, { bigint: true });
      stamp = stat.size + ':' + stat.ctimeNs;
      if (stat.isFile() && stat.size && eligible(name) && budget.remaining > 0) {
        const allowance = Math.min(budget.remaining, share, Number(stat.size));
        content = await readPreview(file, stat.size, allowance, budget);
      }
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ESTALE') continue;
      if (!['EACCES', 'EPERM', 'ELOOP', 'EISDIR', 'EIO', 'EBUSY', 'ENXIO', 'ERR_ENCODING_INVALID_ENCODED_DATA'].includes(error.code)) throw error;
    }
    files.push({ name, label: 'new ' + name, content });
    revision.update(JSON.stringify([name, stamp, content]));
  }
  return { files, revision: revision.digest('hex') };
}

// The VS Code Git API has no cancellation parameter. Stop waiting for a late
// result so a cancelled request cannot hold the repository or reach the CLI.
async function readDiff(repository, staged, signal) {
  signal?.throwIfAborted();
  let timer;
  let onAbort;
  try {
    const interrupted = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => reject(new Error('Git timed out while reading changes. Retry when the repository is ready.')), 120000);
    });
    return await Promise.race([repository.diff(staged), interrupted]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function readChanges(repository, gitPath, signal, patterns, onScope) {
  const staged = await readDiff(repository, true, signal);
  signal?.throwIfAborted();
  if (staged) {
    onScope?.('staged changes');
    return { scope: 'Staged changes', patch: staged, files: [], revision: '' };
  }
  onScope?.('unstaged changes and new files');
  const [patch, untracked] = await Promise.all([
    readDiff(repository, false, signal), readUntracked(repository.rootUri.fsPath, gitPath, signal, patterns)
  ]);
  return { scope: 'Unstaged changes and new files', patch, ...untracked };
}

module.exports = { readChanges };
