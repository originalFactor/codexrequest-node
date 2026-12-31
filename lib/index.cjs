'use strict';
const { createDispatcher } = require('./dispatcher.cjs');
const http = require('./http.cjs');
const https = require('./https.cjs');
const http2 = require('./http2.cjs');
const tls = require('./tls.cjs');
let fetchDispatcher;
let websocketDispatcher;

function fetch(input, init) {
  fetchDispatcher ??= createDispatcher();
  return globalThis.fetch(input, { dispatcher: fetchDispatcher, ...init });
}

class WebSocket extends globalThis.WebSocket {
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
