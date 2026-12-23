# BRD: Landing Page (`open-artifact.com`)

**Status:** Approved — 2026-12-23 (all open questions decided; building now)
**Owner:** Bala
**Current implementation:** `packages/web/src/pages/SignIn.tsx` (signed-out `/` route) and `packages/web/src/components/SetupGuide.tsx`

---

## 1. Why we are rebuilding the landing page

The current front door at `open-artifact.com` was written for v1, when Open Artifact was a CLI for publishing static HTML and Markdown. Today the product has live collaborative **Docs**, **Decks**, **Dashboards**, **click-to-comment** that feeds back to agents, **folder sharing**, and a zero-install **MCP connector** (`open-artifact.com/mcp`) for Claude and ChatGPT — yet none of that is visible on the landing page.

### What is wrong with the current page

1. **Unclear what the product actually does.** The header is a 16px title with `"Publish and share HTML and Markdown from wherever you work."` It undersells the product by a mile and gives a first-time visitor no mental model of Docs, Decks, Dashboards, or the human-plus-agent review loop.
2. **No visual proof.** There are zero screenshots, interactive previews, or live examples on the page — only a single text link (`"See what it does, and how it works"`) that leaves the page.
3. **Wrong first action (high friction).** The hero is `SetupGuide`: a terminal prompt running `npm install -g open-artifact`. Production funnel data showed nobody new completed `open-artifact login` via CLI, while people who signed in unprompted bounced because they didn't know what to do first. Meanwhile, the zero-install MCP URL (`open-artifact.com/mcp`) is buried in 11px grey footnote text.
4. **No trust case before asking for commitment.** Asking someone to connect their AI assistant or enter their email requires trust. Right now, source availability, self-hosting, privacy (no tracking), private-by-default sharing, and link expiry are either missing or hidden inside small plan bullets at the bottom.
5. **Weak conversion hierarchy.** Setup prompt, sign-in form, and plan cards all sit in a single narrow 620px column with no clear primary CTA, no path for non-CLI users (Claude web / ChatGPT / browser-first), and no immediate "try without signing up" proof.

**Goal:** Within 10 seconds of landing on `open-artifact.com`, a visitor understands what Open Artifact is, sees real artifacts they can inspect, trusts how it handles their data and AI connection, and has a friction-free path to start using it right away.

---

## 2. Who the user is

### Primary personas (landing page visitors)

| Persona | Who they are | Where they come from | What they want in 10 seconds |
|---|---|---|---|
| **AI-native Builder / Operator** *(Primary)* | Founder, PM, consultant, engineer, or analyst who already uses Claude, ChatGPT, Codex, or Cursor daily to draft specs, decks, reports, and dashboards. | Launch videos (LinkedIn/X), GitHub, word of mouth, or a colleague's shared artifact. | *"Can my AI actually produce real, editable, shareable docs/decks/dashboards that my team can review — without copy-pasting into Google Docs or Slides?"* |
| **Team Lead / Collaborator** *(Secondary)* | Manager, client, or teammate who gets sent an Open Artifact link (or hears about it from a builder) and wants to review work or try it for their own team. | Shared links, team recommendations, social posts. | *"Is this safe to share with my team/clients, and can we comment and edit live like Notion/Google Docs without everyone installing dev tools?"* |
| **Privacy-conscious Self-hoster / Technical Buyer** *(Tertiary)* | CTO, staff engineer, or agency lead evaluating whether to host it for their org or embed it in their own product. | GitHub, Hacker News, developer communities, Enterprise inquiry. | *"Is this open / fair-code, easy to self-host on our own server, and private by default?"* |

### Special case (must stay untouched)

- **Invited reader arriving at `/a/:slug`:** They already have a concrete task — sign in to read the specific document someone shared with them. The current focused artifact-door sign-in card over `DocumentSkeleton` works well (invited readers convert within minutes) and **must remain minimal and distraction-free**.

---

## 3. The problem they feel

People already use AI to draft their best work — PRDs, client proposals, investor decks, KPI dashboards, architecture specs. Then they hit the **AI output dead-end**:

1. **Copy-paste purgatory.** AI writes great Markdown, HTML, or outlines in a chat window or local folder. To share it with a teammate or client, you paste it into Google Docs, rebuild slides in PowerPoint, or screenshot a chart — losing structure and formatting every time.
2. **Broken feedback loop.** Your teammate leaves comments in Google Docs, Slack, or email. Now *you* become the human glue: copying their comments back into Claude or ChatGPT, explaining which paragraph or slide they meant, and re-pasting the revised version.
3. **Locked-in, non-collaborative previews.** Built-in AI previews (like Claude Artifacts or ChatGPT Canvas) are tied to one vendor, aren't a shared workspace for your team, can't be organized in shared folders, and can't be self-hosted.
4. **Over-sharing anxiety.** Turning a draft into a public link feels risky when there's no default expiry, no email/domain gating, and no way to keep sensitive work on your own infrastructure.

