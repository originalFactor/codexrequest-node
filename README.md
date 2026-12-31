# codexrequest-node

Node and Bun HTTP(S), fetch, HTTP/2 and WebSocket clients using the rustls/AWS-LC TLS stack found in the supplied Codex source. Requires Node **22.15 or newer**, or Bun **1.4.5 or newer**. CommonJS, ESM and TypeScript are supported.

The TLS engine is a Rust Node-API addon shared by both runtimes. It uses the reference's pinned rustls **0.23.46**, aws-lc-rs **1.18.1** and aws-lc-sys **0.45.0**, including its default cipher suites, signature schemes and key exchange groups. TCP and the public request interfaces use the current runtime's Node-compatible modules.

Install from npm with either package manager:

```sh
pnpm add codexrequest-node
# Or:
bun add codexrequest-node
```

To build this checkout and install a local tarball:

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm pack
# From the consuming project:
pnpm add /path/to/codexrequest-node-0.1.0.tgz
```

For Bun, build the checkout and run the same integration and fingerprint checks with Bun:

```sh
pnpm install --frozen-lockfile
pnpm run build:bun
pnpm run check:bun
pnpm pack
# From the consuming project:
bun add /path/to/codexrequest-node-0.1.0.tgz
```

Installation loads a bundled binary for the current platform and architecture. If one is absent, installation builds from the included Rust source. A source build requires Cargo/Rust and a C/C++ toolchain for AWS-LC; on Windows use Visual Studio Build Tools with the C++ workload, Windows SDK and CMake. Published multi-platform packages can include the binaries produced by the included CI workflow. No binary downloads run during installation.

Package managers that disable install scripts require a manual source build when no matching binary is bundled. From a consuming pnpm project, run `node node_modules/codexrequest-node/scripts/install.cjs` to build a missing binary. Bun may skip dependency lifecycle scripts unless the package is trusted; use `bun node_modules/codexrequest-node/scripts/install.cjs` in a Bun project. These commands only build when the platform binary is absent. Linux binary names distinguish glibc and musl.

Use `https` as a replacement for `node:https` in existing request code:

```js
import https from 'codexrequest-node/https';

const req = https.request('https://example.com/api', {
  method: 'POST',
  headers: { 'content-type': 'application/json' }
}, res => {
  console.log(res.statusCode, res.headers);
  res.setEncoding('utf8');
  res.on('data', chunk => process.stdout.write(chunk));
});
req.on('error', console.error);
req.end(JSON.stringify({ hello: 'world' }));
```

`request` and `get` accept the native URL, options and callback overloads and return the runtime's `node:http` `ClientRequest` and `IncomingMessage` instances. Request/response streams, headers, status codes, upgrades, keep-alive pooling, `Agent`, `agent: false`, timeouts and abort signals use that HTTP implementation. `codexrequest-node/http` re-exports `node:http`, since cleartext HTTP has no TLS fingerprint.

```js
const { https, http } = require('codexrequest-node');
const agent = new https.Agent({ keepAlive: true, maxSockets: 8 });
https.get('https://example.com', { agent }, res => {
  res.resume();
  res.on('end', () => agent.destroy());
}).on('error', console.error);
```

Use the fetch API for automatic HTTP/2 negotiation with Codex's rustls HTTPS ALPN order:

```js
import { fetch, close } from 'codexrequest-node';

try {
  const response = await fetch('https://example.com', {
    signal: AbortSignal.timeout(15000)
  });
  console.log(response.status, await response.text());
} finally {
  await close();
}
```

On Node, this calls the built-in `fetch` with a rustls dispatcher and returns a native `Response`. On Bun, it uses the installed Undici implementation and returns an Undici `Response`, keeping the custom rustls connector in control of TLS. Both support ordinary fetch methods, native `Request` inputs, bodies, streaming, redirects and abort signals. Configure a dispatcher to supply custom trust, client certificates or pool settings:

```js
import { readFileSync } from 'node:fs';
import { createDispatcher, fetch } from 'codexrequest-node';

const dispatcher = createDispatcher({
  tls: { ca: readFileSync('enterprise-ca.pem') },
  connections: 8,
  connectTimeout: 10000
});
try {
  const response = await fetch('https://internal.example', { dispatcher });
  console.log(await response.text());
} finally {
  await dispatcher.close();
}
```

The WebSocket API extends Node's native `WebSocket` on Node and Undici's `WebSocket` on Bun, preserving `EventTarget`, `addEventListener`, `onmessage`, `binaryType`, `send` and `close`:

```js
import { WebSocket } from 'codexrequest-node';

const socket = new WebSocket('wss://example.com/events', ['events-v1']);
socket.addEventListener('open', () => socket.send('hello'));
socket.addEventListener('message', event => {
  console.log(event.data);
  socket.close(1000, 'done');
});
socket.addEventListener('error', console.error);
```

Both `ws:` and `wss:` work. As with Node's implementation, the optional second argument can be an options dictionary: `{ protocols, headers, dispatcher }`. For a custom WSS dispatcher, use `createDispatcher({ profile: 'websocket', tls: { ca } })` so the TLS handshake omits ALPN as the reference's WebSocket configuration does. This interface uses Web API events; the separate `ws` package has a different API. On Bun, use these package exports for rustls transport; Bun's global `fetch` and `WebSocket` retain their own transport. Bun-specific extensions such as `Response.textStream()` and `WebSocket.ping()` are outside this package's API, and the returned Undici objects are not instances of Bun's global `Response` or `WebSocket`.

For native HTTP/2 sessions:

```js
import http2 from 'codexrequest-node/http2';

