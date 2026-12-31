'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const nativeHttp = require('node:http');
const nativeHttps = require('node:https');
const nativeHttp2 = require('node:http2');
const net = require('node:net');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { X509Certificate } = require('node:crypto');
const { WebSocketServer, WebSocket: WsClient } = require('ws');
const api = require('../');
const { ca, cert, key, listen, stop, body } = require('./helpers.cjs');
const web = process.versions.bun ? require('undici/index.js') : globalThis;
after(() => api.close());

test('HTTP exports use native requests, URL/options overloads, headers and streaming', async () => {
  assert.equal(api.http, nativeHttp);
  const server = nativeHttp.createServer(async (req, res) => { res.setHeader('x-path', req.url); res.end(await body(req)); });
  const port = await listen(server);
  try {
    const req = api.http.request(`http://127.0.0.1:${port}/upload`, { method: 'POST' });
    assert.ok(req instanceof nativeHttp.ClientRequest);
    req.write('one'); req.end('two');
    const [res] = await once(req, 'response');
    assert.equal(res.headers['x-path'], '/upload');
    assert.equal(await body(res), 'onetwo');
  } finally { await stop(server); }
});

test('HTTPS returns native ClientRequest/IncomingMessage and reuses rustls sockets', async () => {
  const server = nativeHttp2.createSecureServer({ cert, key, allowHTTP1: true }, async (req, res) => {
    res.writeHead(201, { 'x-path': req.url });
    res.write(await body(req));
    res.end('!');
  });
  const port = await listen(server);
  const agent = new api.https.Agent({ ca, keepAlive: true, maxSockets: 1 });
  try {
    const req = api.https.request(new URL(`https://127.0.0.1:${port}/hello?q=1`), { method: 'POST', agent });
    assert.ok(req instanceof nativeHttp.ClientRequest);
    req.setHeader('x-test', 'works');
    const expected = 'abc'.repeat(250000);
    req.write(expected.slice(0, 120000)); req.end(expected.slice(120000));
    const [res] = await once(req, 'response');
    assert.ok(res instanceof nativeHttp.IncomingMessage);
    assert.equal(res.statusCode, 201);
    assert.equal(res.headers['x-path'], '/hello?q=1');
    assert.equal(await body(res), expected + '!');
    const socket = req.socket;
    assert.ok(socket instanceof api.tls.TLSSocket);
    assert.equal(socket.authorized, true);
    assert.equal(socket.alpnProtocol, 'http/1.1');
    assert.ok(socket.getProtocol().startsWith('TLSv1.'));
    assert.match(socket.getPeerCertificate().subject.CN, /localhost/);
    const second = api.https.get({ hostname: '127.0.0.1', port, path: '/again', agent });
    const [secondRes] = await once(second, 'response');
    assert.equal(await body(secondRes), '!');
    assert.equal(second.socket, socket);
    assert.equal(second.reusedSocket, true);
  } finally { agent.destroy(); await stop(server); }
});

