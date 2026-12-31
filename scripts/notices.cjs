'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

module.exports = function writeNotices() {
  const root = path.resolve(__dirname, '..');
  const registry = path.join(process.env.CARGO_HOME || path.join(os.homedir(), '.cargo'), 'registry/src');
  const registries = fs.existsSync(registry) ? fs.readdirSync(registry).map(name => path.join(registry, name)) : [];
  const lock = fs.readFileSync(path.join(root, 'native/Cargo.lock'), 'utf8');
  const out = ['Third-party notices for the bundled Rust native addon.',
    'Includes licenses available in the build cache for dependencies and build tools.',
    'JavaScript dependencies are distributed separately by npm with their own licenses.', ''];
  for (const block of lock.split('[[package]]').slice(1)) {
    if (!block.includes('source = "registry+')) continue;
    const name = block.match(/^name = "([^"]+)"/m)?.[1];
    const version = block.match(/^version = "([^"]+)"/m)?.[1];
    const folder = registries.map(dir => path.join(dir, `${name}-${version}`)).find(dir => fs.existsSync(dir));
    if (!folder) continue; // Dependencies for other targets need not be fetched.
    for (const file of fs.readdirSync(folder).sort()) {
      if (!/^(LICENSE|LICENCE|COPYING|NOTICE|COPYRIGHT)([._-]|$)/i.test(file)) continue;
      const filename = path.join(folder, file);
      if (!fs.statSync(filename).isFile()) continue;
      out.push('='.repeat(72), `${name} ${version} — ${file}`, '='.repeat(72), fs.readFileSync(filename, 'utf8'), '');
    }
  }
  fs.writeFileSync(path.join(root, 'THIRD_PARTY_NOTICES.txt'), out.join(String.fromCharCode(10)));
};
