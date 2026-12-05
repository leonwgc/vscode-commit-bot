const fs = require('node:fs');
const path = require('node:path');
const { name } = require('../package.json');

const root = path.resolve(__dirname, '..');
const prefix = name + '-';
const newestFirst = new Intl.Collator('en', { numeric: true });
const packages = fs.readdirSync(root, { withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.startsWith(prefix))
  .map(entry => entry.name)
  .filter(filename => /^\d+\.\d+\.\d+\.vsix$/.test(filename.slice(prefix.length)))
  .sort((a, b) => newestFirst.compare(b, a));

for (const filename of packages.slice(3)) {
  fs.rmSync(path.join(root, filename), { force: true });
  console.log('Removed ' + filename);
}