**In one sentence:** *AI can draft the work, but sharing it, editing it together, and feeding team comments back to your AI is still broken.*

---

## 4. Why Open Artifact is the right solution

Open Artifact is the **shared workspace where humans and AI agents co-create, review, and ship real deliverables** — **Docs, Decks, Dashboards, and HTML/Markdown**.

### The 4 pillars that differentiate it

1. **Real deliverables, not chat transcripts.**
   - **Docs:** Notion-grade live collaborative editor, branded letterheads, PDF/Word export, sub-pages.
   - **Decks:** Editable slides, 12 layouts, full-screen presenter mode with speaker notes, native PowerPoint (`.pptx`) import & export.
   - **Dashboards:** Interactive KPIs, charts, tables, and live datasets that refresh cleanly.
   - **HTML & Markdown:** Interactive prototypes and reports rendered safely in a sandbox.
2. **The human ↔ agent review loop (click-to-comment).**
   - Teammates click any paragraph, slide element, chart, or HTML block to comment — or edit live alongside you.
   - Your AI reads those comments back with the exact quoted anchor, applies revisions (as **suggestions** by default so you stay in control), and replies to threads.
3. **Works with the AI you already use — in one step.**
   - **Claude & ChatGPT:** Connect `https://open-artifact.com/mcp` as a custom connector (no terminal, no install).
   - **Claude Code / Codex / Cursor:** 2-line plugin install or CLI.
   - **No AI required to start:** Create, import (`.docx`, `.pptx`, `.md`), edit, and share directly in the browser.
4. **Private by default, open to inspect, free to self-host.**
   - Every artifact starts private. Share with named people, a company domain, a folder, your workspace, or an expiring public link (with optional email verification).
   - Fair-code, source-available on GitHub, and self-hostable in one Docker Compose command.

### Honest positioning vs alternatives (for clarity, not mud-slinging)

- **vs Claude Artifacts / ChatGPT Canvas:** Works across *any* AI, gives your team live editing, folders, branded exports, and self-hosting.
- **vs Google Docs / Slides / Notion:** Built for the **agent loop** — your AI drafts in one call, reads anchored comments directly, and proposes edits as reviewable suggestions without copy-pasting.

---

## 5. How visitors will trust the platform immediately

Trust on a developer/prosumer tool comes from **specificity and verifiability**, not generic logos or marketing superlatives. The landing page earns trust through five concrete mechanisms:

1. **Show, don't just tell (live, inspectable proof).**
   - Above the fold, show the real product UI (interactive switcher or real rendered previews for **Doc**, **Deck**, **Dashboard**, and **Click-to-comment → Agent reply**).
   - Provide **clickable live examples** (real hosted public artifacts on `open-artifact.com/a/...`) so a skeptical visitor can open an actual Doc, Deck, and Dashboard in one click with zero signup.
2. **Clear, verifiable security & privacy posture.**
   - State concrete facts right on the page (not buried in `/privacy`):
     - **Private by default** — nothing is public unless you explicitly turn it on.
     - **Links expire automatically** (90 days for shares, 7 days for public links, customizable).
     - **Suggestions, not silent overwrites** — agents propose changes for you to approve unless you opt in to direct edits, and every change is versioned.
     - **Sandboxed HTML** — HTML artifacts run isolated with no access to your session.
     - **Zero ad trackers or analytics SDKs** — backed by a plain-English `/privacy` page.
3. **No lock-in: source-available & self-hostable.**
   - Prominent link to the GitHub repository (`github.com/iBala/open-artifact`) and the exact `docker compose` command so technical visitors know they can audit the code or move to their own server anytime.
   - Standard exports (`.docx`, `.pptx`, `.pdf`, `.md`, `.html`) prove their work is never trapped.
4. **Zero-password, low-friction sign-in.**
   - Sign in with a 6-digit email code (or Google where enabled) — no password to invent, no credit card, Cloud is free.
5. **Calm, crafted visual register.**
   - The landing page itself must match the signed-in product's calm, high-craft aesthetic (Outline-style register, crisp typography, light & dark theme support). A cluttered "AI hype" landing page destroys credibility with technical buyers.

---

## 6. How they will use it right away (conversion architecture)

