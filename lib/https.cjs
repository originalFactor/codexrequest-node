'use strict';
const native = require('node:https');
const { ClientRequest } = require('node:http');
const { urlToHttpOptions } = require('node:url');
const tls = require('./tls.cjs');

class Agent extends native.Agent {
  constructor(options = {}) {
    super(options);
    this._codexContexts = new Map();
  }
  createConnection(options, callback) {
    const merged = { ...options, ALPNProtocols: options.ALPNProtocols ?? ['http/1.1'] };
    if (merged.ALPNProtocols.some(protocol => protocol !== 'http/1.1')) {
      throw new TypeError('https.request uses HTTP/1.1; use fetch or http2.connect for HTTP/2');
    }
    const key = this.getName(merged);
    let context = this._codexContexts.get(key);
    if (!context) {
      context = tls.createSecureContext(merged);
      if (this._codexContexts.size >= 100) this._codexContexts.delete(this._codexContexts.keys().next().value);
      this._codexContexts.set(key, context);
    }
    // Return synchronously, as https.Agent does. ClientRequest owns socket errors.
    return tls.connect({ ...merged, path: undefined, _codexContext: context });
  }
  destroy() { this._codexContexts.clear(); super.destroy(); }
}

const globalAgent = new Agent({ keepAlive: true, scheduling: 'lifo', timeout: 5000 });
function request(input, options, callback) {
  if (typeof options === 'function') { callback = options; options = undefined; }
  let opts;
  if (typeof input === 'string' || input instanceof URL) opts = { ...urlToHttpOptions(new URL(input)), ...options };
  else opts = { ...input, ...options };
  opts._defaultAgent = module.exports.globalAgent;
  return new ClientRequest(opts, callback);
}
function get(...args) { const req = request(...args); req.end(); return req; }
module.exports = { ...native, Agent, globalAgent, request, get };
