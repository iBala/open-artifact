/**
 * Working together on a doc: the mode switch (Editing, Suggesting, Reading),
 * who else is here, the suggestions waiting on a decision, commenting on a
 * selection, and Ask AI.
 *
 * The editor owns the document; this owns everything around it, and talks to
 * the editor through two plugins (suggest mode and comment anchors).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import type { AnyExtension } from '@tiptap/core';
import { listSuggestions, markdownToDoc, type SuggestionAuthor } from '@open-artifact/doc';
import type { CommentThread } from '@open-artifact/shared';
import { endpoints, ApiError } from '../../api';
import { Composer, mentionNoteFor, useMentionCandidates } from '../../components/Comments';
import type { LiveDoc } from '../live';
import { SuggestMode, decide, setSuggestState, suggestStateOf } from './suggest';
import { CommentAnchors, anchorsKey, placeAt, placeOf, type BlockPlace } from './anchors';
import { useElementPicker } from '../../components/pick';
import { useAiStatus } from './useAiStatus';
import { VersionHistory } from './VersionHistory';
import type { DocEditorHooks } from '../DocEditor';
import type { BlockTarget } from '../BlockHandle';
import type { SelectionRange } from '../Toolbar';
import './collab.css';

export type DocMode = 'editing' | 'suggesting' | 'reading';

export interface DocAddons {
  extensions: AnyExtension[];
  /** Whether the editor takes input, given what the server allows this connection. */
  editable: (serverWritable: boolean) => boolean;
  /** The format toolbar and the / menu: only while editing. */
  formatting: boolean;
  /** Next to the save status, above the page. */
  status: (editor: Editor, live: LiveDoc) => ReactNode;
  /** Over the page: menus, the comment box, Ask AI. */
  overlay: (editor: Editor, live: LiveDoc) => ReactNode;
  /** What the editor's block menu and selection toolbar hand to these features. */
  hooks: DocEditorHooks;
}

/** Asks the overlay to open its comment box or Ask AI on the current selection. */
const OPEN_EVENT = 'oa:collab-open';
type OpenRequest = 'comment' | 'ask';

export interface DocCollabOptions {
  artifactId: string;
  person: { id: string; name: string };
  canEdit: boolean;
  canComment: boolean;
  /** A click on anything comments on it. */
  commenting: boolean;
  isOwner: boolean;
  threads: CommentThread[];
  activeThreadId: string | null;
  revealCount: number;
  onFocusThread: (id: string | null) => void;
  onRevealThread: (id: string) => void;
  onThreadsChanged: () => void;
}

/**
 * The addons for DocEditor. Extensions are made once per page; everything
 * else follows the options as they change.
 */
export function useDocAddons(options: DocCollabOptions): DocAddons {
  const [chosen, setMode] = useState<DocMode>(options.canEdit ? 'editing' : 'reading');
  const extensions = useMemo(() => [SuggestMode, CommentAnchors], []);
  const latest = useRef(options);
  latest.current = options;

  const canSuggest = options.canEdit || options.canComment;
  // What the person may do can shrink while the doc is open (their role
  // changed). The mode follows down at once rather than waiting for a click.
  const mode: DocMode =
    chosen === 'editing' && !options.canEdit
      ? canSuggest
        ? 'suggesting'
        : 'reading'
      : chosen === 'suggesting' && !canSuggest
        ? 'reading'
        : chosen;
  const ai = useAiStatus();

  return {
    extensions,
    editable: (serverWritable) =>
      serverWritable && mode !== 'reading' && (mode === 'editing' ? options.canEdit : canSuggest),
    formatting: mode === 'editing',
    status: (editor, live) => (
      <CollabStatus
        editor={editor}
        live={live}
        mode={mode}
        onMode={setMode}
        options={latest.current}
      />
    ),
    overlay: (editor) => <CollabOverlay editor={editor} mode={mode} options={latest.current} />,
    // Only what this person may use is offered, so the menus never show a dead entry.
    hooks: {
      ...(options.canComment && {
        onComment: (range: SelectionRange) => openOn(range, 'comment'),
        onCommentBlock: (target: BlockTarget) => openOn(innerOf(target), 'comment'),
      }),
      ...(ai.available &&
        options.canEdit &&
        mode === 'editing' && {
          onAskAI: (target: SelectionRange | BlockTarget) =>
            openOn('blockId' in target ? innerOf(target) : target, 'ask'),
        }),
      ...(canSuggest && mode !== 'suggesting' && { onSuggest: () => setMode('suggesting') }),
    },
  };
}

