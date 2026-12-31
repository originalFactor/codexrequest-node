use std::io::{Cursor, Read, Write};
use std::sync::Arc;

use napi::bindgen_prelude::*;
use napi_derive::napi;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{CryptoProvider, verify_tls12_signature, verify_tls13_signature};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime, pem::PemObject};
use rustls::{ClientConfig, ClientConnection, DigitallySignedStruct, RootCertStore, SignatureScheme};

fn failure(error: impl std::fmt::Display) -> napi::Error {
    napi::Error::from_reason(error.to_string())
}

#[napi(object)]
pub struct TlsOptions {
    pub ca: Option<Vec<Buffer>>,
    pub extra_ca: Option<Vec<Buffer>>,
    pub cert: Option<Vec<Buffer>>,
    pub key: Option<Buffer>,
    pub reject_unauthorized: Option<bool>,
    pub alpn_protocols: Option<Vec<String>>,
    pub min_version: Option<String>,
    pub max_version: Option<String>,
    pub enable_sni: Option<bool>,
}

fn certificates(bytes: &[u8]) -> Result<Vec<CertificateDer<'static>>> {
    if bytes.windows(11).any(|window| window == b"-----BEGIN ") {
        let certs = CertificateDer::pem_slice_iter(bytes)
            .map(|c| c.map_err(failure)).collect::<Result<Vec<_>>>()?;
        if certs.is_empty() { return Err(failure("CA/cert PEM contains no CERTIFICATE blocks")); }
        Ok(certs)
    } else {
        Ok(vec![CertificateDer::from(bytes.to_vec())])
    }
}

#[derive(Debug)]
struct Unverified(Arc<CryptoProvider>);

