const { spawn } = require('node:child_process');
const { mkdtempSync } = require('node:fs');
const { rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { version } = require('./package.json');

const idleMs = 5 * 60 * 1000;
const outputLimit = 2 * 1024 * 1024;
let server;

function stopServer() {
  server?.stop();
}

// Initialize the transport while Git runs. No thread or prompt is created here.
function warmCodexServer(command, flags) {
  if (!server) server = createServer(command, flags);
}

// One request owns the process at a time. Other repositories can still run
// independently via exec. Never replay a prompt once turn/start was sent.
function runCodexServer(command, flags, prompt, cwd, config, signal) {
  signal?.throwIfAborted();
  if (server?.busy) return;
  if (server && server.command !== command) stopServer();
  warmCodexServer(command, flags);
  return server.generate(prompt, cwd, config, signal);
}

function createServer(command, flags) {
  const root = mkdtempSync(path.join(tmpdir(), 'commit-bot-server-'));
  const child = spawn(command, ['app-server', ...flags], {
    cwd: root, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
  });
  let sequence = 0;
  let initialized = false;
  let active;
  let idle = setTimeout(stop, 5000);
  idle.unref();
  let buffer = '';
  const instance = { command, generate, stop, get busy() { return !!active; } };

  function stop(error = new Error('Codex stopped unexpectedly.')) {
    if (server !== instance) return;
    server = undefined;
    clearTimeout(idle);
    child.kill('SIGKILL');
    active?.fail(error);
  }

  child.once('close', () => {
    stop();
    rm(root, { recursive: true, force: true }).catch(() => {});
  });
  child.on('error', stop);
  child.stdin.on('error', stop);
  child.stdout.on('error', stop);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (Buffer.byteLength(line) > outputLimit) return stop(overflow());
      try {
        const event = JSON.parse(line);
        if (event.method && event.id != null) {
          send({ id: event.id, error: { code: -32601, message: 'Unsupported request' } });
        } else if (!initialized && event.id === 0) {
          if (event.error) return stop(new Error(event.error.message));
          initialized = true;
          send({ method: 'initialized' });
          clearTimeout(idle);
          if (active) active.startThread();
          else waitForRequest();
        } else {
          active?.receive(event);
        }
      } catch {
        return stop(new Error('Invalid Codex response.'));
      }
    }
    if (Buffer.byteLength(buffer) > outputLimit) stop(overflow());
  });

  function overflow() {
    return Object.assign(new Error(), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  }

  function send(message) {
    child.stdin.write(JSON.stringify(message) + '\n');
  }

  function waitForRequest() {
    idle = setTimeout(stop, idleMs);
    idle.unref();
  }

  function generate(prompt, cwd, config, signal) {
    clearTimeout(idle);
    return new Promise((resolve, reject) => {
      let threadId;
      let subject = '';
      let submitted = false;
      let requestId;
      const cancel = () => stop(signal.reason);
      const timeout = () => stop(Object.assign(new Error(), { killed: true }));
      let timer = setTimeout(timeout, 5000);

      function finish(error) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        active = undefined;
        if (signal?.aborted) reject(signal.reason);
        else if (error && submitted) reject(error);
        else resolve(submitted ? subject : undefined);
      }

      function request(method, params) {
        requestId = ++sequence;
        send({ id: requestId, method, params });
      }

      function startThread() {
        request('thread/start', {
          cwd, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never',
          model: config.model || undefined
        });
      }

      function receive({ id, result, error, method, params }) {
        if (id != null && id === requestId) {
          if (error) return stop(new Error(error.message));
          if (!submitted) {
            threadId = result?.thread?.id;
            if (!threadId) return stop();
            clearTimeout(timer);
            timer = setTimeout(timeout, 120000);
            submitted = true;
            request('turn/start', {
              threadId, input: [{ type: 'text', text: prompt }],
              effort: config.effort === 'low' ? 'low' : undefined
            });
          }
          return;
        }
        if (!submitted || params?.threadId !== threadId) return;
        if (method === 'item/completed' && params.item.type === 'agentMessage' && params.item.phase !== 'commentary') {
          subject = typeof params.item.text === 'string' ? params.item.text : '';
        }
        if (method !== 'turn/completed') return;
        if (params.turn.status !== 'completed') return stop(new Error(params.turn.error?.message || 'Turn failed'));
        request('thread/unsubscribe', { threadId });
        finish();
        waitForRequest();
      }

      active = { receive, fail: finish, startThread };
      signal?.addEventListener('abort', cancel, { once: true });
      if (initialized) startThread();
    });
  }

  send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'commit_bot', version } } });
  return instance;
}

module.exports = { warmCodexServer, runCodexServer, stopServer };
