const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { readChanges } = require('../changes');
const { generateMessage, generatorConfig } = require('../generator');

const exec = promisify(execFile);
const changes = { scope: 'Staged changes', patch: '', files: [{ name: 'app.js', label: 'app.js', content: 'update()' }] };
const config = values => generatorConfig({ get: key => values[key] });
const localCli = script => config({ provider: 'custom', command: process.execPath, customArgs: ['-e', script] });

test('missing settings use manifest defaults and preserve an explicit zero line limit', () => {
  assert.equal(config({}).provider, 'codex');
  assert.equal(config({}).command, '');
  assert.equal(config({}).maxDiffLines, 300);
  assert.equal(config({ maxDiffLines: 0 }).maxDiffLines, 0);
});

test('invalid settings are identified before starting any provider', () => {
  for (const values of [
    { provider: 'other' }, { command: null }, { model: ['a'] }, { instructions: {} },
    { maxDiffLines: -1 }, { maxDiffLines: 1.5 }, { provider: 'custom', customArgs: [null] },
    { command: 'invalid\0name' }
  ]) {
    assert.throws(() => config(values), error => error.action === 'Open Settings' && error.message.includes('commitBot.'));
  }
});

test('cancelling a pending Git diff releases the caller and absorbs a late Git failure', { timeout: 3000 }, async () => {
  const controller = new AbortController();
  let rejectGit;
  const repo = { diff: () => new Promise((_, reject) => { rejectGit = reject; }) };
  const pending = readChanges(repo, 'git', controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  rejectGit(new Error('late Git failure'));
});

test('empty, mixed, malformed privacy rules, missing files and partial staging', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commit-bot-git-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (...args) => exec('git', args, { cwd: root }).then(result => result.stdout);
  const repo = { rootUri: { fsPath: root }, diff: staged => git('diff', ...(staged ? ['--cached'] : [])) };
  const read = patterns => readChanges(repo, 'git', undefined, patterns);
  await git('init', '-q');
  const empty = await read();
  assert.equal(empty.patch, '');
  assert.deepEqual(empty.files, []);
  for (const [name, text] of Object.entries({
    '.gitignore': 'ignored.tmp\n', 'ignored.tmp': 'ignored', '.env': 'private',
    'deploy.prod.sec': 'custom private', 'app.js': 'first change\n'
  })) await fs.writeFile(path.join(root, name), text);
  const mixed = await read(['DEPLOY.*.sec', null]);
  const files = new Map(mixed.files.map(file => [file.name, file.content]));
  assert.equal(files.get('.env'), '');
  assert.equal(files.get('deploy.prod.sec'), '');
  assert.equal(files.get('app.js'), 'first change\n');
  assert.equal(files.has('ignored.tmp'), false);
  await fs.unlink(path.join(root, 'deploy.prod.sec'));
  assert.notEqual((await read()).revision, mixed.revision);
  await git('add', 'app.js');
  await fs.appendFile(path.join(root, 'app.js'), 'unstaged edit\n');
  const staged = await read();
  assert.equal(staged.scope, 'Staged changes');
  assert.match(staged.patch, /first change/);
  assert.doesNotMatch(staged.patch, /unstaged edit/);
  assert.deepEqual(staged.files, []);
});

test('CLI accepts a single valid title and rejects invalid or excessive output', async () => {
  assert.equal(await generateMessage(changes, localCli("console.log('fix: keep drafts')")), 'fix: keep drafts');
  for (const output of ['', 'not a subject', 'bad: fix it', 'fix: two\nlines', 'fix: a\0b', 'fix: a\u2028b']) {
    await assert.rejects(generateMessage(changes, localCli('process.stdout.write(' + JSON.stringify(output) + ')')), { action: 'Retry' });
  }
  await assert.rejects(generateMessage(changes, localCli("process.stdout.write('x'.repeat(2200000))")), {
    action: 'Open Settings', message: /exceeded 2 MiB/
  });
});

test('missing executable, failed authentication and rate limits have actionable errors', async () => {
  await assert.rejects(generateMessage(changes, config({ provider: 'custom', command: '/missing/commit-bot-cli' })), { action: 'Open Settings' });
  for (const [diagnostic, action, message] of [
    ['unknown model', 'Open Settings', /selected model/], ['not logged in', 'Retry', /authentication/],
    ['too many requests', 'Retry', /rate limit/]
  ]) {
    const script = "process.stderr.write(" + JSON.stringify(diagnostic) + "); process.exitCode = 1";
    await assert.rejects(generateMessage(changes, localCli(script)), { action, message });
  }
});

test('cancellation stops a running CLI and permits a fresh request', { timeout: 5000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commit-bot-cancel-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ready = path.join(dir, 'started');
  const script = "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 10000)";
  const controller = new AbortController();
  t.after(() => controller.abort());
  const running = generateMessage(changes, config({
    provider: 'custom', command: process.execPath, customArgs: ['-e', script, ready]
  }), controller.signal);
  const stopped = assert.rejects(running, { name: 'AbortError' });
  const deadline = Date.now() + 3000;
  while (true) {
    try { await fs.access(ready); break; }
    catch (error) { if (error.code !== 'ENOENT' || Date.now() >= deadline) throw error; }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const pid = Number(await fs.readFile(ready, 'utf8'));
  controller.abort();
  await stopped;
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await assert.rejects(generateMessage(changes, localCli('process.exit(7)'), controller.signal), { name: 'AbortError' });
  assert.equal(await generateMessage(changes, localCli("console.log('fix: retry generation')")), 'fix: retry generation');
});
