const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const { lstat, open } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { diffByteLimit, fileKind, filenameMatcher, gitPath } = require('./diff-summary');

const runGit = promisify(execFile);
const conflictMessage = 'Resolve Git conflicts and stage the resolved files before generating a commit message.';

async function readPreview(file, size, allowance) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const buffer = Buffer.alloc(allowance);
    const sample = await handle.read(buffer, 0, Math.min(512, allowance), 0);
    if (!sample.bytesRead || buffer.subarray(0, sample.bytesRead).includes(0)) return '';
    let length = sample.bytesRead;
    if (length < allowance && BigInt(length) < size) {
      const rest = await handle.read(buffer, length, allowance - length, length);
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
  const sources = [];
  const locks = [];
  let count = 0;
  for (const name of names) {
    const kind = fileKind(name);
    const eligible = kind !== 'artifact' && !nameOnly(path.basename(name));
    if (eligible) count++;
    const group = kind === 'lock' ? locks : sources;
    group.push({ name, eligible });
  }
  const ordered = sources.concat(locks);
  const share = count ? Math.floor(diffByteLimit / count) : 0;
  let remainder = diffByteLimit - share * count;
  const files = [];
  const revision = createHash('sha256');

  async function preview({ name, eligible }) {
    signal?.throwIfAborted();
    // Assign bytes before awaiting I/O so scheduling cannot change the revision.
    let allowance = 0;
    if (eligible) {
      allowance = share;
      if (remainder > 0) {
        allowance++;
        remainder--;
      }
    }
    const file = path.join(root, name);
    let stamp = 'unreadable';
    let content = '';
    let mode;
    try {
      const stat = await lstat(file, { bigint: true });
      stamp = stat.size + ':' + stat.ctimeNs;
      if (stat.isFile() && stat.size && allowance) {
        content = await readPreview(file, stat.size, Math.min(allowance, Number(stat.size)));
        if (BigInt(Buffer.byteLength(content)) === stat.size) {
          mode = stat.mode & 0o100n ? '100755' : '100644';
        }
      }
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ESTALE') return;
      if (!['EACCES', 'EPERM', 'ELOOP', 'EISDIR', 'EIO', 'EBUSY', 'ENXIO', 'ERR_ENCODING_INVALID_ENCODED_DATA'].includes(error.code)) throw error;
    }
    return { name, stamp, content, mode };
  }

  const batchSize = 8;
  for (let i = 0; i < ordered.length; i += batchSize) {
    const batch = await Promise.all(ordered.slice(i, i + batchSize).map(preview));
    for (const entry of batch) {
      if (!entry) continue;
      const { name, stamp, content, mode } = entry;
      files.push({ name, label: 'new ' + name, content, mode });
      revision.update(JSON.stringify([name, stamp, content]));
    }
  }
  return { files, revision: revision.digest('hex') };
}

// Match complete new text files across git add. Keep opaque or partial previews
// tied to their original revision and never use the shortened prompt as a key.
function changeFingerprint({ patch, files, revision }, config) {
  const hash = createHash('sha256').update(JSON.stringify(config)).update('\0');
  if (files.length && (patch.length > 4 * diffByteLimit || files.some(file => !file.mode))) {
    return hash.update('preview\0').update(revision).update(patch).digest('hex');
  }
  if (!files.length && (!/^new file mode /m.test(patch) || patch.length > 4 * diffByteLimit)) {
    return hash.update('diff\0').update(patch).digest('hex');
  }
  const additions = files.map(file => JSON.stringify([file.name, file.mode, file.content]));
  for (const section of patch.split(/(?=^diff --git )/m)) {
    const added = /^diff --git [^\n]+\nnew file mode (100644|100755)\nindex 0+\.\.[0-9a-f]+\n--- \/dev\/null\n\+\+\+ ([^\n\t]+)\t?\n@@ -0,0 \+1(?:,\d+)? @@\n/.exec(section);
    if (added && section.length <= 2 * diffByteLimit + 8192) {
      const body = section.slice(added[0].length).replace(/\n\\ No newline at end of file\n?$/, '');
      if (body.startsWith('+') && !/\n[^+]/.test(body)) {
        const name = gitPath(added[2]).replace(/^b\//, '');
        additions.push(JSON.stringify([name, added[1], body.slice(1).replace(/\n\+/g, '\n')]));
        continue;
      }
    }
    hash.update(section);
  }
  return hash.update('\0').update(JSON.stringify(additions.sort())).digest('hex');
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
    const patch = await Promise.race([repository.diff(staged), interrupted]);
    if (/^(?:\* Unmerged path |diff --(?:cc|combined) )/m.test(patch)) {
      throw new Error(conflictMessage);
    }
    return patch;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function readChanges(repository, gitPath, signal, patterns, onScope) {
  if (repository.state?.mergeChanges?.length) {
    throw new Error(conflictMessage);
  }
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

module.exports = { readChanges, changeFingerprint };
