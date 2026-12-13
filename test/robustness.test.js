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
  assert.equal(config({}).effort, 'low');
  assert.equal(config({ codexReasoningEffort: 'default' }).effort, 'default');
  assert.equal(config({}).command, '');
  assert.equal(config({}).maxDiffLines, 300);
  assert.equal(config({ maxDiffLines: 0 }).maxDiffLines, 0);
});

test('invalid settings are identified before starting any provider', () => {
  for (const values of [
    { provider: 'other' }, { command: null }, { model: ['a'] }, { instructions: {} }, { codexReasoningEffort: 'unknown' },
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

test('the CLI sees decoded paths but no private excerpts across staged and tracked edits', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commit-bot-paths-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (...args) => exec('git', args, { cwd: root }).then(result => result.stdout);
  await git('init', '-q');
  const repo = { rootUri: { fsPath: root }, diff: staged => git('-c', 'core.quotePath=true', 'diff', ...(staged ? ['--cached'] : [])) };
  const file = name => path.join(root, 'src', 'cart', name);
  await fs.mkdir(path.dirname(file('.env')), { recursive: true });
  await fs.writeFile(file('中文 文件.js'), 'public-example\n');
  await fs.writeFile(file('tab\tfile.js'), 'another-example\n');
  await fs.writeFile(file('.env'), 'private-example\n');
  await fs.writeFile(file('中文.pem'), 'private-example\n');
  await git('add', '-f', 'src');
  const inspect = localCli(`
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { data += chunk; });
    process.stdin.on('end', () => {
      const expected = ['中文 文件.js', '中文.pem', '.env', 'tab\\\\tfile.js', 'public-example', 'optional scope: cart'];
      if (data.includes('private-example') || !expected.every(value => data.includes(value))) process.exitCode = 1;
      else console.log('fix(cart): use item quantities');
    });
  `);
  const check = async () => assert.equal(await generateMessage(await readChanges(repo, 'git'), inspect), 'fix(cart): use item quantities');
  await check();
  for (const name of ['.env', '中文.pem', '中文 文件.js', 'tab\tfile.js']) {
    await fs.appendFile(file(name), name.endsWith('.js') ? 'public-example-2\n' : 'private-example-2\n');
  }
  await check();
  // Use just the working tree patch to exercise the unstaged case without a commit.
  await generateMessage({ patch: await repo.diff(false), files: [], scope: 'Unstaged changes' }, inspect);
});

test('a rename or deletion cannot expose a protected file through its other path', () => {
  const { summarizeChanges } = require('../diff-summary');
  for (const [from, to] of [['.env', 'safe.txt'], ['safe.txt', '.env'], ['app.key', '/dev/null'], ['hidden.cfg', 'app.js']]) {
    const patch = [
      'diff --git a/' + from + ' b/' + to,
      ...(to === '/dev/null' ? ['deleted file mode 100644'] : ['rename from ' + from, 'rename to ' + to]),
      '--- a/' + from, '+++ ' + (to === '/dev/null' ? to : 'b/' + to), '@@ -1 +1 @@', '-private-before', '+private-after'
    ].join('\n');
    const text = summarizeChanges({ scope: 'Staged changes', patch, files: [] }, 300, ['.env', '*.key', '*.cfg']);
    assert.ok(text.includes(from));
    assert.doesNotMatch(text, /private-/);
  }
});

test('unresolved conflicts stop generation, including a mixed staged diff', async () => {
  const repo = { state: { mergeChanges: [{}] }, diff: async () => 'staged patch' };
  await assert.rejects(readChanges(repo, 'git'), /Resolve Git conflicts/);
  repo.state.mergeChanges = [];
  repo.diff = async () => 'staged patch\n* Unmerged path app.js\n';
  await assert.rejects(readChanges(repo, 'git'), /Resolve Git conflicts/);
  repo.diff = async () => 'staged patch';
  assert.equal((await readChanges(repo, 'git')).patch, 'staged patch');
});

test('parallel previews keep a stable file order, revision and 48 KiB budget', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commit-bot-batch-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await exec('git', ['init', '-q'], { cwd: root });
  const repo = { rootUri: { fsPath: root }, diff: async () => '' };
  for (let i = 0; i < 23; i++) await fs.writeFile(path.join(root, i + '.js'), String(i).repeat(4000));
  const first = await readChanges(repo, 'git');
  const second = await readChanges(repo, 'git');
  assert.deepEqual(first, second);
  assert.equal(first.files.length, 23);
  assert.equal(first.files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0), 48 * 1024);
  for (const file of first.files) assert.ok(file.content.startsWith(path.parse(file.name).name));
});

test('clean wrapped titles and enforce the character limit without truncating the meaning', async () => {
  const generate = output => generateMessage(changes, localCli('console.log(' + JSON.stringify(output) + ')'));
  for (const output of ['Commit message: "fix: Keep drafts."', '```text\nfix: keep drafts\n```', '**fix: keep drafts**']) {
    assert.equal(await generate(output), 'fix: keep drafts');
  }
  assert.equal(await generate('feat(ui)!: 支持中文。'), 'feat(ui)!: 支持中文');
  assert.equal(await generate('fix: ' + 'a'.repeat(67)), 'fix: ' + 'a'.repeat(67));
  await assert.rejects(generate('fix: ' + 'a'.repeat(68)), /72 characters/);
  await assert.rejects(generate('fix: API ERROR'), /lowercase/);
  await assert.rejects(generate('fix: keep drafts\nfix: keep edits'), { action: 'Retry' });
});
