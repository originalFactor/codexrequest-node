'use strict';
const net = require('node:net');
const { Duplex } = require('node:stream');
const { X509Certificate } = require('node:crypto');
const { readFileSync } = require('node:fs');
const loadBinding = require('./binding.cjs');

function unsupported(name) {
  return Object.assign(new TypeError(`${name} is not supported by the Codex rustls transport`), { code: 'ERR_CODEX_TLS_OPTION' });
}

function buffers(value) {
  if (value == null) return undefined;
  return (Array.isArray(value) ? value : [value]).map(item => {
    if (typeof item === 'string') return Buffer.from(item);
    if (Buffer.isBuffer(item) || item instanceof Uint8Array) return Buffer.from(item);
    throw new TypeError('Certificate and key material must be strings or Buffers');
  });
}

function normalize(options) {
  for (const key of ['ciphers', 'ecdhCurve', 'sigalgs', 'secureContext', 'secureOptions', 'secureProtocol', 'session', 'pfx', 'passphrase', 'checkServerIdentity', 'pskCallback', 'enableTrace', 'requestOCSP', 'ALPNCallback']) {
    if (options[key] != null) throw unsupported(key);
  }
  for (const key of ['minVersion', 'maxVersion']) {
    if (options[key] != null && !['TLSv1.2', 'TLSv1.3'].includes(options[key])) throw unsupported(`${key}=${options[key]}`);
  }
  if (options.minVersion === 'TLSv1.3' && options.maxVersion === 'TLSv1.2') throw new TypeError('minVersion exceeds maxVersion');
  const alpn = options.ALPNProtocols ?? [];
  if (!Array.isArray(alpn) || alpn.some(p => typeof p !== 'string' || Buffer.byteLength(p) < 1 || Buffer.byteLength(p) > 255)) {
    throw new TypeError('ALPNProtocols must be an array of protocol strings (1–255 bytes each)');
  }
  let extraCa;
  if (options.ca == null) {
    const file = process.env.CODEX_CA_CERTIFICATE || process.env.SSL_CERT_FILE;
    if (file) extraCa = [readFileSync(file)];
  }
  return { ca: buffers(options.ca), extraCa, cert: buffers(options.cert), key: buffers(options.key)?.[0],
    rejectUnauthorized: options.rejectUnauthorized !== false, alpnProtocols: alpn,
    minVersion: options.minVersion, maxVersion: options.maxVersion, enableSni: options.servername !== '' };
}

function createSecureContext(options = {}) {
  const normalized = normalize(options);
  return { native: new (loadBinding().NativeTlsContext)(normalized), verified: normalized.rejectUnauthorized };
}

function tlsError(error) {
  if (error.code && error.code !== 'GenericFailure') return error;
  if (/NotValidForName|not valid for name/i.test(error.message)) error.code = 'ERR_TLS_CERT_ALTNAME_INVALID';
  else if (/Expired/i.test(error.message)) error.code = 'CERT_HAS_EXPIRED';
  else if (/UnknownIssuer/i.test(error.message)) error.code = 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';
  else if (/certificate/i.test(error.message)) error.code = 'ERR_TLS_CERT_VALIDATION';
  else error.code = 'ERR_TLS_HANDSHAKE';
  return error;
}

class TLSSocket extends Duplex {
  constructor(socket, options = {}) {
    super({ allowHalfOpen: false, highWaterMark: options.highWaterMark ?? 16384 });
    this.encrypted = true;
    this.authorized = false;
    this.authorizationError = null;
    this.alpnProtocol = false;
    this.servername = options.servername ?? options.host ?? options.hostname ?? 'localhost';
    this._secureEstablished = false;
    this._pendingWrite = null;
    this._peerClosed = false;
    this._raw = socket;
    this._context = options._codexContext ?? createSecureContext(options);
    this._session = this._context.native.createSession(this.servername || options.host || options.hostname || 'localhost');
    this._timer = null;
    const timeout = options.handshakeTimeout ?? 10000;
    if (!Number.isFinite(timeout) || timeout < 0) throw new RangeError('handshakeTimeout must be a non-negative number');
    if (timeout > 0) {
      this._timer = setTimeout(() => this.destroy(Object.assign(new Error('TLS connection timed out'), { code: 'ETIMEDOUT' })), timeout);
      this._timer.unref();
    }
    socket.on('error', error => this.destroy(error));
    socket.on('timeout', () => this.emit('timeout'));
    socket.on('lookup', (...args) => this.emit('lookup', ...args));
    socket.on('data', chunk => this._receive(chunk));
    socket.on('end', () => {
      if (!this._secureEstablished) this.destroy(Object.assign(new Error('Socket closed before TLS handshake completed'), { code: 'ECONNRESET' }));
      else this.push(null);
    });
    socket.on('close', () => {
      if (!this.destroyed) this.destroy(this._secureEstablished ? undefined : Object.assign(new Error('Socket closed before TLS handshake completed'), { code: 'ECONNRESET' }));
    });
    const start = () => {
      if (this.destroyed) return;
      this.emit('connect');
      try { socket.write(this._session.start()); } catch (error) { this.destroy(tlsError(error)); }
    };
    if (socket.connecting) socket.once('connect', start);
    else queueMicrotask(start);
  }