Different visitors are ready for different levels of commitment. The landing page should lead with **one unmistakable primary action** and two clear low-friction secondary paths — never forcing a terminal install on someone who just arrived.

### Conversion paths (in priority order)

| Path | Who it's for | Friction | Action on the LP | What happens next |
|---|---|---|---|---|
| **1. Get started free (Web)** *(Primary CTA)* | Anyone who wants to try it now or sign in | ~20 seconds (email + 6-digit code) | Click **"Start free"** (opens inline or scrolled sign-in card) or enter email directly | Lands in their workspace with a quick-start prompt to create a Doc/Deck/Dashboard or connect MCP |
| **2. Connect your AI (MCP / CLI)** *(Secondary CTA)* | Claude, ChatGPT, Claude Code, Codex, Cursor users ready to wire it up immediately | 1 click to copy `https://open-artifact.com/mcp` (tabbed for Claude/ChatGPT, Claude Code, Codex/Cursor) | Tabbed **"Connect your AI"** block right below the visual demo (and reachable via anchor from hero) | OAuth consent in Claude/ChatGPT or plugin setup; first artifact published in < 60s |
| **3. Explore live examples** *(Zero-friction proof)* | Skeptical visitors not ready to give an email yet | 0 seconds (no signup) | Click **"Try a live Doc / Deck / Dashboard"** links in the showcase | Opens real public artifacts on `open-artifact.com` where they can experience the UI, then convert from the header/CTA |

### What changes from today's `SignIn.tsx`

- **Move `SetupGuide` out of the hero.** Replace the raw `npm install` prompt at the top with a clear value proposition, visual product showcase, and primary CTA.
- **Promote `open-artifact.com/mcp` to the default tab** in the "Connect your AI" section, with tabs for **Claude & ChatGPT (MCP)**, **Claude Code (Plugin)**, and **Codex / Cursor (CLI)**.
- **Make sign-in effortless to reach** from the top nav (`Sign in`), the hero (`Start free`), and the bottom CTA — without making the whole page look like a bare login screen.

---

## 7. Page structure & requirements

### Proposed section flow (top to bottom)

1. **Top Navigation Bar** (minimal, sticky or clean static):
   - Brand mark + `Open Artifact`
   - Anchor links: `How it works`, `Connect AI`, `Self-host`, `Pricing`
   - External link: `GitHub`
   - Actions: `Sign in` (ghost) + `Start free` (primary)
2. **Hero (Above the fold)**:
   - Eyebrow / pill: e.g., `Open-source workspace for humans & AI agents`
   - Headline (clear, outcome-driven, ≤ 10 words): e.g., *"Turn AI drafts into live docs, decks, and dashboards."*
   - Subhead (1–2 sentences): Explain the full loop — your AI drafts it, your team edits and comments in place, and your AI reads the feedback to revise. Free hosted cloud or self-host.
   - Primary CTA (`Start free` — email input or button) + Secondary CTA (`Connect your AI` / `See live examples`)
   - Micro-trust line under CTA: `Free on open-artifact.com · Private by default · No credit card · Self-hostable`
   - **Hero Visual:** Interactive tabbed product preview showing real-looking (or live-rendered) **Doc**, **Deck**, **Dashboard**, and **Click-to-comment → Agent loop** so visitors grasp the product visually in 3 seconds.
3. **The Problem → Loop ("How it works" — 3 steps)**:
   - **1. Draft with any AI (or in the browser):** Claude, ChatGPT, Claude Code, Codex, Cursor, or import `.docx` / `.pptx` / `.md`.
   - **2. Review & edit together:** Live editing, click any line/slide/chart to comment, organize in shared folders.
   - **3. Feed comments straight back to your AI:** Your agent reads anchored comments and proposes revisions as reviewable suggestions.
4. **Artifact Types Showcase (4-up or interactive tabs)**:
   - **Docs** (live editing, letterheads/brands, PDF & Word export)
   - **Decks** (12 layouts, presenter mode, native PowerPoint import/export)
   - **Dashboards** (interactive KPIs, charts, live datasets, embeddable)
   - **HTML & Markdown** (sandboxed interactive pages with element-level comments)
   - Each card links to a **real live public example** (optional if curated URLs are provided; falls back cleanly if omitted).
5. **Connect Your AI in 30 Seconds** (replaces raw `SetupGuide` hero):
   - 3 clean tabs with 1-click copy:
     - **Claude & ChatGPT (MCP)** — `https://open-artifact.com/mcp` (default tab, zero install)
     - **Claude Code** — `/plugin marketplace add iBala/open-artifact` + `/plugin install open-artifact@open-artifact`
     - **Codex / Cursor / CLI** — single prompt to install CLI and read `/setup.md`