// Only chain/name checks are disabled, as requested by rejectUnauthorized: false.
// Handshake signatures still use rustls's established verification implementation.
impl ServerCertVerifier for Unverified {
    fn verify_server_cert(&self, _: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> std::result::Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, msg: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(msg, cert, dss, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, msg: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(msg, cert, dss, &self.0.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

#[napi]
pub struct NativeTlsContext {
    config: Arc<ClientConfig>,
}

#[napi]
impl NativeTlsContext {
    #[napi(constructor)]
    pub fn new(options: TlsOptions) -> Result<Self> {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let versions = [&rustls::version::TLS13, &rustls::version::TLS12]
            .into_iter().filter(|v| {
                !(options.min_version.as_deref() == Some("TLSv1.3") && v.version == rustls::ProtocolVersion::TLSv1_2
                    || options.max_version.as_deref() == Some("TLSv1.2") && v.version == rustls::ProtocolVersion::TLSv1_3)
            }).collect::<Vec<_>>();
        let mut roots = RootCertStore::empty();
        if options.ca.is_none() {
            let native = rustls_native_certs::load_native_certs();
            roots.add_parsable_certificates(native.certs);
        }
        for bundle in options.ca.iter().flatten().chain(options.extra_ca.iter().flatten()) {
            for certificate in certificates(bundle)? { roots.add(certificate).map_err(failure)?; }
        }
        let builder = ClientConfig::builder_with_provider(provider.clone())
            .with_protocol_versions(&versions).map_err(failure)?;
        let builder = if options.reject_unauthorized == Some(false) {
            builder.dangerous().with_custom_certificate_verifier(Arc::new(Unverified(provider)))
        } else {
            builder.with_root_certificates(roots)
        };
        let mut config = match (options.cert, options.key) {
            (Some(chain), Some(key)) => {
                let chain = chain.iter().map(|b| certificates(b)).collect::<Result<Vec<_>>>()?
                    .into_iter().flatten().collect();
                let key = if key.starts_with(b"-----") {
                    PrivateKeyDer::from_pem_slice(&key).map_err(failure)?
                } else { PrivateKeyDer::try_from(key.to_vec()).map_err(failure)? };
                builder.with_client_auth_cert(chain, key).map_err(failure)?
            }
            (None, None) => builder.with_no_client_auth(),
            _ => return Err(failure("Both cert and key are required for client authentication")),
        };
        config.alpn_protocols = options.alpn_protocols.unwrap_or_default().into_iter().map(String::into_bytes).collect();
        config.enable_sni = options.enable_sni.unwrap_or(true);
        Ok(Self { config: Arc::new(config) })
    }

    #[napi]
    pub fn create_session(&self, hostname: String) -> Result<NativeTlsSession> {
        let name = ServerName::try_from(hostname).map_err(failure)?;
        let mut connection = ClientConnection::new(self.config.clone(), name).map_err(failure)?;
        connection.set_buffer_limit(Some(256 * 1024));
        Ok(NativeTlsSession { connection })
    }
}

#[napi(object)]
pub struct Packet {
    pub encrypted: Buffer,
    pub plaintext: Buffer,
    pub handshaking: bool,
    pub peer_closed: bool,
}

#[napi(object)]
pub struct ConnectionInfo {
    pub alpn_protocol: Option<String>,
    pub protocol: Option<String>,
    pub cipher: Option<String>,
    pub peer_certificates: Vec<Buffer>,
    pub resumed: bool,
}

#[napi]
pub struct NativeTlsSession { connection: ClientConnection }

fn drain_tls(connection: &mut ClientConnection) -> Result<Buffer> {
    let mut out = Vec::new();
    while connection.wants_write() { connection.write_tls(&mut out).map_err(failure)?; }
    Ok(out.into())
}

#[napi]
impl NativeTlsSession {
    #[napi]
    pub fn start(&mut self) -> Result<Buffer> { drain_tls(&mut self.connection) }

    #[napi]
    pub fn receive(&mut self, bytes: Buffer) -> Result<Packet> {
        let mut input = Cursor::new(bytes.as_ref());
        let mut plaintext = Vec::new();
        let mut peer_closed = false;
        while (input.position() as usize) < bytes.len() {
            let n = self.connection.read_tls(&mut input).map_err(failure)?;
            if n == 0 { break; }
            let state = self.connection.process_new_packets().map_err(failure)?;
            peer_closed |= state.peer_has_closed();
            match self.connection.reader().read_to_end(&mut plaintext) {
                Ok(_) => (),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => (),
                Err(e) => return Err(failure(e)),
            }
        }
        Ok(Packet { encrypted: drain_tls(&mut self.connection)?, plaintext: plaintext.into(), handshaking: self.connection.is_handshaking(), peer_closed })
    }

    #[napi]
    pub fn write(&mut self, bytes: Buffer) -> Result<Buffer> {
        // JS splits writes into bounded chunks, and flushes every chunk.
        self.connection.writer().write_all(&bytes).map_err(failure)?;
        drain_tls(&mut self.connection)
    }

    #[napi]
    pub fn close(&mut self) -> Result<Buffer> {
        self.connection.send_close_notify();
        drain_tls(&mut self.connection)
    }

    #[napi]
    pub fn info(&self) -> ConnectionInfo {
        ConnectionInfo {
            alpn_protocol: self.connection.alpn_protocol().map(|v| String::from_utf8_lossy(v).into_owned()),
            protocol: self.connection.protocol_version().map(|v| match v { rustls::ProtocolVersion::TLSv1_3 => "TLSv1.3".to_owned(), rustls::ProtocolVersion::TLSv1_2 => "TLSv1.2".to_owned(), other => format!("{other:?}") }),
            cipher: self.connection.negotiated_cipher_suite().map(|v| format!("{:?}", v.suite())),
            peer_certificates: self.connection.peer_certificates().unwrap_or_default().iter().map(|c| c.as_ref().to_vec().into()).collect(),
            resumed: self.connection.handshake_kind() == Some(rustls::HandshakeKind::Resumed),
        }
    }
}

#[napi]
pub fn tls_profile() -> Vec<String> {
    let p = rustls::crypto::aws_lc_rs::default_provider();
    std::iter::once("rustls/0.23.46 aws-lc-rs/1.18.1 aws-lc-sys/0.45.0".to_string())
        .chain(p.cipher_suites.iter().map(|s| format!("{:?}", s.suite())))
        .chain(p.kx_groups.iter().map(|g| format!("{:?}", g.name())))
        .collect()
}
