'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const api = require('../');

function describeHello(data) {
  assert.equal(data[0], 1, 'handshake type is ClientHello');
  let at = 4;
  const legacyVersion = data.readUInt16BE(at); at += 2 + 32;
  const sessionIdLength = data[at++]; at += sessionIdLength;
  const take16 = () => { const n = data.readUInt16BE(at); at += 2; return n; };
  const suitesEnd = at + 2 + data.readUInt16BE(at);
  const cipherSuites = []; take16();
  while (at < suitesEnd) cipherSuites.push(take16());
  at += 1 + data[at];
  const end = at + 2 + data.readUInt16BE(at); take16();
  const extensions = {};
  while (at < end) {
    const type = take16(); const length = take16();
    extensions[type] = data.subarray(at, at + length); at += length;
  }
  const u16s = bytes => { const out = []; for (let i = 0; i < bytes.length; i += 2) out.push(bytes.readUInt16BE(i)); return out; };
  const keyShares = [];
  if (extensions[51]) {
    const bytes = extensions[51];
    for (let i = 2; i < bytes.length;) {
      const group = bytes.readUInt16BE(i); const length = bytes.readUInt16BE(i + 2);
      keyShares.push({ group, length }); i += 4 + length;
    }
  }
  const alpn = [];
  if (extensions[16]) for (let i = 2; i < extensions[16].length;) {
    const n = extensions[16][i++]; alpn.push(extensions[16].subarray(i, i + n).toString()); i += n;
  }
  // rustls randomizes extension order. Entropy-bearing random/session/key bytes
  // are intentionally excluded. All other extension payloads are compared.
  const stableExtensions = Object.fromEntries(Object.entries(extensions)
    .filter(([key]) => !['51', '35', '41', '21'].includes(key))
    .map(([key, bytes]) => [key, bytes.toString('hex')]));
  return { legacyVersion, sessionIdLength, cipherSuites,
    extensionTypes: Object.keys(extensions).map(Number).sort((a, b) => a - b),
    supportedGroups: extensions[10] ? u16s(extensions[10].subarray(2)) : [],
    signatureSchemes: extensions[13] ? u16s(extensions[13].subarray(2)) : [],
    supportedVersions: extensions[43] ? u16s(extensions[43].subarray(1)) : [],
    keyShares, alpn, stableExtensions };
}

async function capture(start) {
  let resolve; let reject;
  const captured = new Promise((yes, no) => { resolve = yes; reject = no; });
  const server = net.createServer(socket => {
    let records = Buffer.alloc(0);
    let handshake = Buffer.alloc(0);
    socket.on('error', reject);
    socket.on('data', chunk => {
      records = Buffer.concat([records, chunk]);
      while (records.length >= 5 && records.length >= 5 + records.readUInt16BE(3)) {
        const length = records.readUInt16BE(3);
        if (records[0] === 22) handshake = Buffer.concat([handshake, records.subarray(5, 5 + length)]);
        records = records.subarray(5 + length);
        if (handshake.length >= 4 && handshake.length >= 4 + handshake.readUIntBE(1, 3)) {
          try { resolve(describeHello(handshake)); } catch (error) { reject(error); }
          socket.destroy(); return;
        }
      }
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let cleanup;
  try { cleanup = start(server.address().port); return await captured; }
  finally { cleanup?.(); await new Promise(resolve => server.close(resolve)); }
}

for (const profile of ['https', 'http1', 'websocket']) test(`ClientHello ${profile} matches the independent reference recipe`, { timeout: 10000 }, async () => {
  const executable = path.resolve(__dirname, '../native/target/debug/examples/reference_hello' + (process.platform === 'win32' ? '.exe' : ''));
  const expected = await capture(port => {
    const child = spawn(executable, [`127.0.0.1:${port}`, profile], { stdio: 'inherit', windowsHide: true });
    child.on('error', error => { throw error; });
    return () => child.kill();
  });
  const actual = await capture(port => {
    if (profile === 'http1') {
      const req = api.https.get({ host: '127.0.0.1', port, servername: 'localhost', agent: false });
      req.on('error', () => {}); return () => req.destroy();
    }
    const dispatcher = api.createDispatcher({ profile, tls: { servername: 'localhost' } });
    if (profile === 'websocket') {
      const ws = new api.WebSocket(`wss://127.0.0.1:${port}`, { dispatcher });
      ws.addEventListener('error', () => {});
    } else api.fetch(`https://127.0.0.1:${port}`, { dispatcher }).catch(() => {});
    return () => { dispatcher.destroy().catch(() => {}); };
  });
  assert.deepEqual(actual, expected);
  assert.deepEqual(actual.alpn, profile === 'https' ? ['h2', 'http/1.1'] : profile === 'http1' ? ['http/1.1'] : []);
  assert.deepEqual(actual.supportedGroups, [4588, 29, 23, 24]);
  assert.deepEqual(actual.supportedVersions, [772, 771]);
  assert.ok(actual.signatureSchemes.includes(1539), 'P-521/SHA-512 is advertised');
  assert.deepEqual(actual.cipherSuites.slice(0, 3), [4866, 4865, 4867]);
});
