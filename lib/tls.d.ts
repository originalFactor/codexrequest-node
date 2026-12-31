import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import type { ConnectionOptions, PeerCertificate, DetailedPeerCertificate, CipherNameAndProtocol } from 'node:tls';
import type { X509Certificate } from 'node:crypto';

export interface SecureContext { readonly native: object; readonly verified: boolean }
export interface CodexConnectionOptions extends ConnectionOptions {
  handshakeTimeout?: number;
  socketPath?: string;
  hostname?: string;
}
/** A rustls-backed Duplex with the socket methods used by Node HTTP clients. */
export class TLSSocket extends Duplex {
  constructor(socket: Socket, options?: CodexConnectionOptions);
  readonly encrypted: true;
  readonly authorized: boolean;
  readonly authorizationError: string | null;
  readonly alpnProtocol: string | false;
  readonly servername: string;
  readonly connecting: boolean;
  readonly pending: boolean;
  readonly remoteAddress: string | undefined;
  readonly remotePort: number | undefined;
  readonly remoteFamily: string | undefined;
  readonly localAddress: string | undefined;
  readonly localPort: number | undefined;
  readonly localFamily: string | undefined;
  readonly bytesRead: number;
  readonly bytesWritten: number;
  address(): ReturnType<Socket['address']>;
  setTimeout(ms: number, callback?: () => void): this;
  setNoDelay(value?: boolean): this;
  setKeepAlive(value?: boolean, delay?: number): this;
  ref(): this;
  unref(): this;
  resetAndDestroy(): this;
  getProtocol(): string | null;
  getCipher(): CipherNameAndProtocol | undefined;
  isSessionReused(): boolean;
  getPeerX509Certificate(): X509Certificate | undefined;
  getPeerCertificate(detailed: true): DetailedPeerCertificate;
  getPeerCertificate(detailed?: false): PeerCertificate;
}
export function connect(options: CodexConnectionOptions, secureConnectListener?: () => void): TLSSocket;
export function connect(port: number, host?: string, options?: CodexConnectionOptions, secureConnectListener?: () => void): TLSSocket;
export function connect(port: number, secureConnectListener?: () => void): TLSSocket;
export { connect as createConnection };
export function createSecureContext(options?: ConnectionOptions): SecureContext;
export function getProfile(): string[];