6. **Trust, Privacy & Self-Hosting**:
   - Concrete, scannable grid of verifiable guarantees:
     - Private by default & expiring links (90d / 7d)
     - Agents suggest by default; full version history
     - Sandboxed HTML rendering
     - Zero tracking SDKs (`/privacy`)
     - Fair-code on GitHub & 1-command Docker self-host (`docker compose -f deploy/docker-compose.yml up -d`)
7. **Plans (Cloud / Self-host / Enterprise)**:
   - Keep the existing 3-tier structure (`Cloud — Free`, `Self-host — Free`, `Enterprise — Contact us`), updated to reflect Docs, Decks, Dashboards, Folder sharing, and MCP connectors, with clear action buttons on every card (not just Enterprise).
8. **Final CTA + Sign-in Card + Footer**:
   - Inline sign-in card (the existing email → 6-digit code + Google OAuth controls) so clicking any `Start free` / `Sign in` button smoothly focuses the email input (or opens a clean modal).
   - Footer links: `GitHub`, `Privacy`, `Terms`, `Docs / Setup`.

### Functional & quality requirements

| ID | Requirement |
|---|---|
| **LP-1** | **Artifact door preserved:** Visiting `/a/:slug` while signed out must continue to show only the focused sign-in card over `DocumentSkeleton` (no marketing page). |
| **LP-2** | **Instance-aware URLs:** All MCP URLs, `/setup.md` links, and base paths must use `instanceUrl()` and `withBase()` so self-hosted instances and `OA_BASE_PATH` deployments work out of the box. |
| **LP-3** | **Invite-only mode aware:** When `signupMode === 'invite-only'`, the landing page adapts CTAs gracefully (shows the invite-only notice on sign-in, avoids promising open self-signup on that instance). |
| **LP-4** | **Light & dark mode:** Every section, preview, and card uses the app's existing theme tokens and looks crisp in both light and dark mode. |
| **LP-5** | **Responsive across devices:** Clean layout from 375px mobile up to 1440px+ desktop, with readable type, stacked grids on small screens, and zero horizontal overflow. |
| **LP-6** | **Fast, zero-bloat load:** No heavy external marketing libraries, no third-party analytics/tracking scripts (honoring `/privacy`), fast LCP. |
| **LP-7** | **Accessible:** Semantic landmarks (`header`, `main`, `section`, `footer`), keyboard-navigable tabs and copy buttons, `prefers-reduced-motion` respected, AA contrast. |
| **LP-8** | **Existing auth flows intact:** Email → 6-digit code (with non-enumerating wording), resend, start over, Google OAuth, and `redirectTo` all work identically and pass existing e2e tests. |

---

## 8. Out of scope

- Building a separate marketing site/framework (Astro/Next.js) — this lives directly in `packages/web` so both `open-artifact.com` and self-hosted instances get it with zero extra infrastructure.
- Adding third-party analytics SDKs (PostHog, GA, Mixpanel) — explicitly conflicts with `/privacy`.
- Public interactive sandbox without an account (can be considered in a later phase; live public example artifacts cover zero-signup exploration for now).
- Pricing/billing checkout (Cloud and Self-host remain free; Enterprise remains `mailto:`).

---

## 9. Success metrics & open questions for review

### How we'll know it worked

| Metric | What it tells us |
|---|---|
| **Unprompted signups / week** (`sign_in_codes` from addresses not previously invited) | Whether cold visitors understand the product and want to try it |
| **MCP connections / week** (`mcp_connections` created) | Whether the promoted `open-artifact.com/mcp` path converts Claude/ChatGPT users |
| **First-artifact activation rate** (% of unprompted signups who create or publish ≥ 1 artifact within 7 days) | Whether setting expectations on the LP fixes the "sign in once, touch nothing" drop-off |
| **Time to first action** | Qualitative check: can a brand-new user understand what Open Artifact does in < 10 seconds? |

### Decisions (signed off 2026-12-23)

1. **Interactive showcase:** Build rich, interactive, premium inline previews directly in React/CSS (Doc with live click-to-comment + agent suggestion toggle, Deck with clickable slides & notes, Dashboard with live timeframe filters & KPIs) — crisp in light & dark mode, zero external weight, zero signup required to try.
2. **Self-hosting:** Show the full landing page on all instances (with instance-aware URLs) and prominently promote self-hosting alongside Cloud.
3. **Privacy-preserving funnel count:** Add a cookie-less, IP-free daily server counter (`landing_views` table: `day`, `views`) on signed-out `GET /` so LP → signup conversion can be measured without breaking `/privacy`.
