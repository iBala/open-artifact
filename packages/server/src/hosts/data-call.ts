/**
 * One POST to a host's data endpoint (DASHBOARDS_PRD.md §5), with the guards
 * a server-side request to a configured URL needs:
 *
 * - https only, unless the instance allows plain http (outside production);
 * - no redirects: a 3xx is a failure, never followed;
 * - the address the name resolves to is checked at connect time (in the
 *   socket's own lookup, so a DNS answer cannot change between the check and
 *   the connection), and private, loopback, link-local, multicast and
 *   reserved addresses are refused unless the instance allows them;
 * - a time limit on the whole exchange, and a cap on the response size,
 *   checked as it streams in.
 */

import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export type DataCallFailure = 'insecure_url' | 'blocked_address' | 'timeout' | 'too_large' | 'redirect' | 'network';

export class DataCallError extends Error {
  constructor(
    readonly reason: DataCallFailure,
    message: string,
  ) {
    super(message);
    this.name = 'DataCallError';
  }
}

export interface DataCallOptions {
  url: string;
  method?: 'GET' | 'POST';
  body?: string;
  headers: Record<string, string>;
  timeoutMs: number;
  maxBytes: number;
  /** Plain http:// is allowed (development and tests). */
  allowInsecure: boolean;
  /** Private, loopback and link-local addresses are allowed (development, tests, or a host on the same network). */
  allowPrivate: boolean;
}

export interface DataCallResponse {
  status: number;
  contentType: string;
  body: Buffer;
}

/** Addresses a pull must never reach unless the instance allows it. */
const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED.addSubnet(network, prefix, 'ipv6');
}

/** Whether an address is private, loopback, link-local, multicast or reserved. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return BLOCKED.check(address, 'ipv4');
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return BLOCKED.check(mapped[1]!, 'ipv4');
    return BLOCKED.check(address, 'ipv6');
  }
  return true;
}

/** A lookup that refuses blocked addresses, used by the socket itself. */
function guardedLookup(allowPrivate: boolean): LookupFunction {
  return ((hostname: string, options: object, callback: (error: Error | null, address: string | LookupAddress[], family?: number) => void) => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, '');
      const list = addresses as LookupAddress[];
      const bad = list.find((entry) => !allowPrivate && isBlockedAddress(entry.address));
      if (bad) return callback(new DataCallError('blocked_address', `${hostname} resolves to ${bad.address}, a private or reserved address.`), '');
      if ((options as { all?: boolean }).all) return callback(null, list);
      const first = list[0];
      if (!first) return callback(new DataCallError('network', `${hostname} did not resolve.`), '');
      return callback(null, first.address, first.family);
    });
  }) as LookupFunction;
}

export function postToHost(options: DataCallOptions): Promise<DataCallResponse> {
  return callEndpoint({ ...options, method: options.method ?? 'POST' });
}

export function getFromEndpoint(options: Omit<DataCallOptions, 'method' | 'body'>): Promise<DataCallResponse> {
  return callEndpoint({ ...options, method: 'GET' });
}

export function callEndpoint(options: DataCallOptions): Promise<DataCallResponse> {
  let url: URL;
  try {
    url = new URL(options.url);
  } catch {
    return Promise.reject(new DataCallError('network', 'The data endpoint is not a URL.'));
  }
  const secure = url.protocol === 'https:';
  if (!secure && !(options.allowInsecure && url.protocol === 'http:')) {
    return Promise.reject(new DataCallError('insecure_url', 'The data endpoint must be an https URL.'));
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  // A literal address skips the lookup, so it is checked here.
  if (isIP(hostname) && !options.allowPrivate && isBlockedAddress(hostname)) {
    return Promise.reject(new DataCallError('blocked_address', `${hostname} is a private or reserved address.`));
  }

  const method = options.method ?? 'POST';
  const body = options.body;

  return new Promise<DataCallResponse>((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, value?: DataCallResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value!);
    };
    const send = secure ? httpsRequest : httpRequest;
    const request = send(
      url,
      {
        method,
        headers: {
          ...options.headers,
          ...(body !== undefined
            ? {
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(body)),
              }
            : {}),
          Accept: 'application/json',
        },
        lookup: guardedLookup(options.allowPrivate),
        // Each pull is its own connection: nothing pooled outlives the guard.
        agent: false,
      },
      (response: IncomingMessage) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.resume();
          request.destroy();
          return finish(new DataCallError('redirect', `The data endpoint answered ${status} (a redirect). Redirects are not followed.`));
        }
        const declared = Number(response.headers['content-length']);
        if (Number.isFinite(declared) && declared > options.maxBytes) {
          request.destroy();
          return finish(new DataCallError('too_large', `The answer is ${declared} bytes, over the limit of ${options.maxBytes}.`));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > options.maxBytes) {
            request.destroy();
            finish(new DataCallError('too_large', `The answer is over the limit of ${options.maxBytes} bytes.`));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          finish(null, { status, contentType: String(response.headers['content-type'] ?? ''), body: Buffer.concat(chunks) });
        });
        response.on('error', (error) => finish(new DataCallError('network', error.message)));
      },
    );
    const timer = setTimeout(() => {
      request.destroy();
      finish(new DataCallError('timeout', `The data endpoint did not answer within ${Math.round(options.timeoutMs / 1000)} seconds.`));
    }, options.timeoutMs);
    request.on('error', (error) => {
      finish(error instanceof DataCallError ? error : new DataCallError('network', `Could not reach the data endpoint (${(error as NodeJS.ErrnoException).code ?? error.message}).`));
    });
    if (body !== undefined) request.end(body);
    else request.end();
  });
}
