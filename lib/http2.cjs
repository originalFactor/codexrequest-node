'use strict';
const native = require('node:http2');
const tls = require('./tls.cjs');
function connect(authority, options, listener) {
  if (typeof options === 'function') { listener = options; options = {}; }
  const url = new URL(authority);
  if (url.protocol !== 'https:') return native.connect(authority, options, listener);
  options = { ...options };
  options.createConnection ??= () => tls.connect({ ...options, host: url.hostname, port: url.port || 443, ALPNProtocols: ['h2', 'http/1.1'] });
  return native.connect(authority, options, listener);
}
module.exports = { ...native, connect };
