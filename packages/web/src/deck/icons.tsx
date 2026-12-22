/** The deck editor's glyphs, drawn at 16 px. */
const PATHS: Record<string, string> = {
  text: 'M3.5 4.5v-1h9v1M8 3.5v9M6 12.5h4',
  shape: 'M2.75 5.75h7.5v7.5h-7.5zM6 5.5a3.75 3.75 0 1 1 4.5 4.5',
  line: 'M3 13 13 3M8.5 3H13v4.5',
  image: 'M2.5 3.5h11v9h-11zM2.5 10.5l3-3 3 3 2-2 3 3M10.25 6.25h.01',
  table: 'M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M6.5 3.5v9',
  chart: 'M3 13.25h10.5M4.5 11V7.5M8 11V3.5M11.5 11V6',
  stat: 'M3 5.5 4.75 4v8M7.5 5.25c0-1.8 4.5-1.8 4.5.75 0 2-4.5 3.5-4.5 6h5',
  code: 'M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3',
  plus: 'M8 3v10M3 8h10',
  undo: 'M5.5 3 2.75 5.75 5.5 8.5M3 5.75h6.25a3.5 3.5 0 0 1 0 7H6',
  redo: 'M10.5 3l2.75 2.75L10.5 8.5M13 5.75H6.75a3.5 3.5 0 0 0 0 7H10',
  bullet: 'M6.5 4h7M6.5 8h7M6.5 12h7M3 4h.01M3 8h.01M3 12h.01',
  number: 'M6.5 4h7M6.5 8h7M6.5 12h7M2.5 3l1-.5v3M2.25 9.25h1.5L2.25 12h1.5',
  link: 'M6.75 9.25a2.5 2.5 0 0 0 3.54 0l2.12-2.12a2.5 2.5 0 0 0-3.54-3.54l-.7.7M9.25 6.75a2.5 2.5 0 0 0-3.54 0L3.59 8.87a2.5 2.5 0 0 0 3.54 3.54l.7-.7',
  comment: 'M2.75 3.25h10.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H6.5l-3 2.5v-2.5h-.75a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1Z',
  play: 'M5 3.25v9.5L12.75 8z',
  left: 'M2.5 4h11M2.5 8h6M2.5 12h9', center: 'M2.5 4h11M5 8h6M3.5 12h9', right: 'M2.5 4h11M7.5 8h6M4.5 12h9',
  top: 'M2.5 3h11M8 6v7M5.5 8.5 8 6l2.5 2.5', middle: 'M2.5 8h11M8 1.5v4M8 10.5v4', bottom: 'M2.5 13h11M8 3v7M5.5 7.5 8 10l2.5-2.5',
  trash: 'M3 4.5h10M6.5 4.5v-1.5h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5',
  copy: 'M5.25 5.25h8.25v8.25H5.25zM10.75 5V2.5H2.5v8.25H5',
  hide: 'M2 8s2.25-4 6-4 6 4 6 4-2.25 4-6 4-6-4-6-4ZM3 13 13 3',
  close: 'M4 4l8 8M12 4l-8 8',
  front: 'M8 2.5 13.5 6 8 9.5 2.5 6zM2.5 9.5 8 13l5.5-3.5',
};
export function Icon({ name, size = 16 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill={name === 'play' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
