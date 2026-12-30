/**
 * Distinct, color-coded icon badges for each artifact type so docs,
 * spreadsheets, dashboards, decks, PDFs, HTML, and Markdown artifacts are
 * recognizable at a glance in the sidebar, folder views, Home, and search.
 */

import type { ArtifactType } from '@open-artifact/shared';

interface TypeStyle {
  label: string;
  classes: string;
}

const TYPE_STYLE: Record<string, TypeStyle> = {
  doc: {
    label: 'Doc',
    classes: 'bg-blue-500/12 text-blue-600 [[data-theme="dark"]_&]:bg-blue-400/15 [[data-theme="dark"]_&]:text-blue-400',
  },
  sheet: {
    label: 'Spreadsheet',
    classes: 'bg-emerald-500/12 text-emerald-600 [[data-theme="dark"]_&]:bg-emerald-400/15 [[data-theme="dark"]_&]:text-emerald-400',
  },
  dashboard: {
    label: 'Dashboard',
    classes: 'bg-violet-500/12 text-violet-600 [[data-theme="dark"]_&]:bg-violet-400/15 [[data-theme="dark"]_&]:text-violet-400',
  },
  deck: {
    label: 'Deck',
    classes: 'bg-amber-500/14 text-amber-600 [[data-theme="dark"]_&]:bg-amber-400/15 [[data-theme="dark"]_&]:text-amber-400',
  },
  pdf: {
    label: 'PDF',
    classes: 'bg-rose-500/12 text-rose-600 [[data-theme="dark"]_&]:bg-rose-400/15 [[data-theme="dark"]_&]:text-rose-400',
  },
  html: {
    label: 'HTML Artifact',
    classes: 'bg-cyan-500/12 text-cyan-700 [[data-theme="dark"]_&]:bg-cyan-400/15 [[data-theme="dark"]_&]:text-cyan-400',
  },
  markdown: {
    label: 'Markdown Artifact',
    classes: 'bg-slate-500/12 text-slate-600 [[data-theme="dark"]_&]:bg-slate-400/15 [[data-theme="dark"]_&]:text-slate-300',
  },
};

const FALLBACK_STYLE: TypeStyle = {
  label: 'Artifact',
  classes: 'bg-sunken text-ink-2',
};

export function ArtifactTypeIcon({
  type,
  size = 'sm',
}: {
  type: ArtifactType | string;
  size?: 'sm' | 'md';
}) {
  const style = TYPE_STYLE[type] ?? FALLBACK_STYLE;
  const boxClass = size === 'md' ? 'size-[20px] rounded-[5px]' : 'size-[18px] rounded-[5px]';
  const iconSize = size === 'md' ? 13 : 12;

  return (
    <span
      aria-hidden="true"
      title={style.label}
      className={[
        'grid shrink-0 place-items-center',
        boxClass,
        style.classes,
      ].join(' ')}
    >
      <TypeSvg type={type} size={iconSize} />
    </span>
  );
}

function TypeSvg({ type, size }: { type: string; size: number }) {
  switch (type) {
    case 'doc':
      // Document page with text lines
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 2.25h6.25L12.5 5v8.75a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10.5a1 1 0 0 1 1-1Z" />
          <path d="M5.5 7.5h5M5.5 10.25h5M5.5 13h3" />
        </svg>
      );

    case 'sheet':
      // Spreadsheet / Excel grid
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2" y="2.5" width="12" height="11" rx="1.75" />
          <path d="M2 6h12M2 9.75h12M6.25 6v7.5" />
        </svg>
      );

    case 'dashboard':
      // Analytics bar chart
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.5 13.5h11" />
          <path d="M4.75 13.5V9.25" />
          <path d="M8 13.5V4.5" />
          <path d="M11.25 13.5V7" />
        </svg>
      );

    case 'deck':
      // Presentation slide on stand
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="1.75" y="2.5" width="12.5" height="8" rx="1.25" />
          <path d="M8 10.5v3M5.25 13.5h5.5" />
          <path d="M5.5 6.5h5" />
        </svg>
      );

    case 'pdf':
      // Folded-corner PDF file with document mark
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.75 2h5.75L13 5.5v8a1 1 0 0 1-1 1H3.75a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" />
          <path d="M9.25 2v3.5H13" />
          <path d="M5.5 10.25c1.5-2.5 2.75-2.5 4.75 0" />
        </svg>
      );

    case 'html':
      // Interactive HTML / web artifact: code brackets </>
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5.25 4.5 2 8l3.25 3.5" />
          <path d="M10.75 4.5 14 8l-3.25 3.5" />
          <path d="M9 3.5 7 12.5" />
        </svg>
      );

    case 'markdown':
      // Markdown artifact: M with down-arrow
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.25 11.5V4.75L5 8.25l2.75-3.5v6.75" />
          <path d="M11.75 4.75v6.5m0 0-2-2m2 2 2-2" />
        </svg>
      );

    default:
      // Generic artifact diamond/spark
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 2.25 13.75 8 8 13.75 2.25 8 8 2.25Z" />
        </svg>
      );
  }
}
