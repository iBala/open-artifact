/** A deck as one HTML page: read it by scrolling, step through it with the arrow keys, print it one slide to a page. */

import { esc, renderSlide, slideTitle, type Deck } from '@open-artifact/deck';

/** Asks for a picture as something the page can carry (a data: URI), or null when it is not there. */
export type InlineImage = (src: string) => Promise<string | null>;

export async function deckToHtml(deck: Deck, options: { inlineImage: InlineImage; forPrint: boolean }): Promise<string> {
  const shown = deck.slides.map((slide, i) => ({ slide, number: i + 1 })).filter(({ slide }) => !slide.hidden);
  const pictures = new Map<string, string | null>();
  for (const src of new Set(JSON.stringify({ theme: deck.theme, shown }).match(/\/api\/assets\/[\w-]{4,64}/g) ?? [])) pictures.set(src, await options.inlineImage(src));
  const slides = shown
    .map(({ slide, number }) => `<section aria-label="${esc(slideTitle(slide) || `Slide ${number}`)}"><div class="fit">${renderSlide(deck, slide, { number, image: (src) => pictures.get(src) ?? null })}</div></section>`)
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(deck.title)}</title>
<style>
@page { size: 1920px 1080px; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; background: #e9ebef; }
p, ul, ol, pre, table { margin: 0; }
section { position: relative; width: min(100vw - 32px, (100vh - 32px) * 16 / 9); aspect-ratio: 16 / 9; margin: 16px auto; overflow: hidden; background: #fff; }
.fit { width: 1920px; height: 1080px; transform-origin: 0 0; }
@media print {
  body { background: none; }
  section { width: 1920px; height: 1080px; margin: 0; break-after: page; break-inside: avoid; }
  section:last-of-type { break-after: auto; }
  .fit { transform: none !important; }
}
</style>
</head>
<body>
${slides || '<p style="font:16px sans-serif;padding:40px">This deck has no slides yet.</p>'}
${
  options.forPrint
    ? ''
    : `<script>
(function () {
  var all = [].slice.call(document.querySelectorAll('section'));
  function fit() { all.forEach(function (s) { s.firstChild.style.transform = 'scale(' + s.clientWidth / 1920 + ')'; }); }
  function at() { var best = 0; all.forEach(function (s, i) { if (Math.abs(s.getBoundingClientRect().top) < Math.abs(all[best].getBoundingClientRect().top)) best = i; }); return best; }
  addEventListener('resize', fit); fit();
  addEventListener('keydown', function (e) {
    var step = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ' ': 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[e.key];
    if (!step || !all.length) return;
    e.preventDefault();
    (all[at() + step] || all[at()]).scrollIntoView({ block: 'center' });
  });
})();
</script>`
}
</body>
</html>
`;
}
