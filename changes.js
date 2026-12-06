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
  const valid = Array.isArray(patterns) && patterns.every(pattern => typeof pattern === 'string');
  const expressions = (valid ? patterns : defaultNameOnlyPatterns).map(pattern => pattern.split('*')
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*'));
  return new RegExp('^(?:' + expressions.join('|') + ')$', 'is');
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
  const { stdout } = await runGit(gitPath, ['ls-files', '--others', '--exclude-standard', '-z'], {
    cwd: root, signal, windowsHide: true, maxBuffer: 16 * 1024 * 1024
  });
  const names = stdout.split('\0').filter(Boolean);
  const nameOnly = filenameMatcher(patterns);
  const eligible = name => !nameOnly.test(path.basename(name)) && fileKind(name) !== 'artifact';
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
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue;
      if (!['EACCES', 'EPERM', 'ELOOP', 'EISDIR', 'ERR_ENCODING_INVALID_ENCODED_DATA'].includes(error.code)) throw error;
    }
    files.push({ name, label: 'new ' + name, content });
    revision.update(JSON.stringify([name, stamp, content]));
  }
  return { files, revision: revision.digest('hex') };
}

async function readChanges(repository, gitPath, signal, patterns, onScope) {
  const staged = await repository.diff(true);
  signal?.throwIfAborted();
  if (staged) {
    onScope?.('staged changes');
    return { scope: 'Staged changes', patch: staged, files: [], revision: '' };
  }
  onScope?.('unstaged changes and new files');
  const [patch, untracked] = await Promise.all([
    repository.diff(false), readUntracked(repository.rootUri.fsPath, gitPath, signal, patterns)
  ]);
  return { scope: 'Unstaged changes and new files', patch, ...untracked };
}

module.exports = { readChanges };