test('HTTPS enforces chain validation and server identity; explicit opt-out is supported', async () => {
  const server = nativeHttps.createServer({ cert, key }, (_, res) => res.end('ok'));
  const port = await listen(server);
  try {
    await assert.rejects(once(api.https.get({ host: '127.0.0.1', port, agent: false }), 'response'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
    await assert.rejects(once(api.https.get({ host: '127.0.0.1', port, ca, servername: 'wrong.invalid', agent: false }), 'response'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
    const req = api.https.get({ host: '127.0.0.1', port, rejectUnauthorized: false, agent: false });
    const [res] = await once(req, 'response');
    assert.equal(await body(res), 'ok');
    assert.equal(req.socket.authorized, false);
    assert.ok(req.socket instanceof api.tls.TLSSocket);
    const defaultReq = api.https.get({ host: '127.0.0.1', port, ca });
    const [defaultRes] = await once(defaultReq, 'response');
    assert.equal(await body(defaultRes), 'ok');
    assert.ok(defaultReq.socket instanceof api.tls.TLSSocket);
  } finally { await stop(server); }
});

test('HTTPS supports TLS 1.2, mutual TLS and request abort signals', async () => {
  const server = nativeHttps.createServer({ cert, key, ca, requestCert: true, rejectUnauthorized: true, maxVersion: 'TLSv1.2' }, (req, res) => {
    if (req.url !== '/hang') res.end(req.socket.authorized ? 'authorized' : 'no');
  });
  const port = await listen(server);
  const agent = new api.https.Agent({ ca, cert, key, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' });
  try {
    const req = api.https.get({ hostname: '127.0.0.1', port, agent });
    const [res] = await once(req, 'response');
    assert.equal(await body(res), 'authorized');
    assert.equal(req.socket.getProtocol(), 'TLSv1.2');
    const controller = new AbortController();
    const hanging = api.https.get({ hostname: '127.0.0.1', port, path: '/hang', agent, signal: controller.signal });
    const error = once(hanging, 'error');
    controller.abort();
    assert.equal((await error)[0].code, 'ABORT_ERR');
  } finally { agent.destroy(); await stop(server); }
});

test('request timeout and refused connections preserve Node error/event behavior', async () => {
  const server = net.createServer(socket => socket.on('error', () => {}));
  const connections = new Set();
  server.on('connection', socket => { connections.add(socket); socket.on('close', () => connections.delete(socket)); });
  const port = await listen(server);
  try {
    const req = api.https.get({ host: '127.0.0.1', port, timeout: 50, agent: false });
    const error = once(req, 'error');
    req.on('timeout', () => req.destroy(Object.assign(new Error('request timeout'), { code: 'TEST_TIMEOUT' })));
    assert.equal((await error)[0].code, 'TEST_TIMEOUT');
  } finally { for (const socket of connections) socket.destroy(); await stop(server); }
  const req = api.https.get({ host: '127.0.0.1', port, agent: false });
  assert.equal((await once(req, 'error'))[0].code, 'ECONNREFUSED');
});

test('fetch negotiates HTTP/2 with the Codex HTTPS ALPN order and returns a Response', async () => {
  const server = nativeHttp2.createSecureServer({ cert, key, allowHTTP1: true });
  server.on('request', async (req, res) => { res.setHeader('x-http-version', req.httpVersion); res.end(await body(req) || 'h2'); });
  const port = await listen(server);
  const dispatcher = api.createDispatcher({ tls: { ca } });
  try {
    const res = await api.fetch(`https://127.0.0.1:${port}`, { dispatcher });
    assert.ok(res instanceof web.Response);
    assert.equal(res.headers.get('x-http-version'), '2.0');
    assert.equal(await res.text(), 'h2');
    const posted = await api.fetch(`https://127.0.0.1:${port}/`, { dispatcher, method: 'POST', body: 'payload' });
    assert.equal(await posted.text(), 'payload');
  } finally { await dispatcher.destroy(); await stop(server); }
});

test('fetch handles HTTP, HTTP/1.1 TLS fallback, redirects, streaming and AbortSignal', async () => {
  const server = nativeHttps.createServer({ cert, key }, (req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { location: '/ok' }); res.end(); }
    else if (req.url !== '/hang') { res.write('one'); res.end('two'); }
  });
  const port = await listen(server);
  const dispatcher = api.createDispatcher({ tls: { ca } });
  try {
    const res = await api.fetch(`https://127.0.0.1:${port}/redirect`, { dispatcher });
    assert.equal(res.redirected, true);
    assert.equal(await res.text(), 'onetwo');
    await assert.rejects(api.fetch(`https://127.0.0.1:${port}/hang`, { dispatcher, signal: AbortSignal.timeout(50) }), { name: 'TimeoutError' });
  } finally { await dispatcher.destroy(); await stop(server); }
});

test('fetch accepts native Request objects, overrides, streaming bodies and abort signals', async () => {
  const server = nativeHttps.createServer({ cert, key }, async (req, res) => {
    res.setHeader('x-method', req.method);
    res.setHeader('x-request', req.headers['x-request'] || '');
    res.end(await body(req));
  });
  const port = await listen(server);
  const url = `https://127.0.0.1:${port}/request`;
  const dispatcher = api.createDispatcher({ tls: { ca } });
  try {
    const request = new Request(url, { method: 'POST', headers: { 'x-request': 'original' }, body: 'original' });
    const res = await api.fetch(request, { dispatcher, headers: new Headers({ 'x-request': 'override' }), body: 'override' });
    assert.equal(res.url, url);
    assert.equal(res.headers.get('x-method'), 'POST');
    assert.equal(res.headers.get('x-request'), 'override');
    const clone = res.clone();
    assert.equal(await res.text(), 'override');
    assert.equal(await clone.text(), 'override');
    const streamed = new Request(url, {
      method: 'POST', duplex: 'half',
      body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('streamed')); controller.close(); } })
    });
    assert.equal(await (await api.fetch(streamed, { dispatcher })).text(), 'streamed');
    assert.equal(streamed.bodyUsed, true);
    await assert.rejects(api.fetch(streamed, { dispatcher }), TypeError);
    const controller = new AbortController();
    const reason = new Error('cancelled request');
    controller.abort(reason);
    await assert.rejects(api.fetch(new Request(url, { signal: controller.signal }), { dispatcher }), error => error === reason);
  } finally { await dispatcher.destroy(); await stop(server); }
});

