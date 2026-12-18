/**
 * Secrets at rest: an HS256 host secret, OA's own private signing key, a
 * webhook secret. AES-256-GCM with a key derived from the session secret, so
 * a copy of the database alone hands none of them over. Same format as the
 * AI key (ai/settings.ts).
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export class SecretBox {
  private readonly key: Buffer;

  constructor(sessionSecret: string, purpose: string) {
    this.key = createHash('sha256').update(`open-artifact:${purpose}:${sessionSecret}`).digest();
  }

  seal(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(':');
  }

  /** Null when it cannot be opened: the session secret changed since it was sealed. */
  open(sealed: string): string | null {
    try {
      const [version, iv, tag, body] = sealed.split(':');
      if (version !== 'v1' || !iv || !tag || !body) return null;
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
}