/** A whole block's text, as a selection inside it. */
function innerOf(target: BlockTarget): SelectionRange {
  return { from: target.from + 1, to: Math.max(target.from + 1, target.to - 1), text: target.text };
}

function openOn(range: SelectionRange, request: OpenRequest) {
  window.dispatchEvent(new CustomEvent<{ range: SelectionRange; request: OpenRequest }>(OPEN_EVENT, { detail: { range, request } }));
}

// ---------------------------------------------------------------------------
// Above the page
// ---------------------------------------------------------------------------

function CollabStatus({
  editor,
  live,
  mode,
  onMode,
  options,
}: {
  editor: Editor;
  live: LiveDoc;
  mode: DocMode;
  onMode: (mode: DocMode) => void;
  options: DocCollabOptions;
}) {
  const [history, setHistory] = useState(false);
  const author: SuggestionAuthor = useMemo(
    () => ({ id: options.person.id, kind: 'user', name: options.person.name }),
    [options.person.id, options.person.name],
  );

  // Keep the editor's suggest mode in step with the switch.
  useEffect(() => {
    const enabled = mode === 'suggesting';
    const enforce = !options.canEdit;
    const current = suggestStateOf(editor.state);
    if (current.enabled !== enabled || current.enforce !== enforce || current.author?.id !== author.id) {
      setSuggestState(editor.view, { enabled, enforce, author });
    }
  }, [editor, mode, options.canEdit, author]);

  const modes: { id: DocMode; label: string }[] = options.canEdit
    ? [
        { id: 'editing', label: 'Editing' },
        { id: 'suggesting', label: 'Suggesting' },
        { id: 'reading', label: 'Reading' },
      ]
    : options.canComment
      ? [
          { id: 'suggesting', label: 'Suggesting' },
          { id: 'reading', label: 'Reading' },
        ]
      : [];

  return (
    <>
      {modes.length > 0 && live.writable && (
        <div className="oa-seg oa-mode" role="radiogroup" aria-label="Mode">
          {modes.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="radio"
              aria-checked={mode === entry.id}
              onClick={() => onMode(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
      )}
      <SuggestionsMenu editor={editor} person={options.person} canDecide={options.canEdit} />
      <span className="oa-doc-status-spacer" />
      <Presence live={live} selfId={options.person.id} />
      <button type="button" className="oa-doc-link" onClick={() => setHistory(true)}>
        History
      </button>
      {history && (
        <VersionHistory artifactId={options.artifactId} canEdit={options.canEdit} onClose={() => setHistory(false)} />
      )}
    </>
  );
}

/** Everybody with the doc open, by the name and colour of their caret. */
function Presence({ live, selfId }: { live: LiveDoc; selfId: string }) {
  const awareness = live.provider.awareness;
  const [people, setPeople] = useState<{ key: number; name: string; color: string }[]>([]);

  useEffect(() => {
    if (!awareness) return;
    const read = () => {
      const seen = new Map<string, { key: number; name: string; color: string }>();
      awareness.getStates().forEach((state, key) => {
        if (key === awareness.clientID) return;
        const user = state.user as { name?: string; color?: string; id?: string } | undefined;
        if (!user?.name || user.id === selfId) return;
        // One face per person, however many tabs they have open.
        seen.set(user.id ?? user.name, { key, name: user.name, color: user.color ?? '#5E6A7D' });
      });
      setPeople([...seen.values()]);
    };
    read();
    awareness.on('change', read);
    return () => awareness.off('change', read);
  }, [awareness, selfId]);

  if (people.length === 0) return null;
  const shown = people.slice(0, 4);
  return (
    <div className="oa-presence" aria-label={`Also here: ${people.map((p) => p.name).join(', ')}`}>
      {shown.map((person) => (
        <span key={person.key} className="oa-presence-face" style={{ background: person.color }} title={person.name}>
          {initials(person.name)}
        </span>
      ))}
      {people.length > shown.length && <span className="oa-presence-more">+{people.length - shown.length}</span>}
    </div>
  );
}

function initials(name: string): string {
  const words = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

/** The suggestions in the doc, to accept or reject one by one or all at once. */
function SuggestionsMenu({
  editor,
  person,
  canDecide,
}: {
  editor: Editor;
  person: { id: string };
  canDecide: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [, rerender] = useState(0);

  useEffect(() => {
    const update = () => rerender((n) => n + 1);
    editor.on('update', update);
    return () => {
      editor.off('update', update);
    };
  }, [editor]);

  const suggestions = listSuggestions(editor.state.doc);
  // One entry per change: a replacement is a deletion and an insertion with one id.
  const changes = groupChanges(suggestions);
  if (changes.length === 0) return null;

  return (
    <div className="oa-sugg">
      <button
        type="button"
        className="oa-sugg-pill"
        aria-expanded={open}
        title={canDecide ? 'Accept or reject them here, or click a change in the text' : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        {changes.length} suggestion{changes.length === 1 ? '' : 's'}
        {canDecide && <span className="oa-sugg-pill-action">Review</span>}
      </button>
      {open && (
        <div className="oa-sugg-pop" role="dialog" aria-label="Suggestions">
          {canDecide && (
            <div className="oa-sugg-all">
              <button type="button" onClick={() => decide(editor.view, 'all', 'accept')}>
                Accept all
              </button>
              <button type="button" onClick={() => decide(editor.view, 'all', 'reject')}>
                Reject all
              </button>
            </div>
          )}
          <ul>
            {changes.map((change) => {
              const mine = change.authorId === person.id;
              return (
                <li key={change.key} className="oa-sugg-item">
                  <p className="oa-sugg-who">
                    <span className={change.authorKind === 'user' ? '' : 'oa-ai-name'}>{change.authorName}</span>
                  </p>
                  <p className="oa-sugg-what">
                    {change.removed && <del>{clip(change.removed)}</del>}
                    {change.removed && change.added && ' → '}
                    {change.added && <ins>{clip(change.added)}</ins>}
                  </p>
                  <div className="oa-sugg-actions">
                    {canDecide && (
                      <button type="button" onClick={() => decide(editor.view, change.ids, 'accept')}>
                        Accept
                      </button>
                    )}
                    {(canDecide || mine) && (
                      <button type="button" onClick={() => decide(editor.view, change.ids, 'reject')}>
                        {canDecide ? 'Reject' : 'Take back'}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * One suggestion, opened by clicking it in the text: who suggested what, and
 * Accept or Reject (or Take back, for your own). Closes once decided, on
 * Escape, on a press elsewhere, or when the change is decided by someone else.
 */
function SuggestionCard({
  editor,
  suggestionId,
  person,
  canDecide,
  style,
  onClose,
}: {
  editor: Editor;
  suggestionId: string;
  person: { id: string };
  canDecide: boolean;
  style: React.CSSProperties;
  onClose: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const [, rerender] = useState(0);

  useEffect(() => {
    const update = () => rerender((n) => n + 1);
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (card.current?.contains(target) || target.closest('ins[data-suggestion], del[data-suggestion]')) return;
      onClose();
    };
    editor.on('update', update);
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      editor.off('update', update);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [editor, onClose]);

  const change = groupChanges(listSuggestions(editor.state.doc)).find((one) => one.ids.includes(suggestionId));
  useEffect(() => {
    if (!change) onClose();
  }, [change, onClose]);
  if (!change) return null;

  const mine = change.authorId === person.id;
  const act = (decision: 'accept' | 'reject') => {
    decide(editor.view, change.ids, decision);
    onClose();
  };

  return (
    <div ref={card} className="oa-float oa-sugg-card" style={style} role="dialog" aria-label="Suggestion">
      <p className="oa-sugg-who">
        <span className={change.authorKind === 'user' ? '' : 'oa-ai-name'}>{change.authorName}</span>
        <span className="oa-sugg-verb">{change.removed && change.added ? ' suggested a change' : change.added ? ' suggested adding' : ' suggested removing'}</span>
      </p>
      <p className="oa-sugg-what">
        {change.removed && <del>{clip(change.removed)}</del>}
        {change.removed && change.added && ' → '}
        {change.added && <ins>{clip(change.added)}</ins>}
      </p>
      <div className="oa-sugg-actions">
        {canDecide && (
          <button type="button" onClick={() => act('accept')}>
            Accept
          </button>
        )}
        {(canDecide || mine) && (
          <button type="button" onClick={() => act('reject')}>
            {canDecide ? 'Reject' : 'Take back'}
          </button>
        )}
        {!canDecide && !mine && <span className="oa-sugg-wait">The doc’s editors decide.</span>}
      </div>
    </div>
  );
}

/**
 * One entry per change. A replacement is a deletion and an insertion; they
 * share an id, or (from the AI or an agent) the thread that asked for them.
 */
function groupChanges(list: ReturnType<typeof listSuggestions>) {
  const byKey = new Map<
    string,
    { key: string; ids: string[]; authorId: string; authorName: string; authorKind: string; added: string; removed: string }
  >();
  for (const entry of list) {
    const key = entry.threadId ? `${entry.authorId}:${entry.threadId}` : entry.id;
    const change = byKey.get(key) ?? {
      key,
      ids: [],
      authorId: entry.authorId,
      authorName: entry.authorName || 'Someone',
      authorKind: entry.authorKind,
      added: '',
      removed: '',
    };
    if (!change.ids.includes(entry.id)) change.ids.push(entry.id);
    if (entry.kind === 'insert') change.added += entry.text;
    else change.removed += entry.text;
    byKey.set(key, change);
  }
  return [...byKey.values()];
}

const clip = (text: string) => (text.length > 80 ? `${text.slice(0, 80)}…` : text);

// ---------------------------------------------------------------------------
// Over the page
// ---------------------------------------------------------------------------

function CollabOverlay({ editor, mode, options }: { editor: Editor; mode: DocMode; options: DocCollabOptions }) {
  const ai = useAiStatus();
  const [composing, setComposing] = useState<{ place: BlockPlace; top: number; left: number } | null>(null);
  const [asking, setAsking] = useState<{ from: number; to: number; top: number; left: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** A suggestion somebody clicked in the text, to accept or reject right there. */
  const [deciding, setDeciding] = useState<{ id: string; top: number; left: number } | null>(null);
  const candidates = useMentionCandidates(options.artifactId, options.canComment);

  useElementPicker<BlockPlace>({
    on: options.commenting && options.canComment,
    root: editor.view.dom,
    find: (target) => {
      const found = placeAt(editor.view, target);
      return found && { element: found.element, what: found.place };
    },
    onPick: ({ what }, at) => {
      const box = editor.view.dom.closest('.oa-doc')?.getBoundingClientRect();
      setAsking(null);
      setComposing({ place: what, top: at.y - (box?.top ?? 0) + 12, left: Math.max(0, Math.min(at.x - (box?.left ?? 0) - 24, (box?.width ?? 800) - 390)) });
    },
    holding: composing !== null,
  });

  // Threads into the editor, for highlights.
  useEffect(() => {
    editor.view.dispatch(
      editor.state.tr.setMeta(anchorsKey, { threads: options.threads, activeId: options.activeThreadId }),
    );
  }, [editor, options.threads, options.activeThreadId]);

  // The listeners below are bound once per editor and read what is current
  // through this, instead of being taken off and put back on every render.
  const latest = useRef({ options, mode, ai, startComment: () => {}, startAsk: () => {} });

  // Highlights lead to their threads.
  useEffect(() => {
    const dom = editor.view.dom;
    const onClick = (event: MouseEvent) => {
      // A suggestion is decided where it is: a small card with Accept and Reject.
      const suggested = (event.target as HTMLElement).closest<HTMLElement>('ins[data-suggestion], del[data-suggestion]');
      if (suggested?.dataset.suggestion && editor.state.selection.empty) {
        const box = editor.view.dom.closest('.oa-doc')?.getBoundingClientRect();
        const at = suggested.getBoundingClientRect();
        setDeciding({
          id: suggested.dataset.suggestion,
          top: at.bottom - (box?.top ?? 0) + 8,
          left: Math.max(0, Math.min(at.left - (box?.left ?? 0), (box?.width ?? 800) - 340)),
        });
        return;
      }
      const marked = (event.target as HTMLElement).closest<HTMLElement>('[data-oa-thread]');
      if (marked?.dataset.oaThread && editor.state.selection.empty) latest.current.options.onRevealThread(marked.dataset.oaThread);
    };
    const onOver = (event: MouseEvent) => {
      const marked = (event.target as HTMLElement).closest<HTMLElement>('[data-oa-thread]');
      if (marked?.dataset.oaThread) latest.current.options.onFocusThread(marked.dataset.oaThread);
    };
    dom.addEventListener('click', onClick);
    dom.addEventListener('mouseover', onOver);
    return () => {
      dom.removeEventListener('click', onClick);
      dom.removeEventListener('mouseover', onOver);
    };
  }, [editor]);

  // Asked to go to a thread: bring its passage into view.
  const revealed = useRef(options.revealCount);
  useEffect(() => {
    if (options.revealCount === revealed.current || !options.activeThreadId) return;
    revealed.current = options.revealCount;
    editor.view.dom
      .querySelector(`[data-oa-thread="${CSS.escape(options.activeThreadId)}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [editor, options.revealCount, options.activeThreadId]);

  const where = useCallback(() => {
    const { to } = editor.state.selection;
    const at = editor.view.coordsAtPos(to);
    const box = editor.view.dom.closest('.oa-doc')?.getBoundingClientRect();
    return { top: at.bottom - (box?.top ?? 0) + 10, left: Math.max(0, at.left - (box?.left ?? 0) - 40) };
  }, [editor]);

  const startComment = () => {
    const place = placeOf(editor.state);
    if (!place) return;
    setAsking(null);
    setComposing({ place, ...where() });
  };

  const startAsk = () => {
    const { from, to } = editor.state.selection;
    setComposing(null);
    setAsking({ from, to, ...where() });
  };

  latest.current = { options, mode, ai, startComment, startAsk };

  // The block menu and the selection toolbar ask for a comment box or Ask AI.
  useEffect(() => {
    const onOpen = (event: Event) => {
      if (editor.isDestroyed) return;
      const now = latest.current;
      const { range, request } = (event as CustomEvent<{ range: SelectionRange; request: OpenRequest }>).detail;
      const size = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(range.from, size));
      const to = Math.max(from, Math.min(range.to, size));
      editor.chain().focus().setTextSelection({ from, to }).run();
      if (request === 'comment' && now.options.canComment) now.startComment();
      if (request === 'ask' && now.ai.available && now.options.canEdit) now.startAsk();
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, [editor]);

  // Cmd/Ctrl+J asks the AI; Cmd/Ctrl+Alt+M comments.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) return;
      const now = latest.current;
      if (event.key.toLowerCase() === 'j' && now.ai.available && now.options.canEdit && now.mode === 'editing') {
        event.preventDefault();
        now.startAsk();
      } else if (event.key.toLowerCase() === 'm' && event.altKey && now.options.canComment) {
        event.preventDefault();
        now.startComment();
      }
    };
    const dom = editor.view.dom;
    dom.addEventListener('keydown', onKey);
    return () => dom.removeEventListener('keydown', onKey);
  }, [editor]);

  const canAsk = ai.available && options.canEdit && mode === 'editing';

  return (
    <>
      {(options.canComment || canAsk) && !composing && !asking && (
        <BubbleMenu
          editor={editor}
          pluginKey="oaCollabBubble"
          className="oa-collab-bubble"
          options={{ placement: 'bottom-start', offset: 8 }}
          shouldShow={({ state }) => !state.selection.empty && !composing && !asking && placeOf(state) !== null}
        >
          {options.canComment && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={startComment}>
              <span aria-hidden="true">💬</span> Comment
            </button>
          )}
          {canAsk && (
            <button type="button" className="is-ai" onMouseDown={(e) => e.preventDefault()} onClick={startAsk}>
              <span aria-hidden="true">✦</span> Ask AI
            </button>
          )}
        </BubbleMenu>
      )}

      {composing && (
        <div data-oa-composer="" className="oa-float oa-float-comment" style={{ top: composing.top, left: composing.left }}>
          <p className="oa-float-quote">{clip(composing.place.snippet)}</p>
          <Composer
            placeholder={ai.available ? 'Comment, or @AI to ask the AI' : 'Comment'}
            mentionCandidates={candidates}
            assistants={ai.available ? ['AI', 'agent'] : ['agent']}
            isArtifactOwner={options.isOwner}
            onCancel={() => setComposing(null)}
            onSubmit={async (body) => {
              const { place } = composing;
              const thread = await endpoints.startThread(options.artifactId, body, {
                blockId: place.blockId,
                from: place.to > place.from ? place.from : null,
                to: place.to > place.from ? place.to : null,
              });
              setNote(mentionNoteFor(thread.mentions));
              setComposing(null);
              options.onThreadsChanged();
              options.onRevealThread(thread.id);
            }}
          />
        </div>
      )}

      {asking && (
        <AskAi
          editor={editor}
          artifactId={options.artifactId}
          range={asking}
          onClose={() => setAsking(null)}
          style={{ top: asking.top, left: asking.left }}
        />
      )}

      {deciding && (
        <SuggestionCard
          editor={editor}
          suggestionId={deciding.id}
          person={options.person}
          canDecide={options.canEdit}
          style={{ top: deciding.top, left: deciding.left }}
          onClose={() => setDeciding(null)}
        />
      )}

      {note && (
        <p className="oa-doc-toast" role="status" onAnimationEnd={() => setNote(null)}>
          {note}
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Ask AI
// ---------------------------------------------------------------------------

const QUICK: { id: string; label: string; group: string; needsText?: boolean }[] = [
  { id: 'improve', label: 'Improve writing', group: 'Edit', needsText: true },
  { id: 'fix', label: 'Fix spelling and grammar', group: 'Edit', needsText: true },
  { id: 'shorten', label: 'Make shorter', group: 'Edit', needsText: true },
  { id: 'lengthen', label: 'Make longer', group: 'Edit', needsText: true },
  { id: 'simplify', label: 'Simplify language', group: 'Edit', needsText: true },
  { id: 'tone', label: 'Change tone…', group: 'Edit', needsText: true },
  { id: 'translate', label: 'Translate…', group: 'Edit', needsText: true },
  { id: 'summarise', label: 'Summarise', group: 'Generate', needsText: true },
  { id: 'actions', label: 'Find action items', group: 'Generate', needsText: true },
  { id: 'table', label: 'Turn into a table', group: 'Generate', needsText: true },
  { id: 'list', label: 'Turn into a list', group: 'Generate', needsText: true },
  { id: 'diagram', label: 'Draw as a diagram', group: 'Generate', needsText: true },
  { id: 'continue', label: 'Continue writing', group: 'Generate' },
  { id: 'draft', label: 'Draft from this outline', group: 'Generate', needsText: true },
];

function AskAi({
  editor,
  artifactId,
  range,
  onClose,
  style,
}: {
  editor: Editor;
  artifactId: string;
  range: { from: number; to: number };
  onClose: () => void;
  style: React.CSSProperties;
}) {
  const selection = useMemo(
    () => editor.state.doc.textBetween(range.from, range.to, '\n\n'),
    [editor, range.from, range.to],
  );
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [lastAsk, setLastAsk] = useState<{ action: string; extra?: Record<string, string> } | null>(null);
  const [needs, setNeeds] = useState<'tone' | 'translate' | null>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => field.current?.focus(), [needs]);

  const run = async (action: string, extra: Record<string, string> = {}) => {
    setBusy(true);
    setProblem(null);
    setLastAsk({ action, extra });
    try {
      const answer = await endpoints.askAi(artifactId, {
        action,
        selection,
        ...(action === 'custom' ? { prompt } : {}),
        ...extra,
      });
      setResult(answer.markdown);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'The AI could not answer just now.');
    } finally {
      setBusy(false);
    }
  };

  const blocks = () => markdownToDoc(result ?? '').content ?? [];

  // The answer took a while: others may have edited meanwhile, so the passage
  // is kept inside the doc as it is now.
  const within = () => {
    const size = editor.state.doc.content.size;
    const from = Math.max(0, Math.min(range.from, size));
    return { from, to: Math.max(from, Math.min(range.to, size)) };
  };

  const replace = () => {
    if (editor.isDestroyed) return onClose();
    editor.chain().focus().insertContentAt(within(), blocks()).run();
    onClose();
  };

  const insertBelow = () => {
    if (editor.isDestroyed) return onClose();
    const $to = editor.state.doc.resolve(within().to);
    const after = $to.depth > 0 ? $to.after(1) : $to.pos;
    editor.chain().focus().insertContentAt(after, blocks()).run();
    onClose();
  };

  return (
    <div
      className="oa-float oa-ask"
      style={style}
      role="dialog"
      aria-label="Ask AI"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      {result === null ? (
        <>
          <form
            className="oa-ask-input"
            onSubmit={(event) => {
              event.preventDefault();
              if (needs === 'tone') void run('tone', { tone: prompt });
              else if (needs === 'translate') void run('translate', { language: prompt });
              else if (prompt.trim()) void run('custom');
            }}
          >
            <span aria-hidden="true" className="oa-ask-spark">
              ✦
            </span>
            <input
              ref={field}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={
                needs === 'tone'
                  ? 'Which tone? e.g. friendly, formal, confident'
                  : needs === 'translate'
                    ? 'Into which language?'
                    : 'Ask AI to write or edit…'
              }
              aria-label="Ask AI"
              disabled={busy}
            />
            {busy && <span className="oa-ai-dot" aria-label="Working" />}
          </form>
          {problem && <p className="oa-ask-problem">{problem}</p>}
          {!needs && !busy && (
            <div className="oa-ask-list" role="menu">
              {['Edit', 'Generate'].map((group) => (
                <div key={group}>
                  <p className="oa-menu-label">{group === 'Edit' ? 'Edit selection' : 'Generate from selection'}</p>
                  {QUICK.filter((q) => q.group === group && (!q.needsText || selection.trim())).map((quick) => (
                    <button
                      key={quick.id}
                      type="button"
                      role="menuitem"
                      className="oa-menu-item"
                      onClick={() => {
                        if (quick.id === 'tone' || quick.id === 'translate') {
                          setPrompt('');
                          setNeeds(quick.id);
                        } else void run(quick.id);
                      }}
                    >
                      {quick.label}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="oa-ask-result">{result}</div>
          <div className="oa-ask-actions">
            <button type="button" className="is-primary" onClick={replace}>
              {range.to > range.from ? 'Replace selection' : 'Insert'}
            </button>
            {range.to > range.from && (
              <button type="button" onClick={insertBelow}>
                Insert below
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => lastAsk && void run(lastAsk.action, lastAsk.extra)}
            >
              {busy ? 'Trying again…' : 'Try again'}
            </button>
            <button type="button" onClick={onClose}>
              Discard
            </button>
          </div>
        </>
      )}
    </div>
  );
}
