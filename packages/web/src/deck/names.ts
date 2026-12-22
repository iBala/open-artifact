/** What an object on a slide is called in a sentence. */

import type { Element, ElementType } from '@open-artifact/deck';

const NAMES: Record<ElementType, string> = { text: 'the text', shape: 'the shape', line: 'the line', image: 'the picture', table: 'the table', chart: 'the chart', stat: 'the big number', code: 'the code' };
export const nameOf = (el: Element): string => (el.role === 'title' ? 'the title' : NAMES[el.type]);
