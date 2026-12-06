const diffByteLimit = 48 * 1024;

function fileKind(name) {
  if (/\.(?:vsix|bin|zip|gz|jar|png|jpe?g|gif|webp|ico|pdf|woff2?|wasm)$/i.test(name)) return 'artifact';
  if (/(?:^|\/)(?:[^/]+\.lock|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb?)$/i.test(name)) return 'lock';
  return 'source';
}

function trackedFiles(patch) {
  if (!patch) return [];
  return patch.split(/\n(?=diff --(?:git|cc|combined) )/).map(section => {
    const hunk = /^@@/m.exec(section);
    const header = hunk ? section.slice(0, hunk.index) : section;
    const added = /^\+\+\+ (.+)/m.exec(header)?.[1].trimEnd();
    const removed = /^--- (.+)/m.exec(header)?.[1].trimEnd();
    const firstLine = header.split('\n', 1)[0];
    const fallback = firstLine.replace(/^diff --git a\/(.*?) b\/\1$/, '$1').replace(/^diff --(?:git|cc|combined) /, '');
    const target = added === '/dev/null' ? removed : added;
    const name = target?.replace(/^[ab]\//, '') || /^rename to (.+)$/m.exec(header)?.[1] || fallback;
    const renameFrom = /^rename from (.+)$/m.exec(header)?.[1];
    const mode = /^new mode (\d+)/m.exec(header)?.[1];
    let label = name;
    if (/^new file mode /m.test(header)) label = 'add ' + name;
    else if (/^deleted file mode /m.test(header)) label = 'delete ' + name;
    else if (renameFrom) label = 'rename ' + renameFrom + ' → ' + name;
    else if (mode) label = 'mode ' + mode + ' ' + name;
    return { name, label, tracked: true, content: hunk ? section.slice(hunk.index) : '' };
  });
}

// Fit complete UTF-8 characters without encoding an entire large hunk.
function clip(text, bytes) {
  const prefix = Buffer.from(text.slice(0, bytes));
  return new TextDecoder().decode(prefix.subarray(0, bytes), { stream: prefix.length > bytes });
}

function takeLines(text, pattern, bytes, lines) {
  const result = [];
  for (const match of text.matchAll(pattern)) {
    const line = clip(match[0], bytes);
    if (!line) break;
    result.push(line);
    bytes -= Buffer.byteLength(line) + 1;
    if (result.length >= lines || bytes <= 0) break;
  }
  return result.join('\n');
}

function excerpt(file, bytes, lines) {
  if (!file.tracked) return takeLines(file.content, /[^\n]+/g, bytes, lines);
  const added = /^\+/m.test(file.content);
  if (!added) return takeLines(file.content, /^-[^\n]*/gm, bytes, lines);
  if (lines < 2 || !/^-/m.test(file.content)) return takeLines(file.content, /^\+[^\n]*/gm, bytes, lines);
  // Preserve both sides of a replacement even if the removed block is large.
  const before = takeLines(file.content, /^-[^\n]*/gm, Math.floor(bytes / 2), Math.floor(lines / 2));
  const after = takeLines(file.content, /^\+[^\n]*/gm, bytes - Buffer.byteLength(before) - 1, lines - before.split('\n').length);
  return [before, after].filter(Boolean).join('\n');
}

function summarizeChanges(changes, maxLines) {
  const files = trackedFiles(changes.patch).concat(changes.files);
  const kinds = { source: [], lock: [], artifact: [] };
  for (const file of files) kinds[fileKind(file.name)].push(file);
  const ordered = kinds.source.concat(kinds.lock, kinds.artifact);
  const overview = ordered.slice(0, 24).map(file => JSON.stringify(file.label)).join(', ');
  const suffix = files.length > 24 ? ' (+' + (files.length - 24) + ' more)' : '';
  const parts = [changes.scope + ' (' + files.length + ' files): ' + clip(overview, 4096) + suffix];
  let bytes = diffByteLimit - Buffer.byteLength(parts[0]);
  let lines = (maxLines || Infinity) - 1;
  const source = kinds.source.filter(file => file.content);
  const includeLocks = !source.length || source.some(file =>
    /(?:^|\/)(?:package\.json|Cargo\.toml|pyproject\.toml|Gemfile|composer\.json)$/i.test(file.name));
  const candidates = includeLocks ? source.concat(kinds.lock.filter(file => file.content)) : source;
  const count = Math.min(candidates.length, lines, Math.floor(bytes / 96));
  for (let i = 0; i < count; i++) {
    const slots = count - i;
    const allowance = Math.floor(bytes / slots);
    const heading = clip(JSON.stringify(candidates[i].name), Math.min(512, Math.floor(allowance / 2)));
    const body = excerpt(candidates[i], allowance - Buffer.byteLength(heading) - 3, Math.floor(lines / slots));
    if (!body) continue;
    parts.push(heading + ': ' + body);
    bytes -= Buffer.byteLength(heading) + Buffer.byteLength(body) + 3;
    lines -= body.split('\n').length;
  }
  return parts.join('\n');
}

module.exports = { diffByteLimit, fileKind, summarizeChanges };
