'use strict';
const { spawnSync } = require('node:child_process');
const { copyFileSync, mkdirSync, existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const platformTag = require('./platform.cjs');
const root = path.resolve(__dirname, '..');
const args = ['build', '--manifest-path', path.join(root, 'native/Cargo.toml'), '--release', '--locked'];
const result = spawnSync('cargo', args, { cwd: root, stdio: 'inherit', windowsHide: true });
if (result.error) {
  console.error('Building codexrequest-node requires Rust, Cargo and a C/C++ toolchain for AWS-LC. ' + result.error.message);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);
const filename = process.platform === 'win32' ? 'codexrequest_tls.dll' : process.platform === 'darwin' ? 'libcodexrequest_tls.dylib' : 'libcodexrequest_tls.so';
const target = path.resolve(root, process.env.CARGO_TARGET_DIR || 'native/target');
mkdirSync(path.join(root, 'native'), { recursive: true });
const source = path.join(target, 'release', filename);
const destination = path.join(root, 'native', `codex_tls.${platformTag()}.node`);
// Windows locks loaded addons. Avoid replacing an already current binary.
if (!existsSync(destination) || !readFileSync(source).equals(readFileSync(destination))) {
  copyFileSync(source, destination);
}
require('./notices.cjs')();
