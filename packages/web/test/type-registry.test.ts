import { describe, it, expect } from 'vitest';
import { ARTIFACT_TYPES } from '@open-artifact/shared';
import { registerView, viewOf } from '../src/types/registry';
import { TYPE_LETTER } from '../src/type-letter';

/** The app's registry of types: one answer per type to "how is it drawn, and what applies". */

describe('the type registry', () => {
  it('knows every type the server publishes', () => {
    for (const type of ARTIFACT_TYPES) expect(viewOf(type).letter, type).not.toBe('?');
    expect(TYPE_LETTER).toEqual({ markdown: 'M', html: 'H', doc: 'D', dashboard: 'B', deck: 'S' });
  });

  it('keeps the icons and labels the app always showed', () => {
    expect([viewOf('doc').icon, viewOf('html').icon, viewOf('markdown').icon]).toEqual(['▤', '⧉', '¶']);
    expect([viewOf('doc').label, viewOf('html').label, viewOf('markdown').label]).toEqual(['Doc', 'HTML', 'MARKDOWN']);
  });

  it('gives a dashboard its own lazy page and reader, embeddable in a doc, with its own exports menu', () => {
    const dashboard = viewOf('dashboard');
    expect(dashboard).toMatchObject({ letter: 'B', icon: '▦', label: 'Dashboard', live: true, exports: false, ai: true, embeddable: true, publicDiscussion: false });
    expect(dashboard.Editor).toBeDefined();
    expect(dashboard.Reader).toBeDefined();
    expect(viewOf('doc').embeddable).toBeUndefined();
  });

  it('gives only the live types their own editor and reader, and keeps a doc discussion off the public page', () => {
    expect(viewOf('doc').Editor).toBeDefined();
    expect(viewOf('doc').Reader).toBeDefined();
    expect(viewOf('doc').publicDiscussion).toBe(false);
    expect(viewOf('markdown').Editor).toBeUndefined();
    expect(viewOf('markdown').sourceEditing).toBe(true);
    expect(viewOf('html').exports).toBe(false);
  });

  it('draws a type it does not know like a page rather than failing', () => {
    expect(viewOf('spreadsheet')).toMatchObject({ type: 'spreadsheet', icon: '⧉', label: 'SPREADSHEET', live: false });
  });

  it('lets a later type register its own view', () => {
    registerView({ ...viewOf('html'), type: 'test-type', letter: 'T' });
    expect(viewOf('test-type').letter).toBe('T');
  });
});
