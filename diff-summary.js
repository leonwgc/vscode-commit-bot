const { contributes } = require('./package.json');
const diffByteLimit = 48 * 1024;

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

function fileKind(name) {
  if (/\.(?:vsix|bin|zip|gz|jar|png|jpe?g|gif|webp|ico|pdf|woff2?|wasm)$/i.test(name)) return 'artifact';
  if (/(?:^|\/)(?:[^/]+\.lock|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb?)$/i.test(name)) return 'lock';
  return 'source';
}

// Git quotes unusual paths using C escapes and octal UTF-8 bytes.
function gitPath(value) {
  if (!value) return '';
  if (!value.startsWith('"')) return value;
  const escapes = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };
  return value.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\(.)/g, (match, letter) => {
    if (letter) return escapes[letter] ?? letter;
    const bytes = match.slice(1).split('\\').map(code => parseInt(code, 8));
    return Buffer.from(bytes).toString('utf8');
  });
}

function trackedFiles(patch, nameOnly) {
  if (!patch) return [];
  return patch.split(/\n(?=diff --git )/).map(section => {
    const hunk = /^@@/m.exec(section);
    const header = hunk ? section.slice(0, hunk.index) : section;
    const added = gitPath(/^\+\+\+ ([^\n\t]+)/m.exec(header)?.[1]).replace(/^b\//, '');
    const removed = gitPath(/^--- ([^\n\t]+)/m.exec(header)?.[1]).replace(/^a\//, '');
    const from = gitPath(/^(?:rename|copy) from (.+)$/m.exec(header)?.[1]);
    const to = gitPath(/^(?:rename|copy) to (.+)$/m.exec(header)?.[1]);
    const fallback = /^diff --git (".*?"|a\/.*?) (?:b\/|"b\/)/.exec(header)?.[1];
    const name = to || (added === '/dev/null' ? removed : added) || gitPath(fallback).replace(/^a\//, '') || 'unknown file';
    const mode = /^new mode (\d+)/m.exec(header)?.[1];
    let label = name;
    if (/^new file mode /m.test(header)) label = 'add ' + name;
    else if (/^deleted file mode /m.test(header)) label = 'delete ' + name;
    else if (from) label = (/^copy from /m.test(header) ? 'copy ' : 'rename ') + from + ' → ' + name;
    else if (mode) label = 'mode ' + mode + ' ' + name;
    const hidden = [from, removed, added, name].some(file => file && nameOnly(file.split('/').pop()));
    return { name, label, tracked: true, content: hunk && removed && added && !hidden ? section.slice(hunk.index) : '' };
  });
}

function sharedScope(files) {
  const modules = files.map(file => {
    const parts = file.name.split('/');
    parts.pop();
    while (['src', 'lib', 'apps', 'packages', 'features', 'modules', 'components'].includes(parts[0])) parts.shift();
    return parts[0];
  });
  const first = modules[0];
  return first && /^[a-z][a-z0-9-]{0,23}$/.test(first) && modules.every(name => name === first) ? first : '';
}

// Fit complete UTF-8 characters without encoding an entire large hunk.
function clip(text, bytes) {
  // Each UTF-16 code unit contributes at most three UTF-8 bytes.
  if (text.length * 3 <= bytes) return text;
  const prefix = Buffer.from(text.slice(0, bytes));
  return new TextDecoder().decode(prefix.subarray(0, bytes), { stream: prefix.length > bytes });
}

// Mask before clipping so a long value cannot leak through a partial excerpt.
function redact(line) {
  return line
    .replace(/((?:password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization)["']?\s*(?::|=(?!=))\s*).+$/i, '$1[REDACTED]')
    .replace(/(--(?:password|token|api-key|secret)\s+).+$/i, '$1[REDACTED]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/(:\/\/)[^/\s@]+@/g, '$1[REDACTED]@')
    .replace(/\b(?:sk-(?:proj-)?[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g, '[REDACTED]');
}

function takeLines(text, pattern, bytes, lines) {
  const result = [];
  const seen = new Set();
  let fallback = '';
  for (const match of text.matchAll(pattern)) {
    const raw = match[0].trimEnd();
    if (/^[+-]?\s*[{}()\[\],;]*$/.test(raw)) {
      if (!fallback) fallback = clip(raw, Math.min(bytes, 512));
      continue;
    }
    const line = clip(redact(raw), Math.min(bytes, 512));
    if (!line) break;
    if (seen.has(line)) continue;
    seen.add(line);
    result.push(line);
    bytes -= Buffer.byteLength(line) + 1;
    if (result.length >= lines || bytes <= 0) break;
  }
  return result.length ? result.join('\n') : fallback;
}

function excerpt(file, bytes, lines) {
  if (/-----(?:BEGIN|END) [A-Z0-9 ]*PRIVATE KEY-----/.test(file.content)) return '';
  if (!file.tracked) return takeLines(file.content, /[^\n]+/g, bytes, lines);
  const added = /^\+/m.test(file.content);
  if (!added) return takeLines(file.content, /^-[^\n]*/gm, bytes, lines);
  if (lines < 2 || !/^-/m.test(file.content)) return takeLines(file.content, /^\+[^\n]*/gm, bytes, lines);
  // Preserve both sides of a replacement even if the removed block is large.
  const before = takeLines(file.content, /^-[^\n]*/gm, Math.floor(bytes / 2), Math.floor(lines / 2));
  const after = takeLines(file.content, /^\+[^\n]*/gm, bytes - Buffer.byteLength(before) - 1, lines - before.split('\n').length);
  return [before, after].filter(Boolean).join('\n');
}

function summarizeChanges(changes, maxLines, patterns) {
  const files = trackedFiles(changes.patch, filenameMatcher(patterns)).concat(changes.files);
  const kinds = { source: [], lock: [], artifact: [] };
  for (const file of files) kinds[fileKind(file.name)].push(file);
  const ordered = kinds.source.concat(kinds.lock, kinds.artifact);
  const overview = ordered.slice(0, 24).map(file => JSON.stringify(redact(file.label))).join(', ');
  const suffix = files.length > 24 ? ' (+' + (files.length - 24) + ' more)' : '';
  const scope = sharedScope(kinds.source);
  const hint = scope && redact(scope) === scope ? ' (optional scope: ' + scope + ')' : '';
  const parts = [changes.scope + hint + ' (' + files.length + ' files): ' + clip(overview, 4096) + suffix];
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
    const heading = clip(JSON.stringify(redact(candidates[i].name)), Math.min(512, Math.floor(allowance / 2)));
    const body = excerpt(candidates[i], allowance - Buffer.byteLength(heading) - 3, Math.floor(lines / slots));
    if (!body) continue;
    parts.push(heading + ': ' + body);
    bytes -= Buffer.byteLength(heading) + Buffer.byteLength(body) + 3;
    lines -= body.split('\n').length;
  }
  return parts.join('\n');
}

module.exports = { diffByteLimit, fileKind, filenameMatcher, gitPath, summarizeChanges };
