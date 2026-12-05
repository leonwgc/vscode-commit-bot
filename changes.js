const { execFile } = require('node:child_process');
const { constants } = require('node:fs');
const { lstat, open } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const runGit = promisify(execFile);
const diffByteLimit = 48 * 1024;

async function readUntracked(root, gitPath, signal) {
  const { stdout } = await runGit(gitPath, ['ls-files', '--others', '--exclude-standard', '-z'], {
    cwd: root, signal, windowsHide: true, maxBuffer: 16 * 1024 * 1024
  });
  const names = stdout.split('\0').filter(Boolean);
  const revisions = [];
  const previews = [];
  const buffer = Buffer.alloc(diffByteLimit);
  let remaining = buffer.length;
  for (const name of names) {
    signal?.throwIfAborted();
    const file = path.join(root, name);
    const stat = await lstat(file, { bigint: true });
    revisions.push([name, String(stat.size), String(stat.ctimeNs)]);
    if (!stat.isFile() || !remaining) continue;
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const { bytesRead } = await handle.read(buffer, 0, remaining, 0);
      const bytes = buffer.subarray(0, bytesRead);
      if (!bytesRead || bytes.includes(0)) continue;
      let content;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: BigInt(bytesRead) < stat.size });
      } catch (error) {
        if (error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') continue;
        throw error;
      }
      previews.push(JSON.stringify(name) + ':\n' + content);
      remaining -= bytesRead;
    } finally {
      await handle.close();
    }
  }
  return {
    files: names.map(name => JSON.stringify(name)).join('\n'),
    previews: previews.join('\n\n'),
    revision: JSON.stringify(revisions)
  };
}

async function readChanges(repository, gitPath, signal) {
  const staged = await repository.diff(true);
  if (staged) return { diff: 'Staged changes:\n' + staged, revision: '' };
  const [unstaged, untracked] = await Promise.all([
    repository.diff(false),
    readUntracked(repository.rootUri.fsPath, gitPath, signal)
  ]);
  const diff = [
    untracked.files && 'New files:\n' + untracked.files,
    unstaged && 'Unstaged changes:\n' + unstaged,
    untracked.previews && 'New file contents (previews):\n' + untracked.previews
  ].filter(Boolean).join('\n\n');
  return { diff, revision: untracked.revision };
}

module.exports = { readChanges, diffByteLimit };
