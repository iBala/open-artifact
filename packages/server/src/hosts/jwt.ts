/**
 * Compact JWS (JWT) signing and verification with node:crypto, for the three
 * algorithms hosts may use: ES256 and EdDSA (Ed25519), and HS256 only behind
 * a dev flag. No library: the surface is small and every check is explicit.
 *
 * Verification here covers the signature only. The claim rules (issuer,
 * audience, lifetime, single use) live with the caller, which knows what the
 * token is for.
 */

import {
  createHmac,
  createPrivateKey,
  createPublicKey,
  sign as signBytes,
  timingSafeEqual,
  verify as verifyBytes,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto';

export type JwtAlg = 'ES256' | 'EdDSA' | 'HS256';
export const ASYMMETRIC_ALGS: readonly JwtAlg[] = ['ES256', 'EdDSA'];

export interface JwtHeader {
  alg: string;
  kid?: string;
  typ?: string;
}

export type JwtClaims = Record<string, unknown>;

export interface DecodedJwt {
  header: JwtHeader;
  claims: JwtClaims;
  signingInput: string;
  signature: Buffer;
}

export class JwtError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'JwtError';
  }
}

export function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** Splits and parses a compact JWS without checking anything but its shape. */
export function decodeJwt(token: string): DecodedJwt {
  if (typeof token !== 'string' || token.length > 16 * 1024) throw new JwtError('malformed', 'The token is not a JWT.');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]*$/.test(part))) {
    throw new JwtError('malformed', 'The token is not a compact JWT.');
  }
  const [h, c, s] = parts as [string, string, string];
  let header: unknown;
  let claims: unknown;
  try {
    header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
  } catch {
    throw new JwtError('malformed', 'The token header or claims are not JSON.');
  }
  if (!isObject(header) || typeof header.alg !== 'string') throw new JwtError('malformed', 'The token header has no alg.');
  if (!isObject(claims)) throw new JwtError('malformed', 'The token claims are not an object.');
  return {
    header: header as unknown as JwtHeader,
    claims,
    signingInput: `${h}.${c}`,
    signature: Buffer.from(s, 'base64url'),
  };
}

/** Verifies the signature with one key. False on any mismatch, never throws for a bad signature. */
export function verifySignature(decoded: DecodedJwt, alg: JwtAlg, key: KeyObject | Buffer): boolean {
  const data = Buffer.from(decoded.signingInput, 'utf8');
  try {
    switch (alg) {
      case 'ES256':
        return verifyBytes('sha256', data, { key: key as KeyObject, dsaEncoding: 'ieee-p1363' }, decoded.signature);
      case 'EdDSA':
        return verifyBytes(null, data, key as KeyObject, decoded.signature);
      case 'HS256': {
        const expected = createHmac('sha256', key as Buffer).update(data).digest();
        return expected.length === decoded.signature.length && timingSafeEqual(expected, decoded.signature);
      }
    }
  } catch {
    return false;
  }
}

/** Signs claims. For OA's own key and for tests that play a host. */
export function signJwt(claims: JwtClaims, alg: JwtAlg, key: KeyObject | Buffer, header: Partial<JwtHeader> = {}): string {
  const head = base64url(JSON.stringify({ typ: 'JWT', ...header, alg }));
  const body = base64url(JSON.stringify(claims));
  const input = Buffer.from(`${head}.${body}`, 'utf8');
  let signature: Buffer;
  switch (alg) {
    case 'ES256':
      signature = signBytes('sha256', input, { key: key as KeyObject, dsaEncoding: 'ieee-p1363' });
      break;
    case 'EdDSA':
      signature = signBytes(null, input, key as KeyObject);
      break;
    case 'HS256':
      signature = createHmac('sha256', key as Buffer).update(input).digest();
      break;
  }
  return `${head}.${body}.${base64url(signature)}`;
}

/** The algorithm a public key is for, or null when it is neither ES256 nor EdDSA. */
export function algOfKey(key: KeyObject): JwtAlg | null {
  if (key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1') return 'ES256';
  if (key.asymmetricKeyType === 'ed25519') return 'EdDSA';
  return null;
}

/** Imports a public key from a JWK object. Null when it is not a usable ES256/EdDSA public key. */
export function publicKeyFromJwk(jwk: unknown): KeyObject | null {
  if (!isObject(jwk)) return null;
  if (jwk.d !== undefined) return null; // A private key was published by mistake; refuse it.
  try {
    const key = createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' });
    return algOfKey(key) ? key : null;
  } catch {
    return null;
  }
}

/**
 * Imports an uploaded public key: a JWK (JSON text) or a PEM. Null when it is
 * not an ES256 or EdDSA public key.
 */
export function parsePublicKey(text: string): { key: KeyObject; kid: string | null } | null {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const jwk = JSON.parse(trimmed) as Record<string, unknown>;
      const key = publicKeyFromJwk(jwk);
      return key ? { key, kid: typeof jwk.kid === 'string' ? jwk.kid : null } : null;
    } catch {
      return null;
    }
  }
  try {
    const key = createPublicKey(trimmed);
    return algOfKey(key) ? { key, kid: null } : null;
  } catch {
    return null;
  }
}

export function privateKeyFromJwk(jwk: JsonWebKey): KeyObject {
  return createPrivateKey({ key: jwk, format: 'jwk' });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
