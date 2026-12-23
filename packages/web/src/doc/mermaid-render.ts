/**
 * Shared Mermaid renderer styled to match Open Artifact's active theme
 * (Linear, Pure Mono, Cupertino, Classic — in both light and dark modes).
 *
 * Mermaid's global `initialize()` + `render()` is not re-entrant across
 * concurrent diagrams with different configs, so renders are serialized
 * through a lightweight queue.
 */

import type { ThemeStyle } from '../theme.jsx';

export interface MermaidPalette {
  canvas: string;
  nodeBg: string;
  nodeBorder: string;
  nodeText: string;
  clusterBg: string;
  clusterBorder: string;
  clusterText: string;
  edge: string;
  edgeLabelBg: string;
  edgeLabelText: string;
  accent: string;
  accentSoft: string;
  noteBg: string;
  noteBorder: string;
  noteText: string;
  font: string;
  dark: boolean;
}

const FONT_STACK =
  "'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export function readMermaidThemeKey(): { mode: 'light' | 'dark'; style: ThemeStyle } {
  if (typeof document === 'undefined') return { mode: 'light', style: 'linear' };
  const mode = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  const raw = document.documentElement.dataset.style;
  const style: ThemeStyle =
    raw === 'linear' || raw === 'mono' || raw === 'cupertino' || raw === 'classic' ? raw : 'linear';
  return { mode, style };
}

export function mermaidPalette(mode: 'light' | 'dark', style: ThemeStyle): MermaidPalette {
  const accentLight: Record<ThemeStyle, { accent: string; soft: string }> = {
    linear: { accent: '#5e6ad2', soft: '#eef0fb' },
    mono: { accent: '#111318', soft: '#eff0f3' },
    cupertino: { accent: '#0071e3', soft: '#ebf4ff' },
    classic: { accent: '#3141f5', soft: '#eef0ff' },
  };
  const accentDark: Record<ThemeStyle, { accent: string; soft: string }> = {
    linear: { accent: '#7380ec', soft: '#1c2038' },
    mono: { accent: '#f2f4f8', soft: '#1f232d' },
    cupertino: { accent: '#2997ff', soft: '#11263c' },
    classic: { accent: '#7c88ff', soft: '#1e2340' },
  };

  if (mode === 'dark') {
    const a = accentDark[style];
    return {
      canvas: '#12141a',
      nodeBg: '#191c24',
      nodeBorder: '#2e3444',
      nodeText: '#f2f4f8',
      clusterBg: '#141720',
      clusterBorder: '#262b38',
      clusterText: '#9ba2b0',
      edge: '#6e7688',
      edgeLabelBg: '#12141a',
      edgeLabelText: '#9ba2b0',
      accent: a.accent,
      accentSoft: a.soft,
      noteBg: '#1c202b',
      noteBorder: '#2e3444',
      noteText: '#d6dbe6',
      font: FONT_STACK,
      dark: true,
    };
  }

  const a = accentLight[style];
  return {
    canvas: '#fafafa',
    nodeBg: '#ffffff',
    nodeBorder: '#d6dae2',
    nodeText: '#0f1115',
    clusterBg: '#f4f5f7',
    clusterBorder: '#dfe2e8',
    clusterText: '#525866',
    edge: '#7c8494',
    edgeLabelBg: '#fafafa',
    edgeLabelText: '#525866',
    accent: a.accent,
    accentSoft: a.soft,
    noteBg: '#f4f5f7',
    noteBorder: '#dfe2e8',
    noteText: '#374151',
    font: FONT_STACK,
    dark: false,
  };
}

