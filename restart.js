const fs = require('node:fs');
const path = require('node:path');
const { name, publisher } = require('./package.json');

// Scope the signal to the local VS Code installation, including custom extension directories.
function restartFile(extensionPath) {
  return path.join(path.dirname(extensionPath), '.' + publisher + '.' + name + '.restart');
}

function requestRestart(extensionPath) {
  if (!path.isAbsolute(extensionPath)) throw new Error('Could not locate the installed extension.');
  const file = restartFile(extensionPath);
  const temp = file + '.' + process.pid;
  fs.writeFileSync(temp, String(Date.now()), { flag: 'wx' });
  fs.renameSync(temp, file);
}

function watchForRestart(extensionPath, restart, log) {
  const file = restartFile(extensionPath);
  const started = Date.now();
  let watcher;
  try {
    watcher = fs.watch(path.dirname(file), { persistent: false }, (event, filename) => {
      if (filename !== path.basename(file)) return;
      fs.readFile(file, 'utf8', (error, contents) => {
        if (error || !watcher || !(Number(contents) > started)) return;
        dispose();
        restart();
      });
    });
    watcher.on('error', () => {
      dispose();
      log.appendLine('Automatic extension host restart is unavailable.');
    });
  } catch {
    log.appendLine('Automatic extension host restart is unavailable.');
  }
  function dispose() {
    watcher?.close();
    watcher = undefined;
  }
  return { dispose };
}

module.exports = { requestRestart, watchForRestart };
