import type { Agent as UndiciAgent, Dispatcher } from 'undici';
import * as http from './http.js';
import * as https from './https.js';
import * as http2 from './http2.js';
import * as tls from './tls.js';
export { http, https, http2, tls };

export interface DispatcherOptions extends Omit<UndiciAgent.Options, 'connect' | 'allowH2' | 'tls'> {
  tls?: tls.CodexConnectionOptions;
  profile?: 'https' | 'websocket' | 'http1';
}
export function createDispatcher(options?: DispatcherOptions): UndiciAgent;
export type FetchOptions = NonNullable<Parameters<typeof globalThis.fetch>[1]> & { dispatcher?: Dispatcher };
export function fetch(input: Parameters<typeof globalThis.fetch>[0], init?: FetchOptions): ReturnType<typeof globalThis.fetch>;
export interface WebSocketOptions {
  protocols?: string | string[];
  dispatcher?: Dispatcher;
  headers?: HeadersInit;
}
export const WebSocket: Omit<typeof globalThis.WebSocket, 'prototype'> & {
  new(url: string | URL, protocols?: string | string[] | WebSocketOptions): globalThis.WebSocket;
  readonly prototype: globalThis.WebSocket;
};
/** Closes the shared HTTP(S)/fetch/WebSocket pools. Close active WebSockets first. */
export function close(): Promise<void>;
declare const api: { http: typeof http; https: typeof https; http2: typeof http2; tls: typeof tls; fetch: typeof fetch; WebSocket: typeof WebSocket; createDispatcher: typeof createDispatcher; close: typeof close };
export default api;
