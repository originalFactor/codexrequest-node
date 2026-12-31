'use strict';
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
exports.ca = readFileSync(path.join(__dirname, 'fixtures/ca.pem'));
exports.cert = readFileSync(path.join(__dirname, 'fixtures/server.pem'));
exports.key = readFileSync(path.join(__dirname, 'fixtures/server-key.pem'));
exports.listen = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
exports.stop = async server => {
  server.closeAllConnections?.();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
};
exports.body = async stream => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
};
