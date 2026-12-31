'use strict';
const path = require('node:path');
const platformTag = require('../scripts/platform.cjs');
let binding;
module.exports = function loadBinding() {
  if (binding) return binding;
  const filename = path.resolve(__dirname, `../native/codex_tls.${platformTag()}.node`);
  try { binding = require(filename); } catch (cause) {
    const build = process.versions.bun ? 'pnpm run build:bun' : 'pnpm run build';
    throw new Error(`Cannot load the rustls addon for ${process.platform}/${process.arch}. Run ${build} with Rust and a C/C++ toolchain installed.`, { cause });
  }
  return binding;
};
