'use strict';
const { createDispatcher } = require('./dispatcher.cjs');
const http = require('./http.cjs');
const https = require('./https.cjs');
const http2 = require('./http2.cjs');
const tls = require('./tls.cjs');
// Bun's native fetch/WebSocket do not use Undici's custom connector.
const web = process.versions.bun ? require('undici/index.js') : globalThis;
let fetchDispatcher;
let websocketDispatcher;

async function fetch(input, init) {
  fetchDispatcher ??= createDispatcher();
  // Undici cannot read Bun's native Request internals. Read the standard
  // fields directly so consuming a streamed body also consumes the input.
  if (web !== globalThis && input instanceof globalThis.Request) {
    const options = { ...init };
    for (const key of ['method', 'headers', 'cache', 'credentials', 'integrity',
      'keepalive', 'mode', 'redirect', 'referrer', 'referrerPolicy', 'signal']) {
      if (options[key] === undefined) options[key] = input[key];
    }
    if (options.body == null && input.body) {
      if (input.bodyUsed || input.body.locked) throw new TypeError('Request body has already been used');
      options.body = options.keepalive ? await input.arrayBuffer() : input.body;
    }
    options.duplex ??= 'half';
    input = new web.Request(input.url, options);
  }
  return web.fetch(input, { dispatcher: fetchDispatcher, ...init });
}

class WebSocket extends web.WebSocket {
  constructor(url, protocols = []) {
    websocketDispatcher ??= createDispatcher({ profile: 'websocket' });
    const options = typeof protocols === 'object' && !Array.isArray(protocols) && protocols !== null
      ? { dispatcher: websocketDispatcher, ...protocols }
      : { dispatcher: websocketDispatcher, protocols };
    super(url, options);
  }
}

async function close() {
  https.globalAgent.destroy();
  const dispatchers = [fetchDispatcher, websocketDispatcher].filter(Boolean);
  fetchDispatcher = websocketDispatcher = undefined;
  await Promise.all(dispatchers.map(dispatcher => dispatcher.close()));
}

exports.http = http;
exports.https = https;
exports.http2 = http2;
exports.tls = tls;
exports.fetch = fetch;
exports.WebSocket = WebSocket;
exports.createDispatcher = createDispatcher;
exports.close = close;
