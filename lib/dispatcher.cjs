'use strict';
const net = require('node:net');
// The explicit entry point bypasses Bun's built-in, partial Undici shim.
const { Agent } = require('undici/index.js');
const tls = require('./tls.cjs');

function createDispatcher(options = {}) {
  const { tls: tlsOptions = {}, profile = 'https', connectTimeout = 10000, ...agentOptions } = options;
  if (!Number.isFinite(connectTimeout) || connectTimeout < 0) throw new RangeError('connectTimeout must be a non-negative number');
  if (!['https', 'websocket', 'http1'].includes(profile)) throw new TypeError(`Unknown TLS profile: ${profile}`);
  const ALPNProtocols = profile === 'https' ? ['h2', 'http/1.1'] : profile === 'http1' ? ['http/1.1'] : [];
  let context;
  return new Agent({
    ...agentOptions, allowH2: profile === 'https',
    connect(params, callback) {
      let socket;
      let timer;
      let completed = false;
      const done = error => {
        if (completed) return;
        completed = true;
        clearTimeout(timer);
        socket?.removeListener('error', done);
        if (error) { socket?.destroy(); callback(error, null); } else callback(null, socket);
      };
      try {
        const host = params.hostname.replace(/^\[|\]$/g, '');
        const common = { host, port: Number(params.port) || (params.protocol === 'https:' ? 443 : 80),
          localAddress: params.localAddress ?? undefined, path: params.socketPath ?? undefined };
        if (params.protocol === 'https:') {
          context ??= tls.createSecureContext({ ...tlsOptions, ALPNProtocols });
          socket = tls.connect({ ...tlsOptions, ...common, path: undefined, socketPath: params.socketPath,
            socket: params.httpSocket, servername: tlsOptions.servername ?? params.servername ?? host,
            ALPNProtocols, handshakeTimeout: connectTimeout, _codexContext: context });
        } else socket = net.connect(common);
        socket.setNoDelay(true);
        socket.setKeepAlive(true, 60000);
        socket.once('error', done);
        socket.once(params.protocol === 'https:' ? 'secureConnect' : 'connect', () => done());
        if (connectTimeout > 0) {
          timer = setTimeout(() => done(Object.assign(new Error('Connection timed out'), { code: 'UND_ERR_CONNECT_TIMEOUT' })), connectTimeout);
          timer.unref();
        }
      } catch (error) { queueMicrotask(() => done(error)); }
    }
  });
}
exports.createDispatcher = createDispatcher;
