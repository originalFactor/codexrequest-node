# TLS investigation

Inspected source: `.reference/codex`, supplied with this workspace on December 31, 2026. This is a source inspection and local wire comparison, not a capture of an installed Codex executable. The checkout has no Git metadata from which to identify a commit.

The decisive source locations are:

| Source file under `.reference/codex/codex-rs` | Finding |
| --- | --- |
| `utils/rustls-provider/src/lib.rs` | `ensure_rustls_crypto_provider()` installs AWS-LC's default provider and checks ECDSA P-521/SHA-512 support. An already installed provider is preserved by the original code. |
| `Cargo.toml` | rustls uses `aws_lc_rs` and `std`; default features are disabled on this workspace entry. `tokio-rustls = 0.26.4` uses its defaults, enabling TLS 1.2. |
| `ollama/Cargo.toml`, `lmstudio/Cargo.toml`, `utils/oss/Cargo.toml` | The local-model clients explicitly enable `prefer-post-quantum`. They are included through `codex-utils-oss` in the TUI and exec dependency graphs, unifying that preference in those builds. A standalone build of the shared HTTP crate can have a different group order. |
| `Cargo.lock` | Locks the exact TLS versions listed below. |
| `http-client/src/custom_ca.rs` | Builds a default rustls client with native roots and no client authentication. Adds the first non-empty CA override from `CODEX_CA_CERTIFICATE`, then `SSL_CERT_FILE`. |
| `http-client/src/client_builder.rs` | The default backend is `TransportDefault`. Selected routes explicitly choose rustls; macOS rustls configuration offers `h2`, `http/1.1`. Forced HTTP/2 also chooses rustls. |
| `http-client/src/route_aware_client_pool/execution.rs` | May fall back from native TLS to rustls after eligible protocol failures. |
| `websocket-client/src/lib.rs` | The shared WebSocket connector can build explicit Codex rustls configuration, accept another rustls config or delegate to Tungstenite defaults. |
| `websocket-client/src/dialer.rs` | Passes that configuration to `Connector::Rustls`, with direct/proxy branches and optional TCP_NODELAY. |

The native addon pins the TLS dependency versions from the reference:

| Component | Version |
| --- | --- |
| rustls | 0.23.46 |
| aws-lc-rs | 1.18.1 |
| aws-lc-sys | 0.45.0 |
| rustls-native-certs | 0.8.3 |
| rustls-pki-types | 1.14.0 |
| rustls-webpki | 0.103.16 |

The package lockfile fixes transitive versions. Features `aws_lc_rs`, `std`, `tls12` and `prefer-post-quantum` are explicit so the library does not depend on unrelated Cargo feature unification. It chooses its own AWS-LC provider explicitly, avoiding accidental influence from another addon's provider.

The fresh, non-FIPS default provider offers these cipher suites in order:

1. `TLS_AES_256_GCM_SHA384` (4866)
2. `TLS_AES_128_GCM_SHA256` (4865)
3. `TLS_CHACHA20_POLY1305_SHA256` (4867)
4. `TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384` (49196)
5. `TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256` (49195)
6. `TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256` (52393)
7. `TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384` (49200)
8. `TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256` (49199)
9. `TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256` (52392)

The ClientHello also includes `TLS_EMPTY_RENEGOTIATION_INFO_SCSV` (255).

Supported groups, in order: `X25519MLKEM768` (4588), `X25519` (29), `secp256r1` (23), `secp384r1` (24). The default supported versions extension lists TLS 1.3 (772), then TLS 1.2 (771). Signature schemes are left at AWS-LC defaults, including ECDSA P-521/SHA-512 (1539). No cryptographic algorithms are reimplemented.

For HTTPS with HTTP/2 negotiation, the library offers `h2`, then `http/1.1`, following the inspected rustls HTTPS configuration. For WSS it leaves ALPN empty, following the raw rustls config constructed for the WebSocket connector. Node's native HTTP/1.1 request interface instead offers only `http/1.1`; accepting `h2` on that stream would give an HTTP/2 peer HTTP/1.1 bytes. Use `fetch` for automatic negotiation, or `http2.connect` for explicit HTTP/2.

The original Codex HTTP path is not universally rustls. Its transport-default branches, OS trust behavior, client certificates and retry/fallback logic can select another backend. A library that only changes Node/OpenSSL cipher strings cannot reproduce rustls's full handshake. This implementation sends actual rustls records through an asynchronous Node TCP stream.

`test/fingerprint.cjs` compares fresh ClientHellos from the HTTPS, fetch and WebSocket adapters against `native/examples/reference_hello.rs`. The latter independently builds the default-provider configuration used by the source. Captures compare cipher order, extension membership and stable payloads, supported groups, signature schemes, supported versions, key-share groups and lengths, ALPN and legacy fields. It excludes randomized extension order, random/session/key bytes and ticket contents. This verifies the reconstructed configuration and the adapters; it is not proof of byte-for-byte identity with every Codex build or route.

A fixed JA3 hash would be misleading because rustls randomizes extension order. JA4 and other classifiers also depend on host type, protocol details and their own normalization. Resumed connections, client identities, platform TLS, application headers, HTTP/2 SETTINGS, flow control and WebSocket extension negotiation can all differ. This package makes the TLS implementation and supported profiles reproducible without claiming those other layers are identical.

Trust behavior is intentionally explicit: native trust anchors are loaded for each new context; a selected environment CA bundle is added; explicit `ca` replaces default roots. rustls WebPKI performs certificate and hostname validation. This does not reproduce OS revocation or enterprise policy checks performed by a platform verifier. The original source also normalizes OpenSSL trusted-certificate bundles with auxiliary metadata; this initial library supports ordinary PEM CERTIFICATE bundles and DER certificates.
