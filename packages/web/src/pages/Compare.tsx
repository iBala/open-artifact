/**
 * Exhaustive comparison hub (/compare) and head-to-head pages (/compare/:slug).
 *
 * Accessible to both signed-out visitors and signed-in users, styled in the
 * exact matte Linear/Apple visual language of LandingPage.tsx.
 */

import { useEffect, useState } from 'react';
import { Link } from '../router.jsx';
import { withBase } from '../base-path';
import { ThemeControl } from '../components/ThemeControl.js';
import {
  COMPARISONS,
  MASTER_MATRIX_ROWS,
  findComparison,
  type CompetitorComparison,
  type SupportLevel,
} from './comparisons-data.js';

const GITHUB_URL = 'https://github.com/iBala/open-artifact';

function usePageMeta(title: string, description: string) {
  useEffect(() => {
    const prevTitle = document.title;
    document.title = title;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    const prevDesc = meta?.getAttribute('content') ?? null;
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'description';
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', description);
    return () => {
      document.title = prevTitle;
      if (prevDesc !== null && meta) meta.setAttribute('content', prevDesc);
    };
  }, [title, description]);
}

export function ComparePage({
  slug,
  signedIn = false,
}: {
  slug: string | null;
  signedIn?: boolean;
}) {
  if (!slug) {
    return <CompareHub signedIn={signedIn} />;
  }
  const comparison = findComparison(slug);
  if (!comparison) {
    return <CompareHub signedIn={signedIn} notFoundSlug={slug} />;
  }
  return <CompetitorCompareView comparison={comparison} signedIn={signedIn} />;
}

