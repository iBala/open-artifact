import { describe, expect, it } from 'vitest';
import { formatRoleMap, parseLines, parseRoleMap } from '../src/components/host-form.js';

describe('host form parsing', () => {
  it('splits lines and drops blanks', () => {
    expect(parseLines(' https://a.example \n\n https://b.example\r\n')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  it('reads role map lines and reports bad ones', () => {
    const { roleMap, invalid } = parseRoleMap('*=member\nowner = Admin\nbroken\nx=superuser\n=admin');
    expect(roleMap).toEqual({ '*': 'member', owner: 'admin' });
    expect(invalid).toEqual(['broken', 'x=superuser', '=admin']);
  });

  it('round-trips through format', () => {
    const map = { '*': 'member', admin: 'admin' } as const;
    expect(parseRoleMap(formatRoleMap(map)).roleMap).toEqual(map);
  });
});