test('http2.connect returns a native session over the rustls stream', async () => {
  const server = nativeHttp2.createSecureServer({ cert, key });
  server.on('stream', stream => { stream.respond({ ':status': 200 }); stream.end('native h2'); });
  const port = await listen(server);
  const session = api.http2.connect(`https://127.0.0.1:${port}`, { ca });
  try {
    await once(session, 'connect');
    const req = session.request({ ':path': '/' });
    req.end();
    assert.equal(await body(req), 'native h2');
  } finally { session.destroy(); await stop(server); }
});

for (const secure of [false, true]) test(`${secure ? 'WSS' : 'WS'} uses WebSocket events, text/binary frames, subprotocols and close`, async () => {
  const server = secure ? nativeHttps.createServer({ cert, key }) : nativeHttp.createServer();
  const wss = new WebSocketServer({ server });
  wss.on('connection', ws => ws.on('message', (data, binary) => ws.send(data, { binary })));
  const port = await listen(server);
  const dispatcher = api.createDispatcher({ profile: 'websocket', tls: { ca } });
  const ws = new api.WebSocket(`${secure ? 'wss' : 'ws'}://127.0.0.1:${port}/echo`, { protocols: ['echo'], dispatcher });
  try {
    assert.ok(ws instanceof web.WebSocket);
    assert.ok(ws instanceof EventTarget);
    await once(ws, 'open');
    assert.equal(ws.protocol, 'echo');
    let message = once(ws, 'message');
    ws.send('hello');
    assert.equal((await message)[0].data, 'hello');
    ws.binaryType = 'arraybuffer';
    message = once(ws, 'message');
    ws.send(Uint8Array.from([1, 2, 3]));
    assert.deepEqual(Buffer.from((await message)[0].data), Buffer.from([1, 2, 3]));
    const closed = once(ws, 'close');
    ws.close(1000, 'done');
    const [event] = await closed;
    assert.equal(event.code, 1000);
    assert.equal(event.reason, 'done');
  } finally { for (const ws of wss.clients) ws.terminate(); await dispatcher.destroy(); await new Promise(resolve => wss.close(resolve)); await stop(server); }
});