export function buildMermaidConfig(mode: 'light' | 'dark', style: ThemeStyle) {
  const p = mermaidPalette(mode, style);
  return {
    startOnLoad: false,
    securityLevel: 'strict' as const,
    theme: 'base' as const,
    fontFamily: p.font,
    flowchart: {
      curve: 'basis' as const,
      padding: 18,
      nodeSpacing: 44,
      rankSpacing: 52,
      htmlLabels: true,
      useMaxWidth: true,
      wrappingWidth: 220,
    },
    sequence: {
      actorMargin: 56,
      boxMargin: 12,
      boxTextMargin: 8,
      noteMargin: 12,
      messageMargin: 36,
      mirrorActors: false,
      useMaxWidth: true,
    },
    er: {
      useMaxWidth: true,
    },
    state: {
      useMaxWidth: true,
    },
    themeVariables: {
      darkMode: p.dark,
      background: p.canvas,
      fontFamily: p.font,
      fontSize: '13.5px',
      primaryColor: p.nodeBg,
      primaryTextColor: p.nodeText,
      primaryBorderColor: p.nodeBorder,
      secondaryColor: p.accentSoft,
      secondaryTextColor: p.nodeText,
      secondaryBorderColor: p.accent,
      tertiaryColor: p.clusterBg,
      tertiaryTextColor: p.clusterText,
      tertiaryBorderColor: p.clusterBorder,
      lineColor: p.edge,
      textColor: p.nodeText,
      mainBkg: p.nodeBg,
      nodeBorder: p.nodeBorder,
      clusterBkg: p.clusterBg,
      clusterBorder: p.clusterBorder,
      defaultLinkColor: p.edge,
      titleColor: p.nodeText,
      edgeLabelBackground: p.edgeLabelBg,
      actorBkg: p.nodeBg,
      actorBorder: p.nodeBorder,
      actorTextColor: p.nodeText,
      actorLineColor: p.clusterBorder,
      signalColor: p.edge,
      signalTextColor: p.nodeText,
      labelBoxBkgColor: p.clusterBg,
      labelBoxBorderColor: p.clusterBorder,
      labelTextColor: p.clusterText,
      noteBkgColor: p.noteBg,
      noteBorderColor: p.noteBorder,
      noteTextColor: p.noteText,
      activationBkgColor: p.accentSoft,
      activationBorderColor: p.accent,
    },
    themeCSS: `
      .node rect,
      .node polygon,
      .node circle,
      .node ellipse,
      .basic.label-container {
        rx: 8px;
        ry: 8px;
        stroke-width: 1.25px !important;
      }
      .node .label,
      .nodeLabel,
      .nodeLabel p {
        font-weight: 500;
        letter-spacing: -0.01em;
        line-height: 1.35;
      }
      .cluster rect {
        rx: 10px !important;
        ry: 10px !important;
        stroke-width: 1px !important;
        stroke-dasharray: 4 3;
      }
      .cluster-label .nodeLabel {
        font-size: 11.5px;
        font-weight: 600;
        letter-spacing: 0.03em;
        text-transform: uppercase;
        color: ${p.clusterText};
      }
      .edgePath .path,
      .flowchart-link {
        stroke: ${p.edge} !important;
        stroke-width: 1.4px !important;
      }
      .marker,
      .arrowheadPath {
        fill: ${p.edge} !important;
        stroke: ${p.edge} !important;
      }
      .edgeLabel {
        font-size: 11.5px !important;
        font-weight: 500;
        color: ${p.edgeLabelText};
      }
      .edgeLabel rect {
        rx: 5px;
        ry: 5px;
        opacity: 0.96 !important;
      }
      .actor {
        rx: 8px !important;
        ry: 8px !important;
        stroke-width: 1.25px !important;
      }
      .messageLine0,
      .messageLine1 {
        stroke-width: 1.35px !important;
      }
    `,
  };
}

let renderCounter = 0;
let queue: Promise<unknown> = Promise.resolve();

/** Render a Mermaid definition into an SVG string using the active app theme. */
export function renderMermaid(source: string): Promise<string> {
  const trimmed = source.trim();
  if (!trimmed) return Promise.resolve('');

  const task = queue.then(async () => {
    const { default: mermaid } = await import('mermaid');
    const { mode, style } = readMermaidThemeKey();
    mermaid.initialize(buildMermaidConfig(mode, style));
    renderCounter += 1;
    const { svg } = await mermaid.render(`oa-mermaid-${renderCounter}`, trimmed);
    return svg;
  });

  // Keep the queue alive even if one diagram has a syntax error.
  queue = task.catch(() => undefined);
  return task;
}

/** Subscribe to light/dark or visual style changes on <html>. */
export function observeMermaidTheme(onChange: () => void): () => void {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return () => {};
  const observer = new MutationObserver(() => onChange());
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-style'],
  });
  return () => observer.disconnect();
}
