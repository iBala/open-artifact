/**
 * Line icons for the block menu, drawn at 16px on a 24px grid so they sit
 * evenly whatever the platform's emoji font looks like.
 */

const PATHS: Record<string, string> = {
  toggle: 'M9 6l6 6-6 6',
  toggleHeading: 'M5 7l4 5-4 5M13 6v12M19 6v12M13 12h6',
  quote: 'M5 6v12M10 8h9M10 12h9M10 16h6',
  divider: 'M4 12h16',
  callout: 'M4 5h16v11H9l-5 4z',
  bullets: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  numbers: 'M10 6h10M10 12h10M10 18h10M4 5l1-1v4M4 14h2l-2 3h2',
  tasks: 'M4 4h16v16H4zM8 12l3 3 5-6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9h.01',
  video: 'M4 6h11v12H4zM15 10l5-3v10l-5-3',
  audio: 'M9 18V6l10-2v12M9 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM19 16a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  pdf: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h4',
  bookmark: 'M7 4h10v16l-5-4-5 4z',
  play: 'M4 5h16v14H4zM10 9l5 3-5 3z',
  design: 'M12 3l9 9-9 9-9-9z',
  sheet: 'M4 4h16v16H4zM4 10h16M4 15h16M10 4v16',
  table: 'M4 5h16v14H4zM4 10h16M10 10v9',
  code: 'M8 8l-4 4 4 4M16 8l4 4-4 4M13 6l-2 12',
  math: 'M18 5H6l6 7-6 7h12',
  diagram: 'M4 4h6v5H4zM14 15h6v5h-6zM7 9v3h10v3',
  toc: 'M4 6h16M8 12h12M8 18h12M4 12h.01M4 18h.01',
  columns: 'M4 5h16v14H4zM12 5v14',
  columns3: 'M4 5h16v14H4zM9.5 5v14M14.5 5v14',
  docLink: 'M6 3h8l4 4v14H6zM9 15l6-6M11 9h4v4',
  subPage: 'M6 3h8l4 4v14H6zM9 12h6M9 16h6',
  artifact: 'M4 5h16v14H4zM4 9h16M10 13l-2 2 2 2M14 13l2 2-2 2',
  mention: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-4 7.5',
  date: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5',
  emoji: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 14.5a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01',
  inlineMath: 'M4 13h3l3 6 4-14h6',
  turn: 'M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4',
  colour: 'M6 20L12 4l6 16M8.5 14h7',
  duplicate: 'M8 8h12v12H8zM4 16V4h12',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  comment: 'M4 5h16v11H9l-5 4z',
  ai: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',
};

const LETTERS: Record<string, string> = { text: 'Aa', h1: 'H1', h2: 'H2', h3: 'H3' };

const BY_COMMAND: Record<string, string> = {
  embedVideo: 'play',
  embedDesign: 'design',
  embedGoogle: 'sheet',
  mermaid: 'diagram',
};

export function BlockIcon({ id }: { id: string }) {
  const letters = LETTERS[id];
  if (letters) return <span className="oa-icon-letters">{letters}</span>;
  const path = PATHS[BY_COMMAND[id] ?? id] ?? PATHS.subPage!;
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}
