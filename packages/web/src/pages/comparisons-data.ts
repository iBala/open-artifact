/**
 * Exhaustive comparison data for Open Artifact vs major workspace & AI tools.
 *
 * Kept strictly factual and honest about trade-offs: where a competitor is a
 * better fit (e.g. heavy desktop Excel macros, full email/calendar suite, or
 * legacy enterprise SharePoint workflows), we say so plainly.
 */

export type SupportLevel = 'yes' | 'partial' | 'no';

export interface ComparisonCell {
  level: SupportLevel;
  note: string;
}

export interface ComparisonRow {
  feature: string;
  openArtifact: ComparisonCell;
  competitor: ComparisonCell;
}

export interface ComparisonCategory {
  title: string;
  rows: ComparisonRow[];
}

export interface DeepDivePoint {
  eyebrow: string;
  title: string;
  body: string;
}

export interface WorkflowStep {
  step: string;
  competitorWay: string;
  openArtifactWay: string;
}

export interface FaqItem {
  q: string;
  a: string;
}

export interface CompetitorComparison {
  slug: string;
  name: string;
  shortName: string;
  category: 'AI Workspace' | 'Office Suite' | 'Knowledge Base';
  tagline: string;
  seoTitle: string;
  seoDescription: string;
  heroHeadline: string;
  heroSubtitle: string;
  verdictSummary: string;
  chooseOpenArtifact: string[];
  chooseCompetitor: string[];
  deepDives: DeepDivePoint[];
  categories: ComparisonCategory[];
  workflowTitle: string;
  workflowSubtitle: string;
  workflowSteps: WorkflowStep[];
  migrationTitle: string;
  migrationSteps: { title: string; body: string }[];
  faqs: FaqItem[];
}

export interface MasterMatrixRow {
  capability: string;
  openArtifact: string;
  claudeProjects: string;
  googleWorkspace: string;
  microsoft365: string;
  notion: string;
  chatgptCanvas: string;
}

export const MASTER_MATRIX_ROWS: MasterMatrixRow[] = [
  {
    capability: 'Works with any LLM (Claude, ChatGPT, Gemini, Codex, Cursor)',
    openArtifact: 'Yes (MCP + CLI)',
    claudeProjects: 'Claude only',
    googleWorkspace: 'Gemini only',
    microsoft365: 'Copilot only',
    notion: 'Notion AI only',
    chatgptCanvas: 'ChatGPT only',
  },
  {
    capability: 'Native Docs, Decks, Dashboards, Spreadsheets & PDFs',
    openArtifact: 'All 5 + HTML/MD',
    claudeProjects: 'Chat artifacts only',
    googleWorkspace: 'Docs/Sheets/Slides (no live BI)',
    microsoft365: 'Word/Excel/PPT (+ Power BI)',
    notion: 'Docs & DBs only',
    chatgptCanvas: 'Text/Code pane only',
  },
  {
    capability: 'Real-time team editing & anchored comments',
    openArtifact: 'Yes, click anywhere',
    claudeProjects: 'No',
    googleWorkspace: 'Yes',
    microsoft365: 'Yes',
    notion: 'Yes',
    chatgptCanvas: 'No',
  },
  {
    capability: 'AI reads anchored comments & proposes suggestions',
    openArtifact: 'Native MCP loop',
    claudeProjects: 'Manual re-prompting',
    googleWorkspace: 'No (manual copy)',
    microsoft365: 'No (manual copy)',
    notion: 'Limited (Notion AI)',
    chatgptCanvas: 'Single-user chat',
  },
  {
    capability: 'Folder & Teamspace sharing with external guests',
    openArtifact: 'Email, domain & link',
    claudeProjects: 'Org-only / no folders',
    googleWorkspace: 'Yes (Drive)',
    microsoft365: 'SharePoint / Entra',
    notion: 'Per-guest limits',
    chatgptCanvas: 'Read-only link',
  },
  {
    capability: 'Auto-expiring share links by default',
    openArtifact: 'Yes (7d public / 90d)',
    claudeProjects: 'No',
    googleWorkspace: 'Enterprise add-on',
    microsoft365: 'Admin policy only',
    notion: 'Paid tiers only',
    chatgptCanvas: 'No',
  },
  {
    capability: 'Self-hostable (single Docker container)',
    openArtifact: 'Yes (Fair-code)',
    claudeProjects: 'No',
    googleWorkspace: 'No',
    microsoft365: 'No (Cloud-only)',
    notion: 'No',
    chatgptCanvas: 'No',
  },
  {
    capability: 'Standard exports (.docx, .pptx, PDF, MD, HTML)',
    openArtifact: 'Yes, zero lock-in',
    claudeProjects: 'Copy / download code',
    googleWorkspace: 'Yes',
    microsoft365: 'Yes (native)',
    notion: 'PDF / MD (no .pptx)',
    chatgptCanvas: 'Copy / download',
  },
  {
    capability: 'Pricing',
    openArtifact: 'Free Cloud & Self-host',
    claudeProjects: '$20–$30+/user/mo',
    googleWorkspace: '$7–$22+/user/mo',
    microsoft365: '$6–$36+ & $30 Copilot',
    notion: '$10–$20+/user/mo',
    chatgptCanvas: '$20–$30+/user/mo',
  },
];

