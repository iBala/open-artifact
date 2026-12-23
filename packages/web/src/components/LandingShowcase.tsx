/**
 * Product showcase for the landing page.
 *
 * Full-width widescreen looping GIF walkthroughs of Open Artifact Docs, Decks,
 * and Dashboards — showing the full prompt → live build → click-to-comment →
 * agent revision flow with zero side clipping on any viewport.
 */

import { useState } from 'react';
import { withBase } from '../base-path';

type ShowcaseTab = 'doc' | 'deck' | 'dashboard';

interface DemoSpec {
  id: ShowcaseTab;
  tabLabel: string;
  eyebrow: string;
  title: string;
  prompt: string;
  gif: string;
  alt: string;
  highlights: string[];
}

const DEMOS: Record<ShowcaseTab, DemoSpec> = {
  doc: {
    id: 'doc',
    tabLabel: 'Docs',
    eyebrow: 'LIVE COLLABORATIVE DOCS',
    title: 'Your AI drafts. You decide.',
    prompt: '“Write our Q3 Enterprise Launch Brief with KPIs, pricing tiers, and rollout plan.”',
    gif: '/demos/doc.gif',
    alt: 'Animated widescreen demo of Open Artifact Docs: an AI agent drafts a branded launch brief with KPIs and pricing table, a teammate clicks a price cell to comment, and the AI proposes an inline suggestion accepted in one click.',
    highlights: ['Branded letterheads & KPIs', 'Live co-editing & click-to-comment', 'Reviewable AI suggestions', 'PDF & Word export'],
  },
  deck: {
    id: 'deck',
    tabLabel: 'Decks',
    eyebrow: 'EDITABLE SLIDE DECKS',
    title: 'Ask for a deck. Edit every slide.',
    prompt: '“Turn our Q3 board metrics into an executive deck with ARR charts and speaker notes.”',
    gif: '/demos/deck.gif',
    alt: 'Animated widescreen demo of Open Artifact Decks: an AI generates editable slides with KPIs and charts, a reviewer comments on the chart, the AI annotates it, and the deck opens in full-screen presenter mode.',
    highlights: ['12 smart slide layouts', 'Speaker notes & presenter mode', 'Native .pptx import & export', 'Click any element to comment'],
  },
  dashboard: {
    id: 'dashboard',
    tabLabel: 'Dashboards',
    eyebrow: 'INTERACTIVE DASHBOARDS',
    title: 'Live dashboards, just by asking.',
    prompt: '“Build a live Q3 Revenue & Adoption dashboard by region, segment, and MCP usage.”',
    gif: '/demos/dashboard.gif',
    alt: 'Animated widescreen demo of Open Artifact Dashboards: an AI agent builds a live KPI and chart dashboard, a reader filters by EMEA, clicks the September spike to ask @agent, and the AI answers with exact numbers.',
    highlights: ['Interactive region & date filters', 'Click any bar to ask @agent', 'Live dataset refresh', 'Embeddable in your app'],
  },
};

export function LandingShowcase({ onStart }: { onStart?: () => void }) {
  const [tab, setTab] = useState<ShowcaseTab>('doc');
  const [replaySeed, setReplaySeed] = useState(0);
  const demo = DEMOS[tab];

  return (
    <div className="mx-auto w-full max-w-[1040px]">
      {/* Segmented switcher */}
      <div className="mb-5 flex flex-wrap items-center justify-center gap-2" role="tablist" aria-label="Artifact type demos">
        {(['doc', 'deck', 'dashboard'] as const).map((key) => {
          const active = tab === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setTab(key);
                setReplaySeed((n) => n + 1);
              }}
              className={[
                'inline-flex h-9 items-center gap-2 rounded-full border px-4 text-[13px] font-medium transition-colors',
                active
                  ? 'border-accent bg-accent text-white shadow-xs'
                  : 'border-line bg-surface text-ink-2 hover:border-ink-3 hover:text-ink',
              ].join(' ')}
            >
              <TabDot active={active} kind={key} />
              {DEMOS[key].tabLabel}
            </button>
          );
        })}
      </div>

      {/* Full-width showcase card */}
      <div className="overflow-hidden rounded-[16px] border border-line bg-surface shadow-[0_22px_60px_-16px_rgb(18_20_25/0.16),0_2px_8px_rgb(18_20_25/0.06)]">
        {/* Compact header strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-sunken/70 px-4 py-3 sm:px-6">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-accent-wash px-2.5 py-0.5 text-[10.5px] font-semibold tracking-[0.07em] text-accent">
                {demo.eyebrow}
              </span>
              <span className="text-[14px] font-semibold text-ink">{demo.title}</span>
            </div>
            <p className="mt-1 truncate text-[12.5px] text-ink-2">{demo.prompt}</p>
          </div>
          <button
            type="button"
            onClick={() => setReplaySeed((n) => n + 1)}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-3 text-[11.5px] font-medium text-ink-2 transition-colors hover:text-ink"
            aria-label={`Replay ${demo.tabLabel} demo`}
          >
            Replay ↺
          </button>
        </div>

        {/* Full-bleed widescreen GIF stage — never cropped */}
        <div className="bg-sunken/40 p-2 sm:p-4">
          <img
            key={`${demo.id}-${replaySeed}`}
            src={`${withBase(demo.gif)}?r=${replaySeed}`}
            alt={demo.alt}
            className="mx-auto block h-auto w-full rounded-[10px]"
          />
        </div>

        {/* Bottom capability strip + CTA */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-surface px-4 py-3.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-1.5">
            {demo.highlights.map((item) => (
              <span
                key={item}
                className="rounded-full border border-line bg-sunken/60 px-2.5 py-1 text-[11.5px] text-ink-2"
              >
                {item}
              </span>
            ))}
          </div>
          {onStart && (
            <button
              type="button"
              onClick={onStart}
              className="inline-flex h-8 shrink-0 items-center rounded-[--radius] bg-accent px-3.5 text-[12.5px] font-medium text-white transition-colors hover:bg-accent-2"
            >
              Try {demo.tabLabel} free →
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function TabDot({ active, kind }: { active: boolean; kind: ShowcaseTab }) {
  const color = active
    ? 'bg-white'
    : kind === 'doc'
      ? 'bg-accent'
      : kind === 'deck'
        ? 'bg-mention-ai'
        : 'bg-positive';
  return <span className={['size-1.5 rounded-full', color].join(' ')} aria-hidden="true" />;
}
