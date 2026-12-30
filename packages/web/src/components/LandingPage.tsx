/**
 * The signed-out front door for Open Artifact.
 *
 * Designed from LANDING_PAGE_BRD.md: explain the human + AI workspace in 10
 * seconds, prove it visually with interactive Doc/Deck/Dashboard previews,
 * surface MCP + self-hosting clearly, earn trust with concrete security facts,
 * and make signing in effortless without breaking any existing auth flow.
 */

import { useState } from 'react';
import { instanceUrl, withBase } from '../base-path';
import { Link } from '../router.jsx';
import { COMPARISONS } from '../pages/comparisons-data.js';
import { ThemeControl } from './ThemeControl.js';
import { LandingShowcase } from './LandingShowcase.js';
import { setupPrompt } from './SetupGuide.js';

type ConnectTab = 'mcp' | 'claude-code' | 'cli';

const GITHUB_URL = 'https://github.com/iBala/open-artifact';
const SELF_HOST_CMD = 'docker compose -f deploy/docker-compose.yml up -d';

export function LandingPage({
  signInControls,
  inviteNote,
  inviteOnly,
  onFocusSignIn,
}: {
  signInControls: React.ReactNode;
  inviteNote: React.ReactNode;
  inviteOnly: boolean;
  onFocusSignIn: () => void;
}) {
  const instance = typeof window !== 'undefined' ? instanceUrl() : 'https://open-artifact.com';
  const [connectTab, setConnectTab] = useState<ConnectTab>('mcp');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopiedKey(key);
        window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1600);
      },
      () => undefined,
    );
  };

  const jumpToSignIn = () => {
    document.getElementById('sign-in')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(onFocusSignIn, 220);
  };

  const mcpUrl = `${instance}/mcp`;
  const claudeCodeSnippet = `/plugin marketplace add iBala/open-artifact\n/plugin install open-artifact@open-artifact`;
  const cliSnippet = setupPrompt(instance);

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      {/* Top navigation */}
      <header className="sticky top-0 z-30 border-b border-line-2 bg-canvas/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1120px] items-center justify-between gap-4 px-4 sm:px-6">
          <a href={withBase('/')} className="flex shrink-0 items-center gap-2.5 whitespace-nowrap text-ink">
            <span
              aria-hidden="true"
              className="grid size-7 shrink-0 place-items-center rounded-[7px] bg-workspace text-[13px] font-semibold text-white"
            >
              O
            </span>
            <span className="text-[14.5px] font-semibold tracking-[-0.01em]">Open Artifact</span>
          </a>

          <nav aria-label="Primary" className="hidden items-center gap-6 whitespace-nowrap text-[13px] text-ink-2 lg:flex">
            <a href="#how-it-works" className="transition-colors hover:text-ink">
              How it works
            </a>
            <a href="#connect-ai" className="transition-colors hover:text-ink">
              Connect AI
            </a>
            <a href="#self-host" className="transition-colors hover:text-ink">
              Self-host
            </a>
            <Link to="/compare" className="transition-colors hover:text-ink">
              Compare
            </Link>
            <a href="#pricing" className="transition-colors hover:text-ink">
              Plans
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
            <button
              type="button"
              onClick={jumpToSignIn}
              className="h-8 whitespace-nowrap rounded-[--radius] px-3 text-[13px] font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={jumpToSignIn}
              className="h-8 whitespace-nowrap rounded-[--radius] bg-accent px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-accent-2"
            >
              {inviteOnly ? 'Sign in' : 'Start free'}
            </button>
          </div>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="mx-auto max-w-[1120px] px-4 pb-14 pt-12 sm:px-6 sm:pt-16">
          <div className="mx-auto max-w-[740px] text-center">
            <p className="inline-flex items-center gap-2 rounded-full border border-line bg-sunken px-3 py-1 text-[12px] font-medium text-ink-2">
              <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
              Open-source workspace for humans &amp; AI agents
            </p>
            <h1 className="mt-4 text-[34px] font-bold leading-[1.12] tracking-[-0.03em] text-ink sm:text-[48px]">
              Turn AI drafts into live docs, decks, and dashboards.
            </h1>
            <p className="mx-auto mt-4 max-w-[600px] text-[15.5px] leading-relaxed text-ink-2 sm:text-[17px]">
              Your AI writes the first version. Your team edits live, clicks anywhere to comment, and your AI reads the
              feedback to revise — all in one private, self-hostable workspace.
            </p>

            <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={jumpToSignIn}
                className="inline-flex h-10 items-center justify-center rounded-[--radius] bg-accent px-5 text-[14px] font-medium text-white shadow-xs transition-colors hover:bg-accent-2"
              >
                {inviteOnly ? 'Sign in to workspace' : 'Start free — no credit card'}
              </button>
              <a
                href="#connect-ai"
                className="inline-flex h-10 items-center justify-center rounded-[--radius] border border-line bg-surface px-4 text-[14px] font-medium text-ink transition-colors hover:bg-sunken"
              >
                Connect any AI
              </a>
              <a
                href="#self-host"
                className="inline-flex h-10 items-center justify-center rounded-[--radius] px-3 text-[13.5px] font-medium text-ink-2 transition-colors hover:text-ink"
              >
                Self-host →
              </a>
            </div>

            <p className="mt-4 text-[12px] text-ink-3">
              Free hosted Cloud · Private by default · Fair-code on GitHub · Works with any LLM (Claude, ChatGPT,
              Gemini, Codex, Cursor)
            </p>
          </div>

          <div className="mt-10 sm:mt-12">
            <LandingShowcase onStart={jumpToSignIn} />
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="border-t border-line-2 bg-sunken/45 py-16">
          <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
            <div className="max-w-[580px]">
              <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">How it works</p>
              <h2 className="mt-2 text-[26px] font-bold tracking-[-0.025em] text-ink sm:text-[32px]">
                Stop copy-pasting between chat and your team.
              </h2>
              <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">
                Built around one loop so drafts never get stuck in a terminal or lose formatting in Google Docs.
              </p>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-3">
              <StepCard
                step="01"
                title="Draft with any AI — or in the browser"
                body="Publish Docs, Decks, Dashboards, or HTML/Markdown from Claude, ChatGPT, Claude Code, Codex, or Cursor. Or import .docx, .pptx, and Markdown directly."
              />
              <StepCard
                step="02"
                title="Edit live & click anywhere to comment"
                body="Teammates edit in real time, leave anchored comments on exact paragraphs, slide elements, or charts, and share whole folders with one click."
              />
              <StepCard
                step="03"
                title="Feed comments straight back to your AI"
                body="Your agent reads anchored comment threads with exact context and proposes revisions as reviewable suggestions — never silent overwrites."
              />
            </div>
          </div>
        </section>

        {/* Connect AI in 30 seconds */}
        <section id="connect-ai" className="border-t border-line-2 py-16">
          <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
            <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[360px_1fr]">
              <div>
                <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">Connect in 30 seconds</p>
                <h2 className="mt-2 text-[26px] font-bold tracking-[-0.025em] text-ink sm:text-[30px]">
                  Works with any LLM or agent you use.
                </h2>
                <p className="mt-2.5 text-[14px] leading-relaxed text-ink-2">
                  No vendor lock-in. Connect any MCP-compatible assistant (ChatGPT, Claude, Gemini, and more) with zero
                  terminal setup, or use the CLI &amp; plugin from any coding agent.
                </p>
                <ul className="mt-5 space-y-2 text-[13px] text-ink-2">
                  <li className="flex items-center gap-2">
                    <CheckMark />
                    Create &amp; edit docs, decks, and dashboards in one call
                  </li>
                  <li className="flex items-center gap-2">
                    <CheckMark />
                    Read anchored comments and reply in threads
                  </li>
                  <li className="flex items-center gap-2">
                    <CheckMark />
                    Share artifacts and folders by email with auto-expiry
                  </li>
                </ul>
              </div>

              <div className="rounded-[--radius-lg] border border-line bg-surface p-5 shadow-xs">
                <div className="flex flex-wrap gap-1.5 border-b border-line-2 pb-3" role="tablist" aria-label="Connect method">
                  {([
                    ['mcp', 'Any MCP Client'],
                    ['cli', 'Codex, Cursor, Gemini & CLI'],
                    ['claude-code', 'Claude Code Plugin'],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={connectTab === key}
                      onClick={() => setConnectTab(key)}
                      className={[
                        'rounded-[--radius-sm] px-3 py-1.5 text-[12.5px] font-medium transition-colors',
                        connectTab === key
                          ? 'bg-accent-wash text-accent'
                          : 'text-ink-2 hover:bg-sunken hover:text-ink',
                      ].join(' ')}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {connectTab === 'mcp' && (
                  <div className="mt-4">
                    <p className="text-[13px] text-ink-2">
                      Add this URL as a custom MCP connector in <strong className="font-medium text-ink">ChatGPT</strong>,{' '}
                      <strong className="font-medium text-ink">Claude</strong>, or any MCP-compatible AI client. Sign in
                      with OAuth and start publishing.
                    </p>
                    <CopyBlock
                      code={mcpUrl}
                      copied={copiedKey === 'mcp'}
                      onCopy={() => copyText('mcp', mcpUrl)}
                    />
                    <p className="mt-2.5 text-[12px] text-ink-3">
                      Zero installs. Then say: <span className="text-ink-2">&ldquo;Create a deck for this on Open Artifact&rdquo;</span>.
                    </p>
                  </div>
                )}

                {connectTab === 'claude-code' && (
                  <div className="mt-4">
                    <p className="text-[13px] text-ink-2">
                      Install the bundled plugin in Claude Code. Two lines, and the skill wires itself up:
                    </p>
                    <CopyBlock
                      code={claudeCodeSnippet}
                      copied={copiedKey === 'cc'}
                      onCopy={() => copyText('cc', claudeCodeSnippet)}
                    />
                  </div>
                )}

                {connectTab === 'cli' && (
                  <div className="mt-4">
                    <p className="text-[13px] text-ink-2">
                      Paste this sentence into Codex, Cursor, or any terminal agent. It installs the CLI and walks you
                      through login:
                    </p>
                    <CopyBlock
                      code={cliSnippet}
                      copied={copiedKey === 'cli'}
                      onCopy={() => copyText('cli', cliSnippet)}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Trust & Self-hosting */}
        <section id="self-host" className="border-t border-line-2 bg-sunken/45 py-16">
          <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-[600px]">
                <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">
                  Trust &amp; self-hosting
                </p>
                <h2 className="mt-2 text-[26px] font-bold tracking-[-0.025em] text-ink sm:text-[32px]">
                  Private by default. Yours to audit or self-host.
                </h2>
              </div>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-9 items-center gap-2 rounded-[--radius] border border-line bg-surface px-3.5 text-[13px] font-medium text-ink transition-colors hover:bg-sunken"
              >
                Inspect source on GitHub →
              </a>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              <TrustCard
                title="Private by default"
                body="Every doc, deck, dashboard, and folder starts private. Share with named emails, your company domain, a folder, or an optional public link."
              />
              <TrustCard
                title="Links expire automatically"
                body="Shared links expire after 90 days and public links after 7 days by default — preventing forgotten links from staying open forever."
              />
              <TrustCard
                title="Suggestions, not silent edits"
                body="Connected agents propose edits as reviewable suggestions by default, with full version history on every artifact."
              />
              <TrustCard
                title="Sandboxed HTML rendering"
                body="Published HTML runs in an isolated sandbox with no access to your session cookie, while still supporting element-level comments."
              />
              <TrustCard
                title="Zero tracking SDKs"
                body="No ad pixels, no third-party analytics, and plain-English Privacy and Terms pages you can read in two minutes."
              />
              <TrustCard
                title="Standard exports, zero lock-in"
                body="Export editable Word (.docx), PowerPoint (.pptx), PDF, Markdown, or HTML anytime — or move everything to your own server."
              />
            </div>

            {/* Self-host banner */}
            <div className="mt-6 rounded-[--radius-lg] border border-line bg-surface p-5 sm:p-6">
              <div className="grid grid-cols-1 items-center gap-5 lg:grid-cols-[1fr_440px]">
                <div>
                  <span className="inline-block rounded-full bg-accent-wash px-2.5 py-0.5 text-[11px] font-semibold text-accent">
                    Self-hostable · Fair-code
                  </span>
                  <h3 className="mt-2 text-[18px] font-bold tracking-[-0.015em] text-ink">
                    Run the entire stack on your own server in one container.
                  </h3>
                  <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">
                    SQLite + Node.js in a single Docker container with nightly backups, invite-only or domain-allowlist
                    signup modes, and embeddable iframes. Your data never leaves your infrastructure.
                  </p>
                </div>
                <div>
                  <CopyBlock
                    code={SELF_HOST_CMD}
                    copied={copiedKey === 'docker'}
                    onCopy={() => copyText('docker', SELF_HOST_CMD)}
                  />
                  <p className="mt-2 text-[12px] text-ink-3">
                    Full setup &amp; reverse-proxy guide in{' '}
                    <a
                      href={`${GITHUB_URL}#run-it-for-real`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-accent hover:underline"
                    >
                      README.md
                    </a>
                    .
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Compare */}
        <section id="compare" className="border-t border-line-2 py-16">
          <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-[600px]">
                <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">Compare</p>
                <h2 className="mt-2 text-[26px] font-bold tracking-[-0.025em] text-ink sm:text-[32px]">
                  See how Open Artifact stacks up.
                </h2>
                <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">
                  Honest, side-by-side comparisons against AI chat workspaces, office suites, and wikis.
                </p>
              </div>
              <Link
                to="/compare"
                className="inline-flex h-9 items-center gap-2 rounded-[--radius] border border-line bg-surface px-3.5 text-[13px] font-medium text-ink transition-colors hover:bg-sunken"
              >
                View full comparison matrix →
              </Link>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {COMPARISONS.map((item) => (
                <Link
                  key={item.slug}
                  to={`/compare/${item.slug}`}
                  className="group flex flex-col rounded-[--radius-lg] border border-line bg-surface p-4 transition-colors hover:border-accent/45 hover:bg-sunken/50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-ink-3">{item.category}</span>
                    <span className="text-[12px] font-medium text-accent transition-transform group-hover:translate-x-0.5">
                      Compare →
                    </span>
                  </div>
                  <h3 className="mt-1.5 text-[14.5px] font-semibold text-ink">
                    Open Artifact vs {item.name}
                  </h3>
                  <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{item.tagline}</p>
                </Link>
              ))}
            </div>
          </div>
        </section>

        {/* Plans */}
        <section id="pricing" className="border-t border-line-2 bg-sunken/45 py-16">
          <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
            <div className="max-w-[540px]">
              <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">Plans</p>
              <h2 className="mt-2 text-[26px] font-bold tracking-[-0.025em] text-ink sm:text-[32px]">
                Free on Cloud. Free to self-host.
              </h2>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-3">
              <PlanCard
                name="Cloud"
                price="Free"
                tagline="Hosted for you on open-artifact.com."
                highlight
                features={[
                  'Docs, Decks, Dashboards & HTML/MD',
                  'Works with any LLM over MCP or CLI',
                  'Live editing, click-to-comment & folders',
                  'Share by email, domain, folder or link',
                ]}
                action={
                  <button
                    type="button"
                    onClick={jumpToSignIn}
                    className="mt-5 flex h-9 w-full items-center justify-center rounded-[--radius] bg-accent text-[13px] font-medium text-white transition-colors hover:bg-accent-2"
                  >
                    {inviteOnly ? 'Sign in' : 'Start free'}
                  </button>
                }
              />
              <PlanCard
                name="Self-host"
                price="Free"
                tagline="Run it on your own server."
                features={[
                  'Everything in Cloud',
                  'Single Docker container + SQLite backups',
                  'Invite-only or domain-allowlist signups',
                  'Fair-code, source available on GitHub',
                ]}
                action={
                  <a
                    href={GITHUB_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-5 flex h-9 w-full items-center justify-center rounded-[--radius] border border-line bg-surface text-[13px] font-medium text-ink transition-colors hover:bg-sunken"
                  >
                    Self-host on GitHub
                  </a>
                }
              />
              <PlanCard
                name="Enterprise"
                price="Custom"
                tagline="For teams that need org-wide controls."
                features={[
                  'SSO and SAML sign-in',
                  'Advanced sharing & workspace controls',
                  'Audit logs & webhooks',
                  'Dedicated hosting or VPC deployment',
                ]}
                action={
                  <a
                    href="mailto:hello@open-artifact.com?subject=Open%20Artifact%20Enterprise"
                    className="mt-5 flex h-9 w-full items-center justify-center rounded-[--radius] border border-line bg-surface text-[13px] font-medium text-ink transition-colors hover:bg-sunken"
                  >
                    Contact us
                  </a>
                }
              />
            </div>
          </div>
        </section>

        {/* Sign-in / Get started */}
        <section id="sign-in" className="border-t border-line-2 bg-sunken/45 py-16">
          <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
            <div className="mx-auto grid max-w-[820px] grid-cols-1 items-center gap-8 rounded-[16px] border border-line bg-surface p-6 shadow-[--shadow-pop] sm:p-8 md:grid-cols-[1fr_340px]">
              <div>
                <p className="text-[11.5px] font-semibold uppercase tracking-[0.09em] text-accent">Get started</p>
                {/* Contains "Open Artifact" as a heading so existing tests and screen readers find it clearly. */}
                <h2 className="mt-1.5 text-[24px] font-bold tracking-[-0.02em] text-ink">
                  Start with Open Artifact
                </h2>
                <p className="mt-2 text-[13.5px] leading-relaxed text-ink-2">
                  No password to remember — we email a 6-digit code to verify your address. Create a doc, deck, or
                  dashboard right away, or connect your AI over MCP.
                </p>
                <p className="mt-4 text-[12px] text-ink-3">
                  Prefer your own server?{' '}
                  <a
                    href={GITHUB_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-accent hover:underline"
                  >
                    Deploy with Docker →
                  </a>
                </p>
              </div>

              <div className="rounded-[--radius-lg] border border-line-2 bg-canvas p-4 sm:p-5">
                {signInControls}
                {inviteNote}
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line-2 py-10">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line-2 pb-6 text-[12.5px] text-ink-3">
            <span className="font-medium text-ink-2">Compare Open Artifact</span>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              {COMPARISONS.map((item) => (
                <Link
                  key={item.slug}
                  to={`/compare/${item.slug}`}
                  className="transition-colors hover:text-ink"
                >
                  vs {item.shortName}
                </Link>
              ))}
              <Link to="/compare" className="font-medium text-accent hover:underline">
                All comparisons →
              </Link>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4 pt-6 text-[12.5px] text-ink-3">
            <div className="flex items-center gap-2">
              <span className="font-medium text-ink-2">Open Artifact</span>
              <span>·</span>
              <span>Fair-code artifact workspace</span>
            </div>
            <div className="flex flex-wrap items-center gap-5">
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-ink"
              >
                GitHub
              </a>
              <a href={withBase('/setup.md')} className="transition-colors hover:text-ink">
                Setup guide
              </a>
              <a href={withBase('/privacy')} className="transition-colors hover:text-ink">
                Privacy
              </a>
              <a href={withBase('/terms')} className="transition-colors hover:text-ink">
                Terms
              </a>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}

function StepCard({ step, title, body }: { step: string; title: string; body: string }) {
  return (
    <div className="rounded-[--radius-lg] border border-line bg-surface p-5">
      <span className="font-mono text-[12px] font-semibold text-accent">{step}</span>
      <h3 className="mt-2 text-[15.5px] font-semibold text-ink">{title}</h3>
      <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">{body}</p>
    </div>
  );
}

function TrustCard({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-[--radius-lg] border border-line bg-surface p-4">
      <h3 className="text-[14px] font-semibold text-ink">{title}</h3>
      <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{body}</p>
    </div>
  );
}

function CopyBlock({ code, copied, onCopy }: { code: string; copied: boolean; onCopy: () => void }) {
  return (
    <div className="relative mt-3">
      <button
        type="button"
        onClick={onCopy}
        className="absolute right-2 top-2 z-10 rounded-[--radius-sm] border border-line bg-surface px-2.5 py-1 text-[11.5px] font-medium text-ink-2 shadow-xs transition-colors hover:text-ink"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
      <pre className="oa-scroll overflow-auto rounded-[--radius] border border-line bg-sunken p-3 pr-16 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words text-ink">
        {code}
      </pre>
    </div>
  );
}

function PlanCard({
  name,
  price,
  tagline,
  features,
  highlight = false,
  action,
}: {
  name: string;
  price: string;
  tagline: string;
  features: string[];
  highlight?: boolean;
  action: React.ReactNode;
}) {
  return (
    <div
      className={[
        'flex flex-col rounded-[--radius-lg] border p-5',
        highlight ? 'border-accent/45 bg-accent-wash/50' : 'border-line bg-surface',
      ].join(' ')}
    >
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-[15px] font-semibold text-ink">{name}</p>
        <span className="text-[14px] font-bold text-ink">{price}</span>
      </div>
      <p className="mt-1 text-[12.5px] text-ink-2">{tagline}</p>
      <ul className="mt-4 flex flex-1 flex-col gap-2">
        {features.map((feature) => (
          <li key={feature} className="flex items-start gap-2 text-[13px] leading-snug text-ink-2">
            <CheckMark />
            <span>{feature}</span>
          </li>
        ))}
      </ul>
      {action}
    </div>
  );
}

function CheckMark() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="mt-[2px] shrink-0 text-accent"
    >
      <path
        d="M3.5 8.5l3 3 6-7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
