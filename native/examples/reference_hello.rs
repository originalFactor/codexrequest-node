//! Independent reconstruction of the reference's default-provider TLS config.
//! This deliberately does not call the addon implementation. It captures only a
//! fresh ClientHello; the Node test compares its public wire structure.
use std::net::TcpStream;
use std::sync::Arc;
use rustls::{ClientConfig, ClientConnection, RootCertStore};

fn main() {
    let mut args = std::env::args().skip(1);
    let address = args.next().expect("address");
    let profile = args.next().expect("profile");
    rustls::crypto::aws_lc_rs::default_provider().install_default().unwrap();
    let mut config = ClientConfig::builder()
        .with_root_certificates(RootCertStore::empty())
        .with_no_client_auth();
    config.alpn_protocols = match profile.as_str() {
        "https" => vec![b"h2".to_vec(), b"http/1.1".to_vec()],
        "http1" => vec![b"http/1.1".to_vec()],
        "websocket" => vec![],
        _ => panic!("unknown profile"),
    };
    let name = "localhost".try_into().unwrap();
    let mut connection = ClientConnection::new(Arc::new(config), name).unwrap();
    let mut socket = TcpStream::connect(address).unwrap();
    while connection.wants_write() { connection.write_tls(&mut socket).unwrap(); }
}