test('unsupported TLS overrides fail explicitly; CJS and ESM exports load', async () => {
  assert.throws(() => api.tls.createSecureContext({ ciphers: 'DEFAULT' }), { code: 'ERR_CODEX_TLS_OPTION' });
  assert.throws(() => api.tls.createSecureContext({ ALPNProtocols: Buffer.from([2, 104, 50]) }), /ALPNProtocols/);
  const esm = await import('../lib/index.mjs');
  assert.equal(esm.https, api.https);
  assert.equal((await import('codexrequest-node/https')).request, api.https.request);
  assert.equal((await import('codexrequest-node/http2')).connect, api.http2.connect);
  assert.equal((await import('codexrequest-node/tls')).connect, api.tls.connect);
  assert.equal(require('codexrequest-node/https').request, api.https.request);
  assert.ok(api.tls.getProfile()[0].includes('rustls/0.23.46 aws-lc-rs/1.18.1'));
});

test('the HTTPS Agent also works with native HTTPS and the ws package upgrade path', async () => {
  const server = nativeHttps.createServer({ cert, key }, (_, res) => res.end('native'));
  const wss = new WebSocketServer({ server });
  wss.on('connection', ws => ws.on('message', data => ws.send(data)));
  const port = await listen(server);
  const agent = new api.https.Agent({ ca });
  try {
    const req = nativeHttps.get(`https://127.0.0.1:${port}/`, { agent });
    const [res] = await once(req, 'response');
    assert.equal(await body(res), 'native');
    assert.ok(req.socket instanceof api.tls.TLSSocket);
    const ws = new WsClient(`wss://127.0.0.1:${port}/`, { agent });
    await once(ws, 'open');
    const response = once(ws, 'message');
    ws.send('upgrade');
    assert.equal((await response)[0].toString(), 'upgrade');
    const closed = once(ws, 'close');
    ws.close();
    await closed;
  } finally {
    for (const ws of wss.clients) ws.terminate();
    agent.destroy();
    await new Promise(resolve => wss.close(resolve));
    await stop(server);
  }
});

test('Codex CA environment precedence, empty overrides and explicit DER trust work', async () => {
  const server = nativeHttps.createServer({ cert, key }, (_, res) => res.end('trusted'));
  const port = await listen(server);
  const caFile = path.join(__dirname, 'fixtures/ca.pem');
  const missing = path.join(__dirname, 'fixtures/does-not-exist.pem');
  const probe = (codexCa, sslCa, explicit = false) => new Promise((resolve, reject) => {
    const script = `
      const { https } = require('./');
      const options = { host: '127.0.0.1', port: ${port} };
      if (${explicit}) options.ca = require('node:fs').readFileSync(${JSON.stringify(caFile)});
      try {
        https.get(options, res => {
          res.resume(); res.on('end', () => { https.globalAgent.destroy(); process.stdout.write('trusted'); });
        }).on('error', () => { https.globalAgent.destroy(); process.exitCode = 1; });
      } catch (error) { process.stdout.write(error.code); process.exitCode = 1; }
    `;
    const child = spawn(process.execPath, ['-e', script], {
      cwd: path.resolve(__dirname, '..'), windowsHide: true,
      env: { ...process.env, CODEX_CA_CERTIFICATE: codexCa, SSL_CERT_FILE: sslCa }
    });
    let output = ''; let stderr = '';
    child.stdout.on('data', bytes => { output += bytes; });
    child.stderr.on('data', bytes => { stderr += bytes; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, output, stderr }));
  });
  try {
    assert.equal((await probe(caFile, missing)).output, 'trusted');
    assert.equal((await probe('', caFile)).output, 'trusted');
    const failed = await probe(missing, caFile);
    assert.equal(failed.code, 1);
    assert.equal(failed.output, 'ENOENT');
    assert.equal((await probe(missing, missing, true)).output, 'trusted');
    const req = api.https.get({ host: '127.0.0.1', port, ca: new X509Certificate(ca).raw, agent: false });
    const [res] = await once(req, 'response');
    assert.equal(await body(res), 'trusted');
  } finally { await stop(server); }
});
