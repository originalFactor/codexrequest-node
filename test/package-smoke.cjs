'use strict';
const assert = require('node:assert/strict');
const nativeHttps = require('node:https');
const { once } = require('node:events');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createRequire } = require('node:module');
const { cert, key, ca, listen, stop, body } = require('./helpers.cjs');

(async () => {
  const consumer = path.resolve(process.argv[2] || '.artifacts/smoke');
  const consume = createRequire(path.join(consumer, 'package.json'));
  const api = consume('codexrequest-node');
  const entry = consume.resolve('codexrequest-node');
  const esm = await import(pathToFileURL(path.join(path.dirname(entry), 'index.mjs')));
  assert.equal(esm.https, api.https);
  assert.equal(consume('codexrequest-node/https').Agent, api.https.Agent);
  const server = nativeHttps.createServer({ cert, key }, (_, res) => res.end('installed'));
  const port = await listen(server);
  try {
    const req = api.https.get({ host: '127.0.0.1', port, ca });
    const [res] = await once(req, 'response');
    assert.equal(await body(res), 'installed');
    assert.ok(req.socket instanceof api.tls.TLSSocket);
    assert.ok(api.tls.getProfile()[0].includes('rustls/0.23.46'));
  } finally { await api.close(); await stop(server); }
  console.log('Installed tarball: CJS, ESM, subpath exports, native addon and HTTPS verified.');
})().catch(error => { console.error(error); process.exitCode = 1; });
