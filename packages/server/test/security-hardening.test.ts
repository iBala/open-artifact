import { describe, expect, it, afterEach } from 'vitest';
import { addressOf } from '../src/http/rate-limit.js';
import { applyPreview } from '../src/http/link-preview.js';
import { toCsv } from '../src/dashboards/service.js';

describe('Security PR 5: Rate-limit IP spoofing, Link-preview $’ expansion & CSV formula injection', () => {
  const prevTrustProxy = process.env.TRUST_PROXY;

  afterEach(() => {
    if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrustProxy;
  });

  it('ignores X-Forwarded-For by default and picks the rightmost untrusted hop when TRUST_PROXY is set', () => {
    delete process.env.TRUST_PROXY;
    const ctx = {
      req: {
        header: (name: string) =>
          name === 'x-forwarded-for' ? '1.2.3.4, 5.6.7.8' : undefined,
      },
      env: { incoming: { socket: { remoteAddress: '198.51.100.10' } } },
    };
    expect(addressOf(ctx)).toBe('198.51.100.10');

    process.env.TRUST_PROXY = '1';
    expect(addressOf(ctx)).toBe('5.6.7.8');

    process.env.TRUST_PROXY = '2';
    expect(addressOf(ctx)).toBe('1.2.3.4');
  });

  it('does not expand $& / $\' replacement patterns in applyPreview', () => {
    const shell =
      '<html><head><title>App</title><meta name="description" content="old" /><meta property="og:title" content="old" /><meta property="og:description" content="old" /><meta property="og:url" content="old" /><meta name="twitter:title" content="old" /><meta name="twitter:description" content="old" /></head><body>Hello world body</body></html>';
    const out = applyPreview(
      shell,
      { title: "Cost $' $& $`", description: "Desc $' $&" },
      'https://open-artifact.test/a/abc',
    );
    expect(out).toContain("<title>Cost $&#39; $&amp; $`</title>");
    // Ensure body text was not duplicated into <head> via $'
    expect(out.indexOf('Hello world body')).toBe(out.lastIndexOf('Hello world body'));
  });

  it('neutralizes CSV formula payloads starting with negative digits like -1+cmd|...', () => {
    const csv = toCsv(
      [{ key: 'val', label: 'Value' }],
      [
        { val: '-42.5' },
        { val: '-1+cmd|\'/C calc\'!A0' },
        { val: '=HYPERLINK("http://evil")' },
      ],
    );
    const lines = csv.trim().split('\r\n');
    expect(lines[1]).toBe('-42.5');
    expect(lines[2]).toBe("'-1+cmd|'/C calc'!A0");
    expect(lines[3]).toBe('"\'=HYPERLINK(""http://evil"")"');
  });
});
