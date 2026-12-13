const { execFileSync } = require('node:child_process');
const { name, publisher, version } = require('../package.json');
const { requestRestart } = require('../restart');

const filename = name + '-' + version + '.vsix';
const expected = publisher + '.' + name + '@' + version;

function runCode(args, stdout) {
  // On Windows the VS Code CLI is a .cmd script.
  return execFileSync('code', args, {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    stdio: ['ignore', stdout, 'inherit']
  });
}

try {
  console.log('Installing ' + filename + ' in VS Code...');
  runCode(['--install-extension', filename, '--force'], 'inherit');
  const installed = runCode(['--list-extensions', '--show-versions'], 'pipe');
  if (!installed.split(/\r?\n/).includes(expected)) {
    throw new Error('VS Code did not report ' + expected + ' after installation.');
  }
  console.log('Verified ' + expected);
  const location = runCode(['--locate-extension', publisher + '.' + name], 'pipe').trim();
  requestRestart(location);
  console.log('Requested reload in windows running Commit Bot.');
} catch (error) {
  if (error.code === 'ENOENT') {
    throw new Error('Add the VS Code CLI (code) to PATH, then retry with npm run postpackage.');
  }
  throw error;
} finally {
  require('./prune-vsix');
}
