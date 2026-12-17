import { describe, expect, it } from 'vitest';
import { artifactContentPath, artifactPath, imageSrc, isAssetPath, safeDecode, webUrl } from '../../src/doc/safe-urls';

describe('webUrl', () => {
  it('keeps http and https addresses', () => {
    expect(webUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(webUrl(' http://example.com ')).toBe('http://example.com');
  });

  it('refuses anything that could run or isn’t a web address', () => {
    for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', 'file:///etc/passwd', 'not a url', '', null, 42]) {
      expect(webUrl(bad)).toBeNull();
    }
  });
});

describe('isAssetPath', () => {
  it('matches only this instance’s stored files', () => {
    expect(isAssetPath('/api/assets/ast_abc123')).toBe(true);
    expect(isAssetPath('/api/assets/../users')).toBe(false);
    expect(isAssetPath('/api/assets/ast_abc123/../../x')).toBe(false);
    expect(isAssetPath('https://evil.example/api/assets/ast_abc123')).toBe(false);
  });
});

describe('imageSrc', () => {
  it('shows stored files and web images, nothing else', () => {
    expect(imageSrc('/api/assets/ast_abc123')).toBe('/api/assets/ast_abc123');
    expect(imageSrc('https://img.example/a.png')).toBe('https://img.example/a.png');
    expect(imageSrc('/api/assets/../../logout')).toBeNull();
    expect(imageSrc('javascript:alert(1)')).toBeNull();
  });
});

describe('artifact paths', () => {
  it('builds paths only from real slugs', () => {
    expect(artifactPath('khFimojy5DnJdxgGyhGTmBgn')).toBe('/a/khFimojy5DnJdxgGyhGTmBgn');
    expect(artifactContentPath('khFimojy5DnJdxgGyhGTmBgn')).toBe('/a/khFimojy5DnJdxgGyhGTmBgn/content');
  });

  it('refuses slugs that would walk elsewhere', () => {
    for (const bad of ['../../api/auth/logout', 'abc', 'a/b/c/d/e/f/g/h', 'slug?x=1#frag', null, undefined]) {
      expect(artifactPath(bad)).toBeNull();
      expect(artifactContentPath(bad)).toBeNull();
    }
  });
});

describe('safeDecode', () => {
  it('decodes, and gives back what it can’t decode instead of throwing', () => {
    expect(safeDecode('a%20b')).toBe('a b');
    expect(safeDecode('100%')).toBe('100%');
    expect(safeDecode('%E0%A4%A')).toBe('%E0%A4%A');
  });
});