export const COMPARISONS: CompetitorComparison[] = [
  // =========================================================================
  // 1. CLAUDE PROJECTS & ARTIFACTS
  // =========================================================================
  {
    slug: 'claude-projects',
    name: 'Claude Projects',
    shortName: 'Claude Projects',
    category: 'AI Workspace',
    tagline: 'Escape single-LLM chat silos. Turn Claude drafts into live, multiplayer team artifacts.',
    seoTitle: 'Open Artifact vs Claude Projects & Artifacts (2026 Comparison)',
    seoDescription:
      'Exhaustive comparison of Open Artifact vs Claude Projects & Artifacts: multi-LLM MCP support, live multiplayer editing, anchored comment-to-AI loops, folder sharing, and self-hosting.',
    heroHeadline: 'Open Artifact vs Claude Projects',
    heroSubtitle:
      'Claude Projects is great for organizing prompts and knowledge files inside Anthropic’s chat. Open Artifact is the shared workspace where outputs from Claude — and any other LLM — become live docs, decks, dashboards, and spreadsheets your whole team can edit and review.',
    verdictSummary:
      'Use Claude (or Claude Code) as one of your engines, and Open Artifact as the durable, multiplayer surface where drafts actually get reviewed, approved, and shared.',
    chooseOpenArtifact: [
      'You want teammates and clients to edit live and click anywhere to comment without needing a Claude seat.',
      'Your team uses multiple models (Claude, ChatGPT, Gemini, Codex, Cursor) and wants one shared home for all outputs.',
      'You need structured Docs, Decks, Spreadsheets, PDFs, and live data-connected Dashboards in folders and Teamspaces.',
      'You want external sharing by email, company domain, or auto-expiring links — or full self-hosting on your own server.',
    ],
    chooseCompetitor: [
      'You primarily need a private prompt-engineering workspace with static reference files attached to a Claude chat.',
      'You work solo inside Claude.ai and never need teammates to co-edit, comment on, or export deliverables.',
      'You want Anthropic’s built-in chat memory and project instructions without setting up any external tool.',
    ],
    deepDives: [
      {
        eyebrow: 'Model independence',
        title: 'Keep Claude — and bring ChatGPT, Gemini, Codex & Cursor too',
        body: 'Claude Projects locks every artifact inside Anthropic’s UI. Open Artifact connects over standard MCP and CLI so Claude can draft a spec, Codex can update the architecture diagram, and ChatGPT can polish the executive summary on the exact same live document.',
      },
      {
        eyebrow: 'Multiplayer review loop',
        title: 'Anchored comments that feed straight back to your AI',
        body: 'In Claude Artifacts, iterating means describing changes in a chat box while nobody else can highlight a paragraph or slide element. In Open Artifact, your whole team edits live, leaves anchored comments on exact blocks, slides, or charts, and your agent reads those threads to propose reviewable suggestions.',
      },
      {
        eyebrow: 'Real deliverables, not chat previews',
        title: 'Docs, Decks, Spreadsheets, Dashboards, PDFs & sandboxed HTML',
        body: 'Claude Artifacts renders single-file React/HTML previews tied to a chat thread. Open Artifact gives you first-class collaborative Docs, multi-sheet Spreadsheets with formulas, branded Slide Decks, auto-refreshing Dashboards, PDF annotation, and sandboxed HTML — all exportable to .docx, .pptx, PDF, and Markdown.',
      },
      {
        eyebrow: 'Sharing & governance',
        title: 'Teamspaces, folder sharing & auto-expiring links',
        body: 'Claude Projects only shares within a paid Claude Team/Enterprise org and cannot share a folder with external clients. Open Artifact lets you organize work in Teamspaces, share an entire folder by email or domain, gate public links by email verification, and auto-expire links after 7 or 90 days.',
      },
    ],
    categories: [
      {
        title: 'AI & Agent Workflow',
        rows: [
          {
            feature: 'Supported LLMs & agents',
            openArtifact: { level: 'yes', note: 'Any LLM via MCP or CLI (Claude, ChatGPT, Gemini, Codex, Cursor, local)' },
            competitor: { level: 'no', note: 'Claude models only inside Claude.ai' },
          },
          {
            feature: 'Claude Code & terminal agent publishing',
            openArtifact: { level: 'yes', note: 'Bundled plugin + CLI publishes directly into folders & Teamspaces' },
            competitor: { level: 'no', note: 'Manual upload of files into Claude.ai web UI' },
          },
          {
            feature: 'AI reads anchored human comments',
            openArtifact: { level: 'yes', note: 'Agents fetch open comment threads with exact block/element context' },
            competitor: { level: 'no', note: 'No anchored commenting system on artifacts' },
          },
          {
            feature: 'Reviewable AI suggestions (not silent overwrites)',
            openArtifact: { level: 'yes', note: 'Suggest mode by default; humans accept or reject per change' },
            competitor: { level: 'no', note: 'Regenerates the entire artifact in chat' },
          },
        ],
      },
      {
        title: 'Artifact Types & Authoring',
        rows: [
          {
            feature: 'Collaborative rich Docs (Mermaid, KaTeX, tables, embeds)',
            openArtifact: { level: 'yes', note: 'Native live editor with slash commands, diagrams & nested sub-pages' },
            competitor: { level: 'partial', note: 'Static Markdown/text preview; no direct WYSIWYG co-editing' },
          },
          {
            feature: 'Presentation Decks (.pptx import/export)',
            openArtifact: { level: 'yes', note: 'Native slide deck editor, brand themes, present mode & .pptx export' },
            competitor: { level: 'partial', note: 'Can generate HTML/SVG slides; no native deck editor or .pptx sync' },
          },
          {
            feature: 'Spreadsheets with Excel formulas (VLOOKUP/XLOOKUP)',
            openArtifact: { level: 'yes', note: 'Multi-sheet live spreadsheet with formula autocomplete & CSV/XLSX' },
            competitor: { level: 'no', note: 'No live spreadsheet editor' },
          },
          {
            feature: 'Live Data Dashboards (auto-refresh)',
            openArtifact: { level: 'yes', note: 'Scheduled & on-demand dataset refresh with interactive charts & filters' },
            competitor: { level: 'partial', note: 'Static React/chart code with hardcoded data snapshots' },
          },
          {
            feature: 'PDF upload & visual area/text commenting',
            openArtifact: { level: 'yes', note: 'Upload PDFs into folders, highlight text or draw boxes to comment' },
            competitor: { level: 'no', note: 'PDFs are only read-only prompt context attachments' },
          },
          {
            feature: 'Sandboxed HTML & interactive prototypes',
            openArtifact: { level: 'yes', note: 'Isolated iframe sandbox + click-anywhere comments' },
            competitor: { level: 'yes', note: 'Interactive React/HTML preview in side panel' },
          },
        ],
      },
      {
        title: 'Collaboration & Sharing',
        rows: [
          {
            feature: 'Real-time multiplayer editing',
            openArtifact: { level: 'yes', note: 'CRDT-backed live co-editing across humans and agents' },
            competitor: { level: 'no', note: 'Single-user chat session only' },
          },
          {
            feature: 'Nested folders & Teamspaces',
            openArtifact: { level: 'yes', note: 'Personal folders + org Teamspaces with drag-and-drop & folder index' },
            competitor: { level: 'partial', note: 'Flat list of Projects and chat threads' },
          },
          {
            feature: 'External client & domain sharing',
            openArtifact: { level: 'yes', note: 'Share single artifacts or entire folders by email, domain, or link' },
            competitor: { level: 'no', note: 'Shared projects are restricted to paid org members; public links are read-only' },
          },
          {
            feature: 'Auto-expiring links & email verification gates',
            openArtifact: { level: 'yes', note: '7-day public / 90-day private defaults + optional reader email verification' },
            competitor: { level: 'no', note: 'Published artifact links stay open until manually unpublished' },
          },
        ],
      },
      {
        title: 'Hosting, Security & Pricing',
        rows: [
          {
            feature: 'Self-hosting & data ownership',
            openArtifact: { level: 'yes', note: 'Single Docker container + SQLite; fair-code source on GitHub' },
            competitor: { level: 'no', note: 'Closed-source, Anthropic cloud only' },
          },
          {
            feature: 'Standard office exports (.docx, .pptx, PDF)',
            openArtifact: { level: 'yes', note: 'One-click Word, PowerPoint, PDF, Markdown, HTML, CSV' },
            competitor: { level: 'no', note: 'Copy text or download raw code file' },
          },
          {
            feature: 'Pricing for reviewers & teammates',
            openArtifact: { level: 'yes', note: 'Free Cloud & free Self-host; guests never pay' },
            competitor: { level: 'no', note: 'Requires $20–$30+/user/mo Claude Pro/Team seats' },
          },
        ],
      },
    ],
    workflowTitle: 'Shipping a product spec with Claude',
    workflowSubtitle: 'Same LLM, completely different review experience.',
    workflowSteps: [
      {
        step: '01 · First draft',
        competitorWay: 'Claude writes a spec inside a chat artifact. You copy-paste it into Google Docs or Notion and re-fix broken tables and Mermaid diagrams.',
        openArtifactWay: 'Claude publishes the live doc directly into your Teamspace folder over MCP — tables, callouts, and diagrams intact.',
      },
      {
        step: '02 · Team review',
        competitorWay: 'Teammates leave feedback in Slack or a separate doc. You manually summarize their comments back into Claude.',
        openArtifactWay: 'Teammates edit live and leave anchored comments directly on paragraphs. Your Claude session reads every open thread in one tool call.',
      },
      {
        step: '03 · Client delivery',
        competitorWay: 'Export a static PDF and email attachments back and forth as versions pile up.',
        openArtifactWay: 'Share the folder link with your client (auto-expiring, email-verified) or export a clean .docx / PDF in one click.',
      },
    ],
    migrationTitle: 'Use Claude Projects and Open Artifact together in 30 seconds',
    migrationSteps: [
      {
        title: 'Add the Open Artifact MCP connector to Claude',
        body: 'In Claude.ai Settings → Connectors, paste https://open-artifact.com/mcp and sign in with OAuth. Zero terminal setup.',
      },
      {
        title: 'Keep your Claude Project instructions',
        body: 'Add one line to your Project instructions: “Publish final specs, decks, and dashboards to Open Artifact in the relevant Teamspace folder.”',
      },
      {
        title: 'Review in Open Artifact, iterate from Claude',
        body: 'When your team leaves comments, just tell Claude: “Read the open comments on this doc and propose revisions.”',
      },
    ],
    faqs: [
      {
        q: 'Do I have to stop using Claude to use Open Artifact?',
        a: 'Not at all. Open Artifact is built to supercharge Claude, Claude Code, ChatGPT, Gemini, Codex, and Cursor. Connect Claude over MCP in 30 seconds and keep using it as your drafting engine.',
      },
      {
        q: 'Can people without a Claude subscription review my docs?',
        a: 'Yes. Anyone you share an artifact or folder with can read, comment, or edit directly in Open Artifact without needing any AI subscription.',
      },
      {
        q: 'How is this different from sharing a public Claude Artifact link?',
        a: 'A public Claude Artifact link is a static, read-only snapshot with no commenting, no multiplayer editing, no folder structure, no access expiry, and no way for Claude to read feedback from it.',
      },
      {
        q: 'Can we self-host Open Artifact so sensitive Claude outputs stay on our servers?',
        a: 'Yes. Run the entire stack in one Docker container with SQLite and nightly backups, then point your MCP connector to your own domain.',
      },
    ],
  },

  // =========================================================================
  // 2. GOOGLE WORKSPACE (DOCS, SHEETS, SLIDES, DRIVE)
  // =========================================================================
  {
    slug: 'google-workspace',
    name: 'Google Workspace',
    shortName: 'Google Workspace',
    category: 'Office Suite',
    tagline: 'Built from day one for humans + any AI agent — not a 2006 office suite with Gemini bolted on.',
    seoTitle: 'Open Artifact vs Google Workspace (Docs, Sheets, Slides, Drive)',
    seoDescription:
      'Compare Open Artifact vs Google Workspace: open MCP integration for any LLM, comment-to-AI suggestion loops, live data dashboards, auto-expiring links, and self-hosting vs Google lock-in.',
    heroHeadline: 'Open Artifact vs Google Workspace',
    heroSubtitle:
      'Google Docs, Sheets, and Slides defined browser collaboration for human teams. Open Artifact brings that same multiplayer speed to the AI-agent era — with native MCP publishing for any LLM, live dashboards, auto-expiring links, and single-container self-hosting.',
    verdictSummary:
      'Keep Gmail and Google Calendar. Use Open Artifact wherever AI agents and humans collaborate on specs, decks, dashboards, spreadsheets, and client deliverables.',
    chooseOpenArtifact: [
      'You want Claude, ChatGPT, Gemini, Codex, or Cursor to publish and revise live docs, decks, and dashboards natively over MCP.',
      'You want AI agents to read anchored team comments and propose reviewable suggestions — without copy-pasting from Google Docs.',
      'You need live auto-refreshing Dashboards, Mermaid flowcharts, KaTeX math, and sandboxed HTML alongside Docs, Sheets, Slides, and PDFs.',
      'You want private-by-default links that auto-expire, zero Google per-seat fees for collaborators, or full self-hosting on your own infrastructure.',
    ],
    chooseCompetitor: [
      'You need an all-in-one email (Gmail), calendar, video conferencing (Meet), and enterprise MDM suite.',
      'Your finance or operations team relies on complex Google Apps Script automations or heavy Looker Studio / BigQuery enterprise connectors.',
      'Your organization requires strict Google Workspace compliance certifications already signed with Google Cloud.',
    ],
    deepDives: [
      {
        eyebrow: 'AI-native, not AI-bolted-on',
        title: 'Any LLM via MCP vs Gemini-only sidebar',
        body: 'Google Workspace restricts native AI features to Google Gemini and charges extra for higher tiers. Open Artifact treats every LLM as a first-class collaborator over open MCP and CLI — so engineers in Claude Code or Codex and PMs in ChatGPT all publish directly to the same workspace.',
      },
      {
        eyebrow: 'Zero copy-paste tax',
        title: 'Markdown, Mermaid, code blocks & live dashboards that actually work',
        body: 'Pasting AI output into Google Docs breaks code blocks, mangles Markdown tables, and cannot render Mermaid diagrams or interactive charts. Open Artifact renders rich Markdown, Mermaid flowcharts, KaTeX equations, live data-connected Dashboards, and sandboxed HTML natively.',
      },
      {
        eyebrow: 'Privacy & link hygiene',
        title: 'Auto-expiring links & self-hosting out of the box',
        body: 'In Google Drive, “Anyone with the link” stays open forever unless you pay for Enterprise and configure custom expiry every time. Open Artifact expires public links in 7 days and shared links in 90 days by default, supports email-verified reader gates, and runs in one Docker container on your own server.',
      },
      {
        eyebrow: 'Interoperable, never trapped',
        title: 'Import and export .docx, .pptx, .xlsx, CSV & PDF cleanly',
        body: 'Need to send a Word file to legal or a PowerPoint deck to a board member? Open Artifact imports and exports standard .docx, .pptx, PDF, CSV, and Markdown cleanly so you never get stuck in a proprietary format.',
      },
    ],
    categories: [
      {
        title: 'AI & Agent Workflow',
        rows: [
          {
            feature: 'Bring your own LLM (Claude, ChatGPT, Gemini, Codex, Cursor)',
            openArtifact: { level: 'yes', note: 'Open MCP server + CLI works with every major model and coding agent' },
            competitor: { level: 'no', note: 'Built-in AI is Gemini only; third-party agents require complex OAuth/Drive API scripts' },
          },
          {
            feature: 'Publish directly from terminal / coding agents',
            openArtifact: { level: 'yes', note: '1-call publish from Claude Code, Codex, Cursor, or CLI into exact folders' },
            competitor: { level: 'no', note: 'No native CLI or MCP publishing' },
          },
          {
            feature: 'Agent reads comment threads & submits suggestions',
            openArtifact: { level: 'yes', note: 'Native suggest-only mode for AI agents; humans accept/reject diffs' },
            competitor: { level: 'no', note: 'Gemini sidebar does not run an autonomous comment-to-suggestion loop' },
          },
        ],
      },
      {
        title: 'Artifact Types & Authoring',
        rows: [
          {
            feature: 'Live collaborative Docs',
            openArtifact: { level: 'yes', note: 'Real-time CRDT editor, slash menu, nested pages, Mermaid & KaTeX' },
            competitor: { level: 'yes', note: 'Google Docs (no native Mermaid diagrams or syntax-highlighted code blocks)' },
          },
          {
            feature: 'Spreadsheets with VLOOKUP / XLOOKUP / formulas',
            openArtifact: { level: 'yes', note: 'Multi-sheet live grid with formula engine, autocomplete & CSV/XLSX' },
            competitor: { level: 'yes', note: 'Google Sheets (deeper Apps Script & pivot ecosystem)' },
          },
          {
            feature: 'Slide Decks (.pptx import/export)',
            openArtifact: { level: 'yes', note: 'AI-composable Decks, brand kits, presenter mode & .pptx export' },
            competitor: { level: 'yes', note: 'Google Slides' },
          },
          {
            feature: 'Live Data Dashboards (scheduled + on-demand refresh)',
            openArtifact: { level: 'yes', note: 'Built-in interactive dashboards with charts, maps, KPIs & auto-refresh' },
            competitor: { level: 'no', note: 'Requires separate Looker Studio setup' },
          },
          {
            feature: 'PDF upload & anchored visual commenting',
            openArtifact: { level: 'yes', note: 'Drag PDF into any folder, highlight text or draw areas to comment' },
            competitor: { level: 'partial', note: 'Basic Drive preview comments' },
          },
          {
            feature: 'Interactive sandboxed HTML artifacts',
            openArtifact: { level: 'yes', note: 'Render live HTML prototypes safely with element-level comments' },
            competitor: { level: 'no', note: 'Drive displays raw HTML text or forces download' },
          },
        ],
      },
      {
        title: 'Collaboration, Security & Sharing',
        rows: [
          {
            feature: 'Teamspaces & nested folder sharing',
            openArtifact: { level: 'yes', note: 'Personal folders + org Teamspaces + external folder sharing with 1 link' },
            competitor: { level: 'yes', note: 'My Drive + Shared Drives (Shared Drives require Business Standard+)' },
          },
          {
            feature: 'Default link expiration',
            openArtifact: { level: 'yes', note: 'Automatic 7-day public / 90-day shared expiry on all tiers' },
            competitor: { level: 'partial', note: 'Manual expiry only on paid Business/Enterprise tiers' },
          },
          {
            feature: 'Email-verified reader gate (without forcing account signup)',
            openArtifact: { level: 'yes', note: 'Require email verification or domain match to view sensitive links' },
            competitor: { level: 'no', note: 'Requires a Google account or fully open public link' },
          },
          {
            feature: 'Self-hosting & zero third-party tracking',
            openArtifact: { level: 'yes', note: 'Single Docker container, SQLite, zero telemetry/ad SDKs' },
            competitor: { level: 'no', note: 'Google Cloud hosted only' },
          },
          {
            feature: 'Pricing',
            openArtifact: { level: 'yes', note: 'Free Cloud & Free Self-host' },
            competitor: { level: 'partial', note: '$7–$22+/user/month per seat' },
          },
        ],
      },
    ],
    workflowTitle: 'Turning an AI research brief into a client-ready package',
    workflowSubtitle: 'No broken formatting, no endless Drive permission requests.',
    workflowSteps: [
      {
        step: '01 · Draft & visualize',
        competitorWay: 'Copy Markdown from ChatGPT/Claude into Google Docs, manually rebuild tables, screenshot Mermaid diagrams, and build charts in a separate Sheet.',
        openArtifactWay: 'Your agent publishes a formatted Doc (with native Mermaid) and a live Dashboard directly into one client folder via MCP.',
      },
      {
        step: '02 · Internal review',
        competitorWay: 'Team comments pile up in Google Docs. Someone manually copies each comment back into an LLM to draft fixes.',
        openArtifactWay: 'Team comments directly on exact blocks and charts; your AI agent reads the threads and proposes clean suggestions.',
      },
      {
        step: '03 · Share externally',
        competitorWay: 'Clients hit “Request access” because they don’t use a Google account, or you flip on “Anyone with the link” and forget to turn it off.',
        openArtifactWay: 'Share the folder with their email or domain (no Google account needed) with automatic expiry.',
      },
    ],
    migrationTitle: 'Keep Gmail & Calendar — move your AI deliverables in 2 minutes',
    migrationSteps: [
      {
        title: 'Import existing .docx, .pptx, PDFs & Markdown',
        body: 'Drag and drop existing Word/Google Docs (.docx), PowerPoint decks, or PDFs directly into any sidebar folder.',
      },
      {
        title: 'Connect your team’s LLMs over MCP',
        body: 'Every teammate connects whichever AI they prefer (Claude, ChatGPT, Gemini, Codex, Cursor) to the same Teamspace.',
      },
      {
        title: 'Export back anytime',
        body: 'Need to hand a file to a traditional vendor? Export .docx, .pptx, PDF, or CSV in one click with zero lock-in.',
      },
    ],
    faqs: [
      {
        q: 'Can Open Artifact replace Google Drive completely?',
        a: 'For Docs, Spreadsheets, Decks, Dashboards, PDFs, and AI-generated deliverables, yes. For raw media storage (large videos/RAW photos) or email/calendar, pair Open Artifact with your existing email and object storage.',
      },
      {
        q: 'Do external clients need a Google account to open my shared folder?',
        a: 'No. Recipients verify their work email with a quick 6-digit code — no Google account or password required.',
      },
      {
        q: 'Does Open Artifact support .docx and .pptx export?',
        a: 'Yes. Docs export cleanly to Word (.docx), PDF, and Markdown; Decks export to PowerPoint (.pptx) and PDF; Dashboards export to JSON and CSV.',
      },
      {
        q: 'Can we run Open Artifact inside our own VPC instead of Google’s cloud?',
        a: 'Yes. A single Docker container gives you full data sovereignty with automated SQLite backups and domain-allowlist signups.',
      },
    ],
  },

  // =========================================================================
  // 3. MICROSOFT 365 (WORD, EXCEL, POWERPOINT, SHAREPOINT & COPILOT)
  // =========================================================================
  {
    slug: 'microsoft-365',
    name: 'Microsoft 365',
    shortName: 'Microsoft 365',
    category: 'Office Suite',
    tagline: 'Skip the $30/seat Copilot tax and SharePoint friction. Ship live AI deliverables in seconds.',
    seoTitle: 'Open Artifact vs Microsoft 365 & Copilot (Word, Excel, PowerPoint, SharePoint)',
    seoDescription:
      'Detailed comparison of Open Artifact vs Microsoft 365 & Copilot: open multi-LLM MCP support, zero Copilot seat tax, instant browser collaboration, live dashboards, and single-container self-hosting.',
    heroHeadline: 'Open Artifact vs Microsoft 365',
    heroSubtitle:
      'Microsoft 365 + Copilot locks teams into high per-seat enterprise licensing, heavyweight SharePoint permissions, and Microsoft-only AI. Open Artifact gives modern teams fast, browser-native Docs, Decks, Spreadsheets, Dashboards, and PDFs that work with any LLM.',
    verdictSummary:
      'Use Microsoft 365 when you need legacy desktop VBA/Excel macros or Exchange mail. Use Open Artifact for fast AI-assisted specs, client decks, live dashboards, and frictionless external collaboration.',
    chooseOpenArtifact: [
      'You don’t want to pay $30/user/month for Microsoft Copilot on top of M365 just to get AI in your documents.',
      'Your engineers and operators use Claude, ChatGPT, Codex, Gemini, or Cursor and want them publishing directly to shared folders.',
      'You want fast browser-native collaboration without SharePoint sync errors, OneDrive version conflicts, or Entra guest account headaches.',
      'You want built-in live Dashboards without buying Power BI licenses, plus optional single-container self-hosting.',
    ],
    chooseCompetitor: [
      'Your finance team depends on desktop Excel VBA macros, Power Query, or 500k-row legacy financial models.',
      'Your enterprise already standardizes on Exchange, Teams, Intune, and Purview DLP across thousands of seats.',
      'You need desktop-native offline Word/PowerPoint authoring with complex corporate COM add-ins.',
    ],
    deepDives: [
      {
        eyebrow: 'No Copilot lock-in',
        title: 'Use any frontier LLM instead of a $30/user Copilot add-on',
        body: 'Microsoft 365 Copilot costs $30/user/month on top of an eligible M365 plan and only runs Microsoft’s hosted Copilot stack. Open Artifact works with whatever LLM or coding agent your team already pays for — over open MCP and CLI — at zero extra AI markup.',
      },
      {
        eyebrow: 'Zero SharePoint friction',
        title: 'Instant Teamspaces & clean external folder sharing',
        body: 'Sharing a SharePoint folder with an external client often triggers Entra B2B guest provisioning, broken OneDrive links, or “You need permission” loops. Open Artifact lets you share any Teamspace folder or doc by email, domain, or auto-expiring link in two clicks.',
      },
      {
        eyebrow: 'All 5 artifact types in one lightweight app',
        title: 'Docs, Decks, Spreadsheets, Dashboards & PDFs — no Power BI required',
        body: 'In the Microsoft ecosystem, documents live in Word, slides in PowerPoint, spreadsheets in Excel, and dashboards in Power BI — each with separate sharing rules and licenses. Open Artifact puts all five (plus interactive HTML and Mermaid diagrams) in one unified sidebar.',
      },
      {
        eyebrow: 'Full .docx & .pptx compatibility',
        title: 'Hand off standard Office files whenever stakeholders ask',
        body: 'Switching workflows shouldn’t break clients who still live in Word or PowerPoint. Import existing .docx and .pptx files into Open Artifact, collaborate with your AI and team, and export crisp .docx, .pptx, or PDF deliverables anytime.',
      },
    ],
    categories: [
      {
        title: 'AI & Agent Workflow',
        rows: [
          {
            feature: 'LLM choice',
            openArtifact: { level: 'yes', note: 'Any LLM via MCP/CLI (Claude, ChatGPT, Gemini, Codex, Cursor)' },
            competitor: { level: 'no', note: 'Microsoft Copilot only' },
          },
          {
            feature: 'AI add-on cost',
            openArtifact: { level: 'yes', note: '$0 platform AI markup — bring your own LLM subscription' },
            competitor: { level: 'no', note: '$30/user/month Copilot add-on on top of M365' },
          },
          {
            feature: 'Coding agent & terminal publishing (MCP / CLI)',
            openArtifact: { level: 'yes', note: 'Native MCP tools + CLI for docs, decks, dashboards & folders' },
            competitor: { level: 'no', note: 'No native MCP publishing into Word/PowerPoint/SharePoint' },
          },
          {
            feature: 'Comment-to-AI reviewable suggestions',
            openArtifact: { level: 'yes', note: 'Agents read anchored comments and submit reviewable suggestions' },
            competitor: { level: 'no', note: 'Copilot does not autonomously resolve comment threads as diffs' },
          },
        ],
      },
      {
        title: 'Artifact Types & Authoring',
        rows: [
          {
            feature: 'Documents (.docx import & export)',
            openArtifact: { level: 'yes', note: 'Browser-native live Docs with Mermaid, KaTeX, tables & .docx export' },
            competitor: { level: 'yes', note: 'Microsoft Word (heavier desktop formatting; no native Mermaid)' },
          },
          {
            feature: 'Spreadsheets (VLOOKUP, XLOOKUP, formulas)',
            openArtifact: { level: 'yes', note: 'Covers 90% of daily Excel workflows in browser with live co-editing' },
            competitor: { level: 'yes', note: 'Microsoft Excel (unmatched for VBA macros & massive desktop models)' },
          },
          {
            feature: 'Presentations (.pptx import & export)',
            openArtifact: { level: 'yes', note: 'Fast AI-composed Decks, brand themes & .pptx export' },
            competitor: { level: 'yes', note: 'Microsoft PowerPoint' },
          },
          {
            feature: 'Live Data Dashboards',
            openArtifact: { level: 'yes', note: 'Built-in interactive dashboards with scheduled & on-demand refresh' },
            competitor: { level: 'partial', note: 'Requires separate Power BI Pro/Fabric license' },
          },
          {
            feature: 'PDF commenting & HTML prototypes',
            openArtifact: { level: 'yes', note: 'Native PDF text/area comments + sandboxed interactive HTML' },
            competitor: { level: 'no', note: 'No interactive HTML hosting; PDF annotation requires separate tools' },
          },
        ],
      },
      {
        title: 'Collaboration, Security & Hosting',
        rows: [
          {
            feature: 'External client & folder sharing',
            openArtifact: { level: 'yes', note: 'Email, domain, or auto-expiring link — no Entra guest provisioning' },
            competitor: { level: 'partial', note: 'SharePoint external sharing frequently requires IT/Entra B2B config' },
          },
          {
            feature: 'Default expiring links',
            openArtifact: { level: 'yes', note: '7-day public / 90-day shared defaults built in' },
            competitor: { level: 'partial', note: 'Requires SharePoint admin tenant policy' },
          },
          {
            feature: 'Self-hosted VPC / on-prem option',
            openArtifact: { level: 'yes', note: 'Single Docker container + SQLite, deploys in minutes' },
            competitor: { level: 'no', note: 'Microsoft 365 & Copilot are cloud-only' },
          },
          {
            feature: 'Pricing',
            openArtifact: { level: 'yes', note: 'Free Cloud & Free Self-host' },
            competitor: { level: 'no', note: '$6–$36/user/mo M365 + $30/user/mo Copilot' },
          },
        ],
      },
    ],
    workflowTitle: 'Building a quarterly business review (QBR)',
    workflowSubtitle: 'One workspace instead of Word + Excel + PowerPoint + Power BI + SharePoint.',
    workflowSteps: [
      {
        step: '01 · Pull metrics & draft deck',
        competitorWay: 'Export CSVs into Excel, screenshot Power BI charts, paste into PowerPoint, upload to SharePoint, and email links.',
        openArtifactWay: 'Your agent updates a live auto-refreshing Dashboard and drafts the companion Deck and executive Doc in one Teamspace folder.',
      },
      {
        step: '02 · Stakeholder sign-off',
        competitorWay: 'Version drift across “QBR_v3_FINAL_edits.pptx” attachments and conflicting OneDrive desktop syncs.',
        openArtifactWay: 'Everyone comments on exact slides, metrics, and paragraphs in real time; your AI proposes edits as reviewable suggestions.',
      },
      {
        step: '03 · Board / client handoff',
        competitorWay: 'External board members get blocked by Entra MFA/guest errors.',
        openArtifactWay: 'Share the folder link with email verification — or export a clean .pptx / PDF pack in one click.',
      },
    ],
    migrationTitle: 'Coexist smoothly with Microsoft 365',
    migrationSteps: [
      {
        title: 'Import your existing .docx, .pptx & PDF templates',
        body: 'Bring existing specs, pitch decks, and PDFs straight into Open Artifact Teamspaces.',
      },
      {
        title: 'Connect your team’s AI tools over MCP',
        body: 'Give Claude, ChatGPT, Codex, or Cursor direct publishing access to your Teamspaces without waiting on IT Copilot procurement.',
      },
      {
        title: 'Export standard Office formats for external orgs',
        body: 'Export editable .docx and .pptx files whenever an enterprise partner requires Office attachments.',
      },
    ],
    faqs: [
      {
        q: 'Can Open Artifact open and export Microsoft Word (.docx) and PowerPoint (.pptx) files?',
        a: 'Yes. You can import .docx and .pptx files directly, collaborate live in the browser, and export back to clean .docx, .pptx, or PDF anytime.',
      },
      {
        q: 'Does Open Artifact spreadsheets replace Excel completely?',
        a: 'Open Artifact Spreadsheets targets the 90% of daily business spreadsheet work (multiple sheets, VLOOKUP/XLOOKUP, SUMIFS, formatting, live co-editing, CSV/XLSX). For heavy VBA macros or desktop Power Query models, keep Excel.',
      },
      {
        q: 'Can we self-host Open Artifact inside Azure or our own VPC?',
        a: 'Yes. Open Artifact ships as a single Docker container with SQLite and runs cleanly on Azure, AWS, GCP, Hetzner, or on-prem servers.',
      },
    ],
  },

  // =========================================================================
  // 4. NOTION
  // =========================================================================
  {
    slug: 'notion',
    name: 'Notion',
    shortName: 'Notion',
    category: 'Knowledge Base',
    tagline: 'Not just a wiki — live Docs, Decks, Dashboards, Spreadsheets & PDFs built for MCP agents.',
    seoTitle: 'Open Artifact vs Notion & Notion AI (2026 Comparison)',
    seoDescription:
      'Compare Open Artifact vs Notion: multi-LLM MCP publishing, native Decks, Dashboards, Spreadsheets & PDF annotation, standard .docx/.pptx exports, and self-hosting.',
    heroHeadline: 'Open Artifact vs Notion',
    heroSubtitle:
      'Notion excels as a customizable internal wiki and database tool. Open Artifact is built specifically for human + AI agent deliverables — giving you live Docs, Decks, Spreadsheets, auto-refreshing Dashboards, and PDFs with zero vendor lock-in.',
    verdictSummary:
      'Use Notion if you want relational Kanban/CRM databases. Use Open Artifact when your team and AI agents ship client-ready docs, slide decks, live dashboards, spreadsheets, and annotated PDFs.',
    chooseOpenArtifact: [
      'You need real Slide Decks (.pptx), live Data Dashboards, formula Spreadsheets (VLOOKUP/XLOOKUP), and PDF commenting alongside Docs.',
      'You want any LLM (Claude, ChatGPT, Codex, Cursor, Gemini) to publish and revise via open MCP with reviewable suggestions.',
      'You need clean Word (.docx), PowerPoint (.pptx), and PDF exports for clients — not clunky Notion PDF dumps.',
      'You want full self-hosting, auto-expiring external links, and no per-seat or guest fees.',
    ],
    chooseCompetitor: [
      'You rely heavily on Notion relational databases, linked views, Kanban boards, and rollups as a lightweight CRM or project tracker.',
      'You already have a large company wiki and thousands of interconnected Notion database entries.',
    ],
    deepDives: [
      {
        eyebrow: 'Beyond wiki pages',
        title: 'Docs + Decks + Dashboards + Spreadsheets + PDFs in one place',
        body: 'Notion only gives you block-based pages and databases — you still need Google Slides for decks, Excel for financial models, Looker for dashboards, and Acrobat for PDF reviews. Open Artifact unifies all five artifact types in one clean sidebar.',
      },
      {
        eyebrow: 'Built for AI agents, not just an AI add-on',
        title: 'Suggestions mode & comment-to-agent loops over MCP',
        body: 'Notion AI is an add-on tied to Notion’s billing, and external MCP integrations into Notion often overwrite blocks blindly. Open Artifact’s MCP server is purpose-built for agents: agents read anchored comments and submit reviewable suggestions so humans stay in control.',
      },
      {
        eyebrow: 'Client-ready exports & sharing',
        title: 'Real .docx / .pptx exports & auto-expiring folder links',
        body: 'Exporting a Notion page to a client-ready Word doc or PowerPoint deck is notoriously painful. Open Artifact exports crisp .docx, .pptx, PDF, and Markdown, and lets you share entire folders externally with email verification and automatic link expiry.',
      },
      {
        eyebrow: 'Own your knowledge',
        title: 'Self-hostable & fair-code — zero cloud lock-in',
        body: 'Notion is closed-source and cloud-only. Open Artifact runs in a single Docker container with SQLite so your company specs, financials, and AI drafts can live entirely on your own infrastructure.',
      },
    ],
    categories: [
      {
        title: 'AI & Agent Workflow',
        rows: [
          {
            feature: 'Bring your own LLM over MCP & CLI',
            openArtifact: { level: 'yes', note: 'First-class MCP server + CLI for Docs, Decks, Dashboards & Folders' },
            competitor: { level: 'partial', note: 'Notion AI is proprietary add-on; third-party MCP is basic block CRUD' },
          },
          {
            feature: 'Reviewable AI suggestions (diff approval)',
            openArtifact: { level: 'yes', note: 'Agents default to Suggest mode; accept/reject each edit' },
            competitor: { level: 'no', note: 'API/MCP edits overwrite page blocks directly' },
          },
          {
            feature: 'Anchored comments across Docs, Decks, Dashboards & PDFs',
            openArtifact: { level: 'yes', note: 'Click any block, slide element, chart, or PDF region' },
            competitor: { level: 'partial', note: 'Block comments on wiki pages only' },
          },
        ],
      },
      {
        title: 'Artifact Types & Exports',
        rows: [
          {
            feature: 'Rich Docs (Mermaid, KaTeX, nested pages)',
            openArtifact: { level: 'yes', note: 'Fast TipTap/CRDT editor with native Mermaid & KaTeX' },
            competitor: { level: 'yes', note: 'Block-based wiki pages + relational databases' },
          },
          {
            feature: 'Slide Decks (.pptx export)',
            openArtifact: { level: 'yes', note: 'Native deck editor, brand kits & .pptx export' },
            competitor: { level: 'no', note: 'No native presentation deck editor or .pptx export' },
          },
          {
            feature: 'Live Data Dashboards',
            openArtifact: { level: 'yes', note: 'Interactive charts, maps & scheduled dataset refresh' },
            competitor: { level: 'partial', note: 'Basic database charts on paid plans' },
          },
          {
            feature: 'Formula Spreadsheets (VLOOKUP / XLOOKUP)',
            openArtifact: { level: 'yes', note: 'Multi-sheet spreadsheet grid with Excel formulas' },
            competitor: { level: 'no', note: 'Database tables only — no cell-based spreadsheet formulas' },
          },
          {
            feature: 'PDF upload & visual commenting',
            openArtifact: { level: 'yes', note: 'Native PDF viewer with text & box-selection comment threads' },
            competitor: { level: 'no', note: 'Embeds PDFs as read-only file attachments' },
          },
          {
            feature: 'Editable .docx & .pptx exports',
            openArtifact: { level: 'yes', note: 'Clean Word (.docx), PowerPoint (.pptx), PDF, MD, HTML' },
            competitor: { level: 'no', note: 'PDF, HTML, and Markdown export only' },
          },
        ],
      },
      {
        title: 'Security, Hosting & Pricing',
        rows: [
          {
            feature: 'Self-hosting',
            openArtifact: { level: 'yes', note: 'Single Docker container + SQLite; fair-code on GitHub' },
            competitor: { level: 'no', note: 'Closed-source cloud only' },
          },
          {
            feature: 'Default auto-expiring share links',
            openArtifact: { level: 'yes', note: '7d public / 90d shared defaults on all tiers' },
            competitor: { level: 'partial', note: 'Link expiration requires Plus/Business plans' },
          },
          {
            feature: 'Pricing',
            openArtifact: { level: 'yes', note: 'Free Cloud & Free Self-host' },
            competitor: { level: 'partial', note: '$10–$20+/user/mo + AI add-on on legacy tiers' },
          },
        ],
      },
    ],
    workflowTitle: 'Creating and sharing a client proposal',
    workflowSubtitle: 'Ship polished deliverables instead of raw wiki links.',
    workflowSteps: [
      {
        step: '01 · Draft proposal & pricing model',
        competitorWay: 'Write text in Notion, build the pricing calculator in Google Sheets, and build the pitch deck in PowerPoint.',
        openArtifactWay: 'Keep the proposal Doc, pricing Spreadsheet, and pitch Deck in one Teamspace folder — all drafted with your AI.',
      },
      {
        step: '02 · Review & refine',
        competitorWay: 'Juggle feedback across three different apps and paste Notion text back into ChatGPT/Claude.',
        openArtifactWay: 'Comments on every artifact feed directly back to your AI agent via MCP for clean suggestion-based revisions.',
      },
      {
        step: '03 · Deliver to client',
        competitorWay: 'Send a public Notion URL that looks like an internal wiki and stays public forever.',
        openArtifactWay: 'Share a clean, email-verified folder link with auto-expiry — or export .docx and .pptx files in one click.',
      },
    ],
    migrationTitle: 'Move deliverables from Notion in minutes',
    migrationSteps: [
      {
        title: 'Export Markdown from Notion',
        body: 'Export any Notion page or folder as Markdown and import it straight into Open Artifact.',
      },
      {
        title: 'Organize in Teamspaces & folders',
        body: 'Mirror your team structure with nested folders and domain auto-join for your company.',
      },
      {
        title: 'Connect your AI agents over MCP',
        body: 'Point Claude, ChatGPT, Codex, or Cursor to Open Artifact so new drafts land directly in the right folder.',
      },
    ],
    faqs: [
      {
        q: 'Does Open Artifact have relational Kanban databases like Notion?',
        a: 'No — Open Artifact intentionally focuses on high-craft deliverables (Docs, Decks, Dashboards, Spreadsheets, PDFs, HTML) rather than building a project tracker. Many teams keep Linear/Jira for tasks and use Open Artifact for specs, decks, and dashboards.',
      },
      {
        q: 'Can I import Markdown exported from Notion?',
        a: 'Yes. Open Artifact imports Markdown files directly with headings, tables, code blocks, and Mermaid diagrams preserved.',
      },
      {
        q: 'Is Open Artifact free to self-host?',
        a: 'Yes. The entire app runs in a single Docker container and is free to self-host under a fair-code license.',
      },
    ],
  },

  // =========================================================================
  // 5. CHATGPT CANVAS & PROJECTS
  // =========================================================================
  {
    slug: 'chatgpt-canvas',
    name: 'ChatGPT Canvas',
    shortName: 'ChatGPT Canvas',
    category: 'AI Workspace',
    tagline: 'Take ChatGPT drafts out of a solo chat pane into a real multiplayer team workspace.',
    seoTitle: 'Open Artifact vs ChatGPT Canvas & Projects (2026 Comparison)',
    seoDescription:
      'Compare Open Artifact vs ChatGPT Canvas & Projects: multi-LLM support, real-time multiplayer editing, anchored team comments, Decks, Dashboards, Spreadsheets, and self-hosting.',
    heroHeadline: 'Open Artifact vs ChatGPT Canvas',
    heroSubtitle:
      'ChatGPT Canvas is a handy side-by-side editor for one person talking to OpenAI. Open Artifact is where drafts from ChatGPT — plus Claude, Gemini, Codex, and Cursor — become collaborative team docs, decks, dashboards, and spreadsheets you can actually share.',
    verdictSummary:
      'Connect ChatGPT directly to Open Artifact over MCP so you get OpenAI’s drafting speed AND a real multiplayer workspace for your team and clients.',
    chooseOpenArtifact: [
      'You need teammates and external clients to co-edit and comment on drafts in real time.',
      'You use ChatGPT alongside Claude, Codex, Cursor, or Gemini and want one shared workspace for all of them.',
      'You need Slide Decks, live Data Dashboards, Spreadsheets, PDF annotation, and nested Teamspace folders.',
      'You want private-by-default sharing with auto-expiring links, Word/PowerPoint exports, or self-hosting.',
    ],
    chooseCompetitor: [
      'You are doing quick solo brainstorming or inline code tweaks inside ChatGPT and never need to share or co-edit the output.',
      'You want zero setup beyond your existing ChatGPT tab for personal notes.',
    ],
    deepDives: [
      {
        eyebrow: 'Multiplayer vs solo',
        title: 'Built for teams & clients, not just one person in a chat',
        body: 'ChatGPT Canvas is fundamentally a single-player editing pane tied to one chat thread. Open Artifact gives your entire team real-time co-editing, anchored comments, @mentions, notifications, and folder sharing — without forcing reviewers to buy ChatGPT seats.',
      },
      {
        eyebrow: 'Works WITH ChatGPT via MCP',
        title: 'Use ChatGPT as your drafting engine, not your file cabinet',
        body: 'Connect Open Artifact as a custom MCP connector in ChatGPT. Ask ChatGPT to draft a spec, deck, or dashboard — it publishes straight into your Teamspace folder, and later reads your team’s comments to suggest revisions.',
      },
      {
        eyebrow: 'Five real artifact types',
        title: 'Docs, Decks, Dashboards, Spreadsheets & PDFs',
        body: 'ChatGPT Canvas only edits plain text/Markdown or single code files. Open Artifact gives you rich Docs (with Mermaid & KaTeX), branded Decks (.pptx), formula Spreadsheets, auto-refreshing Dashboards, PDF annotation, and sandboxed HTML.',
      },
      {
        eyebrow: 'Enterprise-ready sharing & self-hosting',
        title: 'Folders, Teamspaces, expiring links & Docker self-hosting',
        body: 'Organize deliverables in nested Teamspace folders, share a whole folder with a client via email or domain with auto-expiring links, or self-host everything on your own server.',
      },
    ],
    categories: [
      {
        title: 'AI & Collaboration',
        rows: [
          {
            feature: 'Multi-LLM support (ChatGPT + Claude + Gemini + Codex)',
            openArtifact: { level: 'yes', note: 'Open MCP + CLI works with every assistant simultaneously' },
            competitor: { level: 'no', note: 'OpenAI models only' },
          },
          {
            feature: 'Real-time multiplayer editing & team comments',
            openArtifact: { level: 'yes', note: 'Live CRDT editing + anchored comments, @mentions & notifications' },
            competitor: { level: 'no', note: 'Single-user editing pane only' },
          },
          {
            feature: 'Reviewable AI suggestions',
            openArtifact: { level: 'yes', note: 'Agents propose changes as reviewable diffs' },
            competitor: { level: 'partial', note: 'Inline suggestions for the solo chat user only' },
          },
        ],
      },
      {
        title: 'Artifact Types & Sharing',
        rows: [
          {
            feature: 'Docs, Decks, Dashboards, Spreadsheets & PDFs',
            openArtifact: { level: 'yes', note: 'All 5 native types + sandboxed HTML & Markdown' },
            competitor: { level: 'no', note: 'Text/Markdown and code pane only' },
          },
          {
            feature: 'Teamspaces & nested folder sharing',
            openArtifact: { level: 'yes', note: 'Org Teamspaces + external email/domain/link folder sharing' },
            competitor: { level: 'no', note: 'Private chat folders only' },
          },
          {
            feature: 'Standard exports (.docx, .pptx, PDF, CSV)',
            openArtifact: { level: 'yes', note: 'One-click export to Word, PowerPoint, PDF, MD, HTML' },
            competitor: { level: 'partial', note: 'Copy/paste or basic file download' },
          },
          {
            feature: 'Self-hosting & data sovereignty',
            openArtifact: { level: 'yes', note: 'Single Docker container + SQLite' },
            competitor: { level: 'no', note: 'OpenAI cloud only' },
          },
        ],
      },
    ],
    workflowTitle: 'Moving from solo ChatGPT draft to approved team doc',
    workflowSubtitle: 'Keep ChatGPT in the loop after your team joins.',
    workflowSteps: [
      {
        step: '01 · Publish from ChatGPT',
        competitorWay: 'Draft in Canvas, then copy-paste into Word or Google Docs to share with your team.',
        openArtifactWay: 'Tell ChatGPT (connected via MCP): “Publish this to our Engineering Teamspace on Open Artifact.”',
      },
      {
        step: '02 · Gather team feedback',
        competitorWay: 'Feedback lives in another tool; ChatGPT has no idea what your teammates commented.',
        openArtifactWay: 'Teammates leave anchored comments directly on the doc; ChatGPT reads them in one MCP call.',
      },
      {
        step: '03 · Ship & archive',
        competitorWay: 'Canvas draft gets buried in your personal chat history.',
        openArtifactWay: 'Lives permanently in your Teamspace folder with version history, clean exports, and expiring client links.',
      },
    ],
    migrationTitle: 'Connect ChatGPT to Open Artifact in 30 seconds',
    migrationSteps: [
      {
        title: 'Add MCP connector in ChatGPT',
        body: 'Add https://open-artifact.com/mcp as a custom MCP connector in ChatGPT and authenticate with OAuth.',
      },
      {
        title: 'Publish any Canvas draft',
        body: 'Say “Create an Open Artifact doc from this” and get a shareable Teamspace link immediately.',
      },
      {
        title: 'Invite your team — no extra AI seats',
        body: 'Teammates can edit and comment for free even if they don’t use ChatGPT.',
      },
    ],
    faqs: [
      {
        q: 'Does Open Artifact work with ChatGPT Plus and Team?',
        a: 'Yes. Connect Open Artifact over MCP in ChatGPT, or use the Open Artifact CLI with Codex.',
      },
      {
        q: 'Can ChatGPT edit an existing Open Artifact doc after my team comments?',
        a: 'Yes. ChatGPT can read anchored comments and propose edits as reviewable suggestions without silently overwriting your team’s work.',
      },
      {
        q: 'Can my team use Claude and ChatGPT on the exact same document?',
        a: 'Yes — that’s one of Open Artifact’s core advantages. Every connected agent works on the same live source of truth.',
      },
    ],
  },

  // =========================================================================
  // 6. CONFLUENCE
  // =========================================================================
  {
    slug: 'confluence',
    name: 'Confluence',
    shortName: 'Confluence',
    category: 'Knowledge Base',
    tagline: 'Fast, AI-native docs, decks, and dashboards — without Atlassian bloat or deprecated Server licenses.',
    seoTitle: 'Open Artifact vs Confluence (2026 Comparison)',
    seoDescription:
      'Compare Open Artifact vs Confluence: open MCP agent publishing, Decks, Dashboards, Spreadsheets & PDFs, external client sharing, and lightweight single-container self-hosting.',
    heroHeadline: 'Open Artifact vs Confluence',
    heroSubtitle:
      'Confluence was built for legacy enterprise wikis and retired its self-hosted Server edition. Open Artifact gives engineering and product teams a fast, modern workspace for Docs, Decks, Dashboards, Spreadsheets, and PDFs — natively wired for AI agents and effortless to self-host.',
    verdictSummary:
      'Stay on Confluence if you are deeply locked into Jira Enterprise macros. Choose Open Artifact for fast AI-agent specs, executive decks, live dashboards, external client sharing, and simple Docker self-hosting.',
    chooseOpenArtifact: [
      'You want a lightweight, fast workspace where Claude Code, Codex, and Cursor publish specs and architecture docs over MCP.',
      'You want self-hosting without paying for Confluence Data Center ($40k+/year) — Open Artifact runs in one Docker container.',
      'You need Decks, live Dashboards, Spreadsheets, and PDF review alongside technical Docs.',
      'You frequently share folders and docs with external clients or partners without wrestling with Atlassian guest permissions.',
    ],
    chooseCompetitor: [
      'Your enterprise depends heavily on deep Jira Cloud bidirectional macros and Atlassian Marketplace plugins.',
      'You already manage thousands of legacy Confluence spaces with strict Atlassian Guard governance.',
    ],
    deepDives: [
      {
        eyebrow: 'Self-hosting that actually exists',
        title: 'One Docker container vs Confluence Data Center',
        body: 'Atlassian retired Confluence Server, pushing self-hosters onto expensive Data Center clusters. Open Artifact gives you true self-hosting in a single Docker container with SQLite and nightly backups — free to run on your own VPC.',
      },
      {
        eyebrow: 'Built for coding agents & engineering specs',
        title: 'Native MCP, Mermaid diagrams & reviewable AI suggestions',
        body: 'Engineering teams draft RFCs and service docs with Claude Code, Codex, and Cursor. Open Artifact lets agents publish directly into Teamspace folders with native Mermaid flowcharts, KaTeX, and code blocks, then iterate on anchored PR-style comments.',
      },
      {
        eyebrow: 'External sharing made effortless',
        title: 'Share folders with clients by email, domain, or expiring link',
        body: 'Confluence spaces are notorious for awkward external sharing. Open Artifact lets you share an individual Teamspace folder with external clients via email, domain, or email-verified expiring links in two clicks.',
      },
    ],
    categories: [
      {
        title: 'AI, Authoring & Artifact Types',
        rows: [
          {
            feature: 'Any LLM via MCP & CLI (Claude Code, Codex, Cursor)',
            openArtifact: { level: 'yes', note: 'Native MCP server & CLI built for agent publishing and revision loops' },
            competitor: { level: 'partial', note: 'Atlassian Rovo AI add-on; third-party agent publishing is clunky' },
          },
          {
            feature: 'Native Mermaid flowcharts & KaTeX math',
            openArtifact: { level: 'yes', note: 'Built-in clean rendering (code hidden in view/comment mode)' },
            competitor: { level: 'partial', note: 'Requires paid Marketplace diagram plugins' },
          },
          {
            feature: 'Docs + Decks + Dashboards + Spreadsheets + PDFs',
            openArtifact: { level: 'yes', note: 'All 5 native artifact types in one workspace' },
            competitor: { level: 'partial', note: 'Wiki pages + basic whiteboards/databases; no Decks or Spreadsheets' },
          },
        ],
      },
      {
        title: 'Sharing, Self-Hosting & Pricing',
        rows: [
          {
            feature: 'Self-hosting',
            openArtifact: { level: 'yes', note: 'Free single Docker container + SQLite' },
            competitor: { level: 'no', note: 'Server edition discontinued; Data Center starts at enterprise pricing' },
          },
          {
            feature: 'External folder sharing & auto-expiring links',
            openArtifact: { level: 'yes', note: 'Email, domain, or verified link with automatic expiry' },
            competitor: { level: 'partial', note: 'Guest accounts limited; no default auto-expiring links' },
          },
          {
            feature: 'Pricing',
            openArtifact: { level: 'yes', note: 'Free Cloud & Free Self-host' },
            competitor: { level: 'partial', note: '$5–$10+/user/mo Cloud; Rovo AI & Marketplace plugins extra' },
          },
        ],
      },
    ],
    workflowTitle: 'Publishing engineering RFCs & service docs',
    workflowSubtitle: 'Docs that stay in sync with your codebase and coding agents.',
    workflowSteps: [
      {
        step: '01 · Generate from codebase',
        competitorWay: 'Manually paste Markdown into Confluence, install a paid plugin for Mermaid diagrams, and fix broken formatting.',
        openArtifactWay: 'Claude Code or Codex publishes the RFC with native Mermaid diagrams straight into your Teamspace Services folder.',
      },
      {
        step: '02 · Architecture review',
        competitorWay: 'Slow page loads and disconnected inline comments.',
        openArtifactWay: 'Fast live editing and anchored comments; your coding agent reads comments and submits clean suggestions.',
      },
      {
        step: '03 · Share with partners',
        competitorWay: 'Export ugly PDFs or request IT to provision Atlassian guest accounts.',
        openArtifactWay: 'Share the folder with partner emails or domain with automatic link expiry.',
      },
    ],
    migrationTitle: 'Switch from Confluence in three steps',
    migrationSteps: [
      {
        title: 'Export spaces as Markdown or HTML',
        body: 'Import existing docs into nested Open Artifact Teamspace folders.',
      },
      {
        title: 'Enable org domain auto-join',
        body: 'Everyone at your company domain joins your Teamspaces automatically on sign-in.',
      },
      {
        title: 'Wire up your coding agents',
        body: 'Connect Claude Code, Codex, or Cursor over MCP so new architecture docs stay fresh automatically.',
      },
    ],
    faqs: [
      {
        q: 'Can we self-host Open Artifact as a Confluence Server replacement?',
        a: 'Yes. Open Artifact deploys in one Docker container with SQLite, automated backups, and invite-only or domain-allowlist signup.',
      },
      {
        q: 'Does Open Artifact support Mermaid diagrams without paid plugins?',
        a: 'Yes. Mermaid flowcharts, sequence diagrams, and architecture diagrams render natively out of the box.',
      },
      {
        q: 'Can we organize docs by team or project like Confluence Spaces?',
        a: 'Yes. Teamspaces give each org or project its own shared folder tree in the sidebar, with domain auto-join and granular roles.',
      },
    ],
  },
];

export function findComparison(slug: string): CompetitorComparison | null {
  return COMPARISONS.find((item) => item.slug === slug) ?? null;
}
