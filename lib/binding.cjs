'use strict';
const path = require('node:path');
const platformTag = require('../scripts/platform.cjs');
let binding;
module.exports = function loadBinding() {
  if (binding) return binding;
  const filename = path.resolve(__dirname, `../native/codex_tls.${platformTag()}.node`);
  try { binding = require(filename); } catch (cause) {
    throw new Error(`Cannot load the rustls addon for ${process.platform}/${process.arch}. Run npm run build with Rust and a C/C++ toolchain installed.`, { cause });
  }
  return binding;
};