const session = http2.connect('https://example.com');
session.on('error', console.error);
const stream = session.request({ ':path': '/' });
stream.setEncoding('utf8');
stream.on('data', console.log);
stream.on('end', () => session.close());
stream.end();
```

TLS profiles select the ALPN appropriate for each interface:

| Interface / dispatcher profile | ALPN offered | HTTP transport |
| --- | --- | --- |
| `fetch` / `https` profile | `h2`, `http/1.1` | Native fetch/Undici, HTTP/2 or HTTP/1.1 |
| `http2.connect` | `h2`, `http/1.1` | Runtime's Node-compatible HTTP/2 |
| `https.request/get` / `http1` profile | `http/1.1` | Runtime's Node-compatible HTTP/1.1 |
| `WebSocket` / `websocket` profile | No ALPN extension | Node WebSocket/Undici over HTTP/1.1 |

Codex can use platform TLS or rustls depending on its route, options and operating system. This library implements its **rustls configuration**. It does not claim a universal Codex JA3/JA4 hash. rustls randomizes extension order; session resumption, SNI, protocol selection and the peer also affect the handshake. HTTP headers, HTTP/2 settings and WebSocket negotiation depend on the runtime and HTTP implementation. See [the TLS investigation](docs/tls-fingerprint.md) for evidence and exact limits.

Server certificates and hostnames are verified by default against native roots. `CODEX_CA_CERTIFICATE`, then `SSL_CERT_FILE`, selects an additional CA bundle; empty values are ignored. Explicit `ca` replaces default roots, following Node's convention, and bypasses those environment overrides. PEM and DER CAs, PEM client `cert`/`key`, `servername`, `minVersion`/`maxVersion` (`TLSv1.2` or `TLSv1.3`) and explicit `rejectUnauthorized: false` are supported. Supported cryptography comes from rustls/AWS-LC; incompatible OpenSSL controls such as `ciphers`, `ecdhCurve`, `sigalgs`, `pfx`, custom verification callbacks and OpenSSL `secureContext` objects produce explicit errors. `NODE_TLS_REJECT_UNAUTHORIZED` is not consulted.

`codexrequest-node/tls` exposes `connect`, `TLSSocket`, `createSecureContext` and `getProfile()` for diagnostics and custom connectors. Its TLS socket is a `Duplex` with the socket methods used by HTTP clients; it is not an OpenSSL `node:tls.TLSSocket`. OpenSSL session serialization, key logging and exporter APIs are not provided. Session resumption is managed inside each rustls context. A TLS handshake has a 10-second default deadline, configurable with `handshakeTimeout` (`0` disables it); dispatcher connections use `connectTimeout`.

Connections are direct. This package does not reproduce Codex's proxy discovery, authenticated proxy fallbacks, platform verifier behavior, cookie store, request headers, authentication or application policy. Supplying another agent, dispatcher or `http2.connect` connector delegates transport control to that object. Server creation exports retain Node's native behavior.

Use `close()` to close shared pools after active WebSockets have closed. Close custom agents, dispatchers and HTTP/2 sessions yourself. TLS record processing and handshake cryptography run in the calling JavaScript thread; TCP I/O remains asynchronous.

Development checks:

```sh
pnpm run build
pnpm test
pnpm run test:types
pnpm run test:fingerprint
```

Use pnpm **12.31.0**, pinned in `packageManager`, to manage this checkout. With Bun, use `pnpm run build:bun`, `pnpm run test:bun` and `pnpm run test:fingerprint:bun`, or `pnpm run check:bun` for all checks, including TypeScript. Commit `pnpm-lock.yaml` when changing dependencies.

The integration suite uses local servers and a dedicated test CA. The same suite runs on Node and Bun in CI on Windows, Linux and macOS. The fingerprint suite captures fresh ClientHellos from all three adapters and compares them with an independent Rust client configured from the reference. It compares public handshake structure while excluding random bytes, key material and randomized extension order. It does not contact external fingerprint services. The fixture private keys in `test/fixtures` are exclusively for local tests.

CI publishes to npm when a tag matching `v<package.json version>` is pushed, after all platform builds, Node/Bun checks and package smoke checks pass. The publish job downloads the tested `npm-package` artifact, which includes the native binaries from the build matrix, and publishes that exact tarball with pnpm. Stable versions use the `latest` dist-tag; prerelease versions use `next`. Branch pushes, pull requests and manual workflow runs build and test without publishing.

Configure npm trusted publishing once in the `codexrequest-node` package settings. Select GitHub Actions with owner `originalFactor`, repository `codexrequest-node` and workflow filename `ci.yml`; leave the environment name empty and enable direct publishing (the `Allow npm publish` permission). The publish job requests `id-token: write` and uses pnpm's OIDC authentication, so no npm token secret or interactive login is required in CI.

For a new release, update `package.json` to an unpublished version, commit the change, then create and push the matching tag, for example `git tag v0.1.1` followed by `git push origin v0.1.1` when the package version is `0.1.1`. A mismatched tag fails before packaging.