function CompareChrome({
  signedIn,
  children,
}: {
  signedIn: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <header className="sticky top-0 z-30 border-b border-line-2 bg-canvas/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1120px] items-center justify-between gap-4 px-4 sm:px-6">
          <Link to="/" className="flex shrink-0 items-center gap-2.5 whitespace-nowrap text-ink">
            <span
              aria-hidden="true"
              className="grid size-7 shrink-0 place-items-center rounded-[7px] bg-workspace text-[13px] font-semibold text-white"
            >
              O
            </span>
            <span className="text-[14.5px] font-semibold tracking-[-0.01em]">Open Artifact</span>
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-6 whitespace-nowrap text-[13px] text-ink-2 lg:flex">
            <Link to="/" className="transition-colors hover:text-ink">
              Overview
            </Link>
            <Link to="/compare" className="font-medium text-ink">
              Compare
            </Link>
            <a href={withBase('/#connect-ai')} className="transition-colors hover:text-ink">
              Connect AI
            </a>
            <a href={withBase('/#self-host')} className="transition-colors hover:text-ink">
              Self-host
            </a>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-ink"
            >
              GitHub
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <ThemeControl className="hidden sm:inline-flex" />
            {signedIn ? (
              <Link
                to="/"
                className="inline-flex h-8 items-center whitespace-nowrap rounded-[--radius] bg-accent px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-accent-2"
              >
                Open workspace
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="inline-flex h-8 items-center whitespace-nowrap rounded-[--radius] px-3 text-[13px] font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
                >
                  Sign in
                </Link>
                <Link
                  to="/login"
                  className="inline-flex h-8 items-center whitespace-nowrap rounded-[--radius] bg-accent px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-accent-2"
                >
                  Start free
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main>{children}</main>

      <footer className="border-t border-line-2 py-10">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
          <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="grid size-6 place-items-center rounded-[6px] bg-workspace text-[11px] font-semibold text-white"
                >
                  O
                </span>
                <span className="text-[13.5px] font-semibold text-ink">Open Artifact</span>
              </div>
              <p className="mt-2 text-[12.5px] leading-relaxed text-ink-3">
                Open-source workspace for humans &amp; AI agents. Works with any LLM over MCP or CLI.
              </p>
            </div>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">Compare</p>
              <ul className="mt-2.5 space-y-1.5 text-[12.5px] text-ink-2">
                {COMPARISONS.slice(0, 3).map((c) => (
                  <li key={c.slug}>
                    <Link to={`/compare/${c.slug}`} className="transition-colors hover:text-ink">
                      vs {c.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">More comparisons</p>
              <ul className="mt-2.5 space-y-1.5 text-[12.5px] text-ink-2">
                {COMPARISONS.slice(3).map((c) => (
                  <li key={c.slug}>
                    <Link to={`/compare/${c.slug}`} className="transition-colors hover:text-ink">
                      vs {c.name}
                    </Link>
                  </li>
                ))}
                <li>
                  <Link to="/compare" className="font-medium text-accent hover:underline">
                    All comparisons →
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">Resources</p>
              <ul className="mt-2.5 space-y-1.5 text-[12.5px] text-ink-2">
                <li>
                  <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="transition-colors hover:text-ink">
                    GitHub
                  </a>
                </li>
                <li>
                  <a href={withBase('/setup.md')} className="transition-colors hover:text-ink">
                    Setup guide
                  </a>
                </li>
                <li>
                  <a href={withBase('/privacy')} className="transition-colors hover:text-ink">
                    Privacy
                  </a>
                </li>
                <li>
                  <a href={withBase('/terms')} className="transition-colors hover:text-ink">
                    Terms
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}

function CompareHub({
  signedIn,
  notFoundSlug,
}: {
  signedIn: boolean;
  notFoundSlug?: string;
}) {
  usePageMeta(
    'Compare Open Artifact — vs Claude Projects, Google Workspace, Microsoft 365 & more',
    'Exhaustive side-by-side comparisons of Open Artifact against Claude Projects, Google Workspace, Microsoft 365, Notion, ChatGPT Canvas, and Confluence.',
  );

  const [filter, setFilter] = useState<'All' | CompetitorComparison['category']>('All');
  const visible = filter === 'All' ? COMPARISONS : COMPARISONS.filter((c) => c.category === filter);

  return (
    <CompareChrome signedIn={signedIn}>
      <section className="mx-auto max-w-[1120px] px-4 pb-12 pt-12 sm:px-6 sm:pt-16">
        <div className="max-w-[740px]">
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">Comparisons</p>
          <h1 className="mt-2 text-[32px] font-bold leading-[1.12] tracking-[-0.03em] text-ink sm:text-[44px]">
            How Open Artifact compares.
          </h1>
          <p className="mt-3 text-[15.5px] leading-relaxed text-ink-2">
            Honest, side-by-side breakdowns against AI chat workspaces, legacy office suites, and wikis — including
            where each tool shines and where Open Artifact fits best.
          </p>
          {notFoundSlug && (
            <p className="mt-4 rounded-[--radius] border border-line bg-sunken px-3 py-2 text-[13px] text-ink-2">
              We don’t have a dedicated page for “{notFoundSlug}” yet. Browse all comparisons below.
            </p>
          )}
        </div>

        {/* Category filter pills */}
        <div className="mt-8 flex flex-wrap gap-1.5">
          {(['All', 'AI Workspace', 'Office Suite', 'Knowledge Base'] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setFilter(cat)}
              className={[
                'rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors',
                filter === cat
                  ? 'border-accent/40 bg-accent-wash text-accent'
                  : 'border-line bg-surface text-ink-2 hover:bg-sunken hover:text-ink',
              ].join(' ')}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* Comparison cards */}
        <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {visible.map((c) => (
            <Link
              key={c.slug}
              to={`/compare/${c.slug}`}
              className="group flex flex-col rounded-[--radius-lg] border border-line bg-surface p-5 transition-colors hover:border-accent/50 hover:bg-sunken/40"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-full bg-sunken px-2.5 py-0.5 text-[11px] font-medium text-ink-2 ring-1 ring-line">
                  {c.category}
                </span>
                <span className="text-[12px] font-medium text-accent transition-transform group-hover:translate-x-0.5">
                  Read comparison →
                </span>
              </div>
              <h2 className="mt-3 text-[17px] font-semibold tracking-[-0.015em] text-ink">
                Open Artifact vs {c.name}
              </h2>
              <p className="mt-1.5 flex-1 text-[13.5px] leading-relaxed text-ink-2">{c.tagline}</p>
            </Link>
          ))}
        </div>
      </section>

      {/* Master 6-way Matrix */}
      <section className="border-t border-line-2 bg-sunken/45 py-16">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
          <div className="max-w-[640px]">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">At a glance</p>
            <h2 className="mt-2 text-[24px] font-bold tracking-[-0.025em] text-ink sm:text-[30px]">
              All-in-one comparison matrix
            </h2>
            <p className="mt-2 text-[14px] text-ink-2">
              Compare how Open Artifact stacks up across AI interoperability, artifact types, sharing, hosting, and cost.
            </p>
          </div>

          <div className="mt-6 overflow-x-auto rounded-[--radius-lg] border border-line bg-surface">
            <table className="w-full min-w-[820px] border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-line bg-sunken/70 text-[11.5px] font-semibold text-ink-2">
                  <th className="sticky left-0 z-10 bg-sunken/95 px-4 py-3 text-ink">Capability</th>
                  <th className="bg-accent-wash/70 px-3.5 py-3 text-accent">Open Artifact</th>
                  <th className="px-3.5 py-3">
                    <Link to="/compare/claude-projects" className="hover:text-ink hover:underline">
                      Claude Projects
                    </Link>
                  </th>
                  <th className="px-3.5 py-3">
                    <Link to="/compare/google-workspace" className="hover:text-ink hover:underline">
                      Google Workspace
                    </Link>
                  </th>
                  <th className="px-3.5 py-3">
                    <Link to="/compare/microsoft-365" className="hover:text-ink hover:underline">
                      Microsoft 365
                    </Link>
                  </th>
                  <th className="px-3.5 py-3">
                    <Link to="/compare/notion" className="hover:text-ink hover:underline">
                      Notion
                    </Link>
                  </th>
                  <th className="px-3.5 py-3">
                    <Link to="/compare/chatgpt-canvas" className="hover:text-ink hover:underline">
                      ChatGPT Canvas
                    </Link>
                  </th>
                </tr>
              </thead>
              <tbody>
                {MASTER_MATRIX_ROWS.map((row) => (
                  <tr key={row.capability} className="border-b border-line-2 last:border-0">
                    <td className="sticky left-0 z-10 bg-surface px-4 py-3 font-medium text-ink">
                      {row.capability}
                    </td>
                    <td className="bg-accent-wash/35 px-3.5 py-3 font-medium text-ink">
                      {row.openArtifact}
                    </td>
                    <td className="px-3.5 py-3 text-ink-2">{row.claudeProjects}</td>
                    <td className="px-3.5 py-3 text-ink-2">{row.googleWorkspace}</td>
                    <td className="px-3.5 py-3 text-ink-2">{row.microsoft365}</td>
                    <td className="px-3.5 py-3 text-ink-2">{row.notion}</td>
                    <td className="px-3.5 py-3 text-ink-2">{row.chatgptCanvas}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <BottomCta signedIn={signedIn} />
    </CompareChrome>
  );
}

function CompetitorCompareView({
  comparison,
  signedIn,
}: {
  comparison: CompetitorComparison;
  signedIn: boolean;
}) {
  usePageMeta(comparison.seoTitle, comparison.seoDescription);
  const others = COMPARISONS.filter((c) => c.slug !== comparison.slug);

  return (
    <CompareChrome signedIn={signedIn}>
      {/* Hero */}
      <section className="mx-auto max-w-[1120px] px-4 pb-12 pt-10 sm:px-6 sm:pt-14">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[12.5px] text-ink-3">
          <Link to="/" className="hover:text-ink">
            Home
          </Link>
          <span aria-hidden="true">/</span>
          <Link to="/compare" className="hover:text-ink">
            Compare
          </Link>
          <span aria-hidden="true">/</span>
          <span className="text-ink-2">vs {comparison.name}</span>
        </nav>

        <div className="mt-5 max-w-[780px]">
          <span className="inline-block rounded-full border border-line bg-sunken px-2.5 py-0.5 text-[11.5px] font-medium text-ink-2">
            {comparison.category} comparison
          </span>
          <h1 className="mt-3 text-[32px] font-bold leading-[1.12] tracking-[-0.03em] text-ink sm:text-[46px]">
            {comparison.heroHeadline}
          </h1>
          <p className="mt-4 text-[15.5px] leading-relaxed text-ink-2 sm:text-[17px]">
            {comparison.heroSubtitle}
          </p>

          <div className="mt-5 rounded-[--radius-lg] border border-accent/30 bg-accent-wash/50 px-4 py-3 text-[13.5px] leading-relaxed text-ink">
            <strong className="font-semibold text-accent">Bottom line: </strong>
            {comparison.verdictSummary}
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-2.5">
            <Link
              to={signedIn ? '/' : '/login'}
              className="inline-flex h-10 items-center justify-center rounded-[--radius] bg-accent px-5 text-[14px] font-medium text-white shadow-xs transition-colors hover:bg-accent-2"
            >
              {signedIn ? 'Open workspace' : 'Start free — no credit card'}
            </Link>
            <a
              href="#feature-matrix"
              className="inline-flex h-10 items-center justify-center rounded-[--radius] border border-line bg-surface px-4 text-[14px] font-medium text-ink transition-colors hover:bg-sunken"
            >
              Jump to feature matrix ↓
            </a>
          </div>
        </div>

        {/* Honest TL;DR cards */}
        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-[--radius-lg] border border-accent/35 bg-accent-wash/35 p-5">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-accent">
              Choose Open Artifact when…
            </p>
            <ul className="mt-3 space-y-2.5 text-[13.5px] leading-relaxed text-ink">
              {comparison.chooseOpenArtifact.map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <StatusIcon level="yes" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-[--radius-lg] border border-line bg-surface p-5">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">
              Choose {comparison.shortName} when…
            </p>
            <ul className="mt-3 space-y-2.5 text-[13.5px] leading-relaxed text-ink-2">
              {comparison.chooseCompetitor.map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-ink-3" aria-hidden="true" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Deep-dive differences */}
      <section className="border-t border-line-2 bg-sunken/45 py-16">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
          <div className="max-w-[600px]">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">Key differences</p>
            <h2 className="mt-2 text-[24px] font-bold tracking-[-0.025em] text-ink sm:text-[30px]">
              Where the architectures diverge
            </h2>
          </div>

          <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-2">
            {comparison.deepDives.map((point) => (
              <div key={point.title} className="rounded-[--radius-lg] border border-line bg-surface p-5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-accent">{point.eyebrow}</p>
                <h3 className="mt-1.5 text-[16px] font-semibold tracking-[-0.015em] text-ink">{point.title}</h3>
                <p className="mt-2 text-[13.5px] leading-relaxed text-ink-2">{point.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Exhaustive Feature Matrix */}
      <section id="feature-matrix" className="border-t border-line-2 py-16">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-[620px]">
              <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">Feature breakdown</p>
              <h2 className="mt-2 text-[24px] font-bold tracking-[-0.025em] text-ink sm:text-[30px]">
                Open Artifact vs {comparison.name} — feature by feature
              </h2>
            </div>
            <div className="flex items-center gap-4 text-[12px] text-ink-3">
              <span className="inline-flex items-center gap-1.5">
                <StatusIcon level="yes" /> Full support
              </span>
              <span className="inline-flex items-center gap-1.5">
                <StatusIcon level="partial" /> Partial / add-on
              </span>
              <span className="inline-flex items-center gap-1.5">
                <StatusIcon level="no" /> Not supported
              </span>
            </div>
          </div>

          <div className="mt-8 space-y-6">
            {comparison.categories.map((cat) => (
              <div key={cat.title} className="overflow-x-auto rounded-[--radius-lg] border border-line bg-surface">
                <table className="w-full min-w-[640px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line bg-sunken/70 text-[12px] font-semibold text-ink-2">
                      <th className="w-[30%] px-4 py-3 text-ink">{cat.title}</th>
                      <th className="w-[35%] bg-accent-wash/60 px-4 py-3 text-accent">Open Artifact</th>
                      <th className="w-[35%] px-4 py-3">{comparison.name}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cat.rows.map((row) => (
                      <tr key={row.feature} className="border-b border-line-2 last:border-0">
                        <td className="px-4 py-3.5 align-top text-[13px] font-medium text-ink">
                          {row.feature}
                        </td>
                        <td className="bg-accent-wash/25 px-4 py-3.5 align-top text-[13px] leading-snug text-ink">
                          <div className="flex items-start gap-2">
                            <StatusIcon level={row.openArtifact.level} />
                            <span>{row.openArtifact.note}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 align-top text-[13px] leading-snug text-ink-2">
                          <div className="flex items-start gap-2">
                            <StatusIcon level={row.competitor.level} />
                            <span>{row.competitor.note}</span>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Workflow Walkthrough */}
      <section className="border-t border-line-2 bg-sunken/45 py-16">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
          <div className="max-w-[620px]">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">Workflow comparison</p>
            <h2 className="mt-2 text-[24px] font-bold tracking-[-0.025em] text-ink sm:text-[30px]">
              {comparison.workflowTitle}
            </h2>
            <p className="mt-2 text-[14px] text-ink-2">{comparison.workflowSubtitle}</p>
          </div>

          <div className="mt-8 space-y-3">
            {comparison.workflowSteps.map((step) => (
              <div
                key={step.step}
                className="grid grid-cols-1 gap-4 rounded-[--radius-lg] border border-line bg-surface p-5 md:grid-cols-[180px_1fr_1fr]"
              >
                <div className="font-mono text-[12px] font-semibold text-accent">{step.step}</div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-ink-3">
                    With {comparison.shortName}
                  </p>
                  <p className="mt-1 text-[13.5px] leading-relaxed text-ink-2">{step.competitorWay}</p>
                </div>
                <div className="rounded-[--radius] bg-accent-wash/40 p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-accent">
                    With Open Artifact
                  </p>
                  <p className="mt-1 text-[13.5px] leading-relaxed text-ink">{step.openArtifactWay}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Migration / Using Together */}
      <section className="border-t border-line-2 py-16">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
          <div className="max-w-[620px]">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">Getting started</p>
            <h2 className="mt-2 text-[24px] font-bold tracking-[-0.025em] text-ink sm:text-[30px]">
              {comparison.migrationTitle}
            </h2>
          </div>

          <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-3">
            {comparison.migrationSteps.map((step, idx) => (
              <div key={step.title} className="rounded-[--radius-lg] border border-line bg-surface p-5">
                <span className="font-mono text-[12px] font-semibold text-accent">0{idx + 1}</span>
                <h3 className="mt-2 text-[15px] font-semibold text-ink">{step.title}</h3>
                <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">{step.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* FAQs */}
      <section className="border-t border-line-2 bg-sunken/45 py-16">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
          <div className="max-w-[620px]">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">FAQ</p>
            <h2 className="mt-2 text-[24px] font-bold tracking-[-0.025em] text-ink sm:text-[30px]">
              Common questions
            </h2>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {comparison.faqs.map((faq) => (
              <div key={faq.q} className="rounded-[--radius-lg] border border-line bg-surface p-5">
                <h3 className="text-[14.5px] font-semibold text-ink">{faq.q}</h3>
                <p className="mt-2 text-[13.5px] leading-relaxed text-ink-2">{faq.a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Other Comparisons */}
      <section className="border-t border-line-2 py-14">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-ink">
              Explore other comparisons
            </h2>
            <Link to="/compare" className="text-[13px] font-medium text-accent hover:underline">
              View full matrix →
            </Link>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {others.map((item) => (
              <Link
                key={item.slug}
                to={`/compare/${item.slug}`}
                className="rounded-[--radius] border border-line bg-surface px-3.5 py-3 text-[13px] font-medium text-ink transition-colors hover:border-accent/45 hover:bg-sunken/50"
              >
                <span className="block text-[11px] text-ink-3">{item.category}</span>
                <span className="mt-0.5 block">vs {item.shortName} →</span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <BottomCta signedIn={signedIn} />
    </CompareChrome>
  );
}

function BottomCta({ signedIn }: { signedIn: boolean }) {
  return (
    <section className="border-t border-line-2 bg-sunken/45 py-16">
      <div className="mx-auto max-w-[760px] px-4 text-center sm:px-6">
        <h2 className="text-[26px] font-bold tracking-[-0.025em] text-ink sm:text-[32px]">
          Ready to try a workspace built for humans &amp; any AI?
        </h2>
        <p className="mt-2.5 text-[14.5px] leading-relaxed text-ink-2">
          Free on Cloud. Free to self-host in a single Docker container. Connect Claude, ChatGPT, Gemini, Codex, or
          Cursor in 30 seconds.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <Link
            to={signedIn ? '/' : '/login'}
            className="inline-flex h-10 items-center justify-center rounded-[--radius] bg-accent px-5 text-[14px] font-medium text-white shadow-xs transition-colors hover:bg-accent-2"
          >
            {signedIn ? 'Go to workspace' : 'Start free — no credit card'}
          </Link>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-10 items-center justify-center rounded-[--radius] border border-line bg-surface px-4 text-[14px] font-medium text-ink transition-colors hover:bg-sunken"
          >
            Self-host on GitHub
          </a>
        </div>
      </div>
    </section>
  );
}

function StatusIcon({ level }: { level: SupportLevel }) {
  if (level === 'yes') {
    return (
      <span
        aria-label="Full support"
        className="mt-[2px] grid size-4 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-[10px] font-bold text-emerald-600 [[data-theme='dark']_&]:text-emerald-400"
      >
        ✓
      </span>
    );
  }
  if (level === 'partial') {
    return (
      <span
        aria-label="Partial support"
        className="mt-[2px] grid size-4 shrink-0 place-items-center rounded-full bg-amber-500/15 text-[10px] font-bold text-amber-600 [[data-theme='dark']_&]:text-amber-400"
      >
        ◐
      </span>
    );
  }
  return (
    <span
      aria-label="Not supported"
      className="mt-[2px] grid size-4 shrink-0 place-items-center rounded-full bg-rose-500/12 text-[10px] font-bold text-rose-600 [[data-theme='dark']_&]:text-rose-400"
    >
      ✕
    </span>
  );
}