  _receive(chunk) {
    if (this.destroyed) return;
    try {
      const packet = this._session.receive(chunk);
      if (packet.encrypted.length) this._raw.write(packet.encrypted);
      if (!packet.handshaking && !this._secureEstablished) {
        this._secureEstablished = true;
        clearTimeout(this._timer);
        this._info = this._session.info();
        this.alpnProtocol = this._info.alpnProtocol || false;
        this.authorized = this._context.verified;
        this.authorizationError = this.authorized ? null : 'UNVERIFIED';
        this.emit('secureConnect');
        const pending = this._pendingWrite;
        this._pendingWrite = null;
        if (pending) this._write(pending.chunk, pending.encoding, pending.callback);
      }
      if (packet.plaintext.length && !this.push(packet.plaintext)) this._raw.pause();
      if (packet.peerClosed) { this._peerClosed = true; this.push(null); }
    } catch (error) { this.destroy(tlsError(error)); }
  }

  _read() { this._raw.resume(); }

  _write(chunk, encoding, callback) {
    if (!this._secureEstablished) { this._pendingWrite = { chunk, encoding, callback }; return; }
    try {
      const encrypted = [];
      for (let offset = 0; offset < chunk.length; offset += 65536) {
        encrypted.push(this._session.write(chunk.subarray(offset, offset + 65536)));
      }
      this._raw.write(Buffer.concat(encrypted), callback);
    } catch (error) { callback(tlsError(error)); }
  }

  _final(callback) {
    try { this._raw.end(this._session.close(), callback); } catch (error) { callback(tlsError(error)); }
  }

  _destroy(error, callback) {
    clearTimeout(this._timer);
    const pending = this._pendingWrite;
    this._pendingWrite = null;
    if (pending) pending.callback(error || Object.assign(new Error('Socket destroyed'), { code: 'ECONNRESET' }));
    this._raw.destroy();
    callback(error);
  }

  get connecting() { return this._raw.connecting; }
  get pending() { return !this._secureEstablished; }
  get remoteAddress() { return this._raw.remoteAddress; }
  get remotePort() { return this._raw.remotePort; }
  get remoteFamily() { return this._raw.remoteFamily; }
  get localAddress() { return this._raw.localAddress; }
  get localPort() { return this._raw.localPort; }
  get localFamily() { return this._raw.localFamily; }
  get bytesRead() { return this._raw.bytesRead; }
  get bytesWritten() { return this._raw.bytesWritten; }
  address() { return this._raw.address(); }
  setTimeout(ms, callback) { if (callback) this.once('timeout', callback); this._raw.setTimeout(ms); return this; }
  setNoDelay(value = true) { this._raw.setNoDelay(value); return this; }
  setKeepAlive(value = false, delay = 0) { this._raw.setKeepAlive(value, delay); return this; }
  ref() { this._raw.ref(); this._timer?.ref(); return this; }
  unref() { this._raw.unref(); this._timer?.unref(); return this; }
  resetAndDestroy() { this.destroy(); return this; }
  getProtocol() { return this._info?.protocol ?? null; }
  getCipher() { const name = this._info?.cipher; return name ? { name, standardName: name, version: this.getProtocol() } : undefined; }
  isSessionReused() { return this._info?.resumed ?? false; }
  getPeerX509Certificate() { const cert = this._info?.peerCertificates[0]; return cert ? new X509Certificate(cert) : undefined; }
  getPeerCertificate(detailed = false) {
    const chain = this._info?.peerCertificates ?? [];
    const certs = chain.map(raw => new X509Certificate(raw).toLegacyObject());
    if (detailed) for (let i = 0; i + 1 < certs.length; i++) certs[i].issuerCertificate = certs[i + 1];
    return certs[0] ?? {};
  }
}

function connect(...args) {
  let options;
  if (args[0] !== null && typeof args[0] === 'object') options = { ...args.shift() };
  else {
    options = { port: args.shift() };
    if (typeof args[0] === 'string') options.host = args.shift();
    if (args[0] !== null && typeof args[0] === 'object') Object.assign(options, args.shift());
  }
  const callback = typeof args[0] === 'function' ? args[0] : undefined;
  options ??= {};
  options.host ??= options.hostname ?? 'localhost';
  options.host = options.host.replace(/^\[|\]$/g, '');
  options._codexContext ??= createSecureContext(options);
  const raw = options.socket || net.connect({ ...options, path: options.socketPath ?? options.path });
  let socket;
  try { socket = new TLSSocket(raw, options); } catch (error) { raw.destroy(); throw error; }
  if (callback) socket.once('secureConnect', callback);
  if (options.timeout != null) socket.setTimeout(options.timeout);
  return socket;
}

exports.connect = connect;
exports.createConnection = connect;
exports.createSecureContext = createSecureContext;
exports.TLSSocket = TLSSocket;
exports.getProfile = () => loadBinding().tlsProfile();
