/**
 * The doc editor: one live document, edited by everyone who has it open.
 *
 * The first heading is the doc's title, as in the signed-off design. Anybody
 * the server lets write gets the full editor; everybody else gets the same
 * page, read-only. The server enforces that too, so this is only courtesy.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import type { EditorView } from '@tiptap/pm/view';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { Placeholder } from '@tiptap/extensions';
import { docExtensions, markdownToDoc, sanitizeDoc, yUndoPluginKey } from '@open-artifact/doc';
import { endpoints, ApiError } from '../api';
import { useLiveDoc, caretColorFor, type LiveStatus } from './live';
import { slashQueryAt, emojiQueryAt, type SlashQuery } from './slash';
import { insertBlock, rememberCommand, type BlockCommand, type MediaKind } from './commands';
import { DOC_NODE_VIEWS, liveHeadings } from './views';
import { SlashMenu, InsertPrompt, type PromptKind } from './SlashMenu';
import { EmojiSuggest } from './EmojiSuggest';
import { EmojiPicker } from './EmojiPicker';
import { BlockHandle, type BlockTarget } from './BlockHandle';
import { SelectionToolbar, TableControls, type SelectionRange } from './Toolbar';
import {
  Backlinks,
  ContentsStrip,
  SubPages,
  PageSettingsMenu,
  PageTop,
  metaLineExtension,
  metaText,
  pageClasses,
  useBlockAnchor,
  usePageInfo,
  type ContentsItem,
} from './PageChrome';
import { looksLikeMarkdown, delimitedRows, tableFromRows } from './paste';
import type { DocAddons } from './collab/DocCollab';
import './doc.css';
import './page-design.css';
import { Letterhead, PageFooterView, Watermark, designClasses } from './PageDesign';
import { PageDesignPanel, type DesignSection } from './PageDesignPanel';

interface Person {
  id: string;
  name: string;
}

/**
 * What a block or a selection can be handed to. Working-together features
 * (comments, Ask AI, suggesting) supply these through `addons.hooks`.
 */
export interface DocEditorHooks {
  onCommentBlock?: (target: BlockTarget) => void;
  onAskAI?: (target: SelectionRange | BlockTarget) => void;
  onComment?: (range: SelectionRange) => void;
  onSuggest?: (range: SelectionRange) => void;
}

const ACCEPT: Record<MediaKind, string> = {
  image: 'image/png,image/jpeg,image/gif,image/webp,image/avif',
  video: 'video/mp4,video/webm',
  audio: 'audio/mpeg,audio/ogg,audio/wav',
  pdf: 'application/pdf',
  file: '',
};

/** Which block a dropped or picked file becomes. */
function mediaFor(file: File): MediaKind {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('audio/')) return 'audio';
  if (file.type === 'application/pdf') return 'pdf';
  return 'file';
}

export function DocEditor({
  artifactId,
  person,
  canEdit,
  onTitle,
  addons,
}: {
  artifactId: string;
  person: Person;
  /** What the page was told. The server has the final say, per connection. */
  canEdit: boolean;
  /** Told whenever the first heading changes, so the page's bar can follow it. */
  onTitle?: (title: string) => void;
  /** Working together: modes, suggestions, comments, Ask AI, history (doc/collab). */
  addons?: DocAddons;
}) {
  const live = useLiveDoc(artifactId);
  if (!live) return <DocSkeleton />;
  return (
    <LiveEditor
      key={artifactId}
      artifactId={artifactId}
      person={person}
      live={live}
      editable={addons ? addons.editable(live.writable) : canEdit && live.writable}
      onTitle={onTitle}
      addons={addons}
    />
  );
}

function LiveEditor({
  artifactId,
  person,
  live,
  editable,
  onTitle,
  addons,
}: {
  artifactId: string;
  person: Person;
  live: NonNullable<ReturnType<typeof useLiveDoc>>;
  editable: boolean;
  onTitle?: (title: string) => void;
  addons?: DocAddons;
}) {
  // Formatting and blocks are for editing; suggesting proposes words only.
  const formatting = editable && (addons?.formatting ?? true);
  const hooks: DocEditorHooks | undefined = addons?.hooks;
  // Read by the paste and drop handlers, which are made once per editor.
  const formattingRef = useRef(formatting);
  formattingRef.current = formatting;
  const [slash, setSlash] = useState<SlashQuery | null>(null);
  const [emoji, setEmoji] = useState<SlashQuery | null>(null);
  /** The ⌘/ palette, or the menu opened from a block's "+". */
  const [palette, setPalette] = useState<{ at: number } | null>(null);
  const [prompt, setPrompt] = useState<{ at: number; need: PromptKind } | null>(null);
  const [picker, setPicker] = useState<{ at: number } | null>(null);
  const [linkRequest, setLinkRequest] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [media, setMedia] = useState<MediaKind>('image');
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<(files: File[], at?: number, kind?: MediaKind) => void>(() => undefined);
  const { page, update: updatePage, replace: replacePage } = usePageInfo(artifactId);
  const locked = page?.settings.locked ?? false;
  /** The page design panel, and the part of it to show first. */
  const [design, setDesign] = useState<DesignSection | null | false>(false);
  const metaElement = useMemo(() => {
    const element = document.createElement('div');
    element.className = 'oa-doc-meta';
    element.contentEditable = 'false';
    return element;
  }, []);

  const extensions = useMemo(
    () => [
      ...docExtensions({ collaboration: true, nodeViews: DOC_NODE_VIEWS, resizableTables: true }),
      metaLineExtension(metaElement),
      Collaboration.configure({ document: live.ydoc, field: 'default' }),
      CollaborationCaret.configure({
        provider: live.provider,
        user: { id: person.id, name: person.name, color: caretColorFor(person.id) },
      }),
      Placeholder.configure({
        includeChildren: false,
        placeholder: ({ node, pos }) => {
          if (pos === 0 && node.type.name === 'heading') return 'Untitled';
          if (node.type.name === 'heading') return `Heading ${node.attrs.level as number}`;
          return 'Write, or type / for blocks';
        },
      }),
      ...(addons?.extensions ?? []),
    ],
    // The editor is rebuilt per doc (the key above), never per render: the
    // person's name and colour are fixed for the life of the page, and the
    // addons' extensions are made once per page.
    [live.ydoc, live.provider],
  );

  const editor = useEditor(
    {
      extensions,
      editable,
      editorProps: {
        attributes: {
          class: 'oa-doc-prose',
          'aria-label': 'Document',
          spellcheck: 'true',
        },
        handlePaste: (view, event) => {
          if (!view.editable) return false;
          const files = filesIn(event.clipboardData);
          if (files.length > 0) {
            if (refuseFiles()) return true;
            stopUndoCapture(view);
            uploadRef.current(files);
            return true;
          }
          // Suggesting proposes words: pasted text goes through as typing does,
          // so it is marked as a suggestion, not turned into blocks here.
          if (!formattingRef.current) return false;
          // Close the current Yjs undo group before paste so prior edits stay
          // their own undo step, and close again right after so subsequent edits
          // do not merge into the paste.
          stopUndoCapture(view);
          const handled = pasteText(view, event);
          if (handled) {
            stopUndoCapture(view);
            return true;
          }
          queueMicrotask(() => {
            if (!view.isDestroyed) stopUndoCapture(view);
          });
          return false;
        },
        handleKeyDown: (view, event) => {
          const mod = event.metaKey || event.ctrlKey;
          // Links, highlights and new blocks are Editing only: Suggesting
          // proposes words, and these shortcuts would change the doc directly.
          if (!mod || !view.editable || !formattingRef.current) return false;
          const key = event.key.toLowerCase();
          if (key === 'k' && !event.shiftKey && !view.state.selection.empty) {
            setLinkRequest((n) => n + 1);
            return true;
          }
          if (key === 'h' && event.shiftKey) {
            editorRef.current?.chain().focus().toggleHighlight().run();
            return true;
          }
          if (key === '/') {
            setPalette({ at: view.state.selection.from });
            return true;
          }
          return false;
        },
        handleDrop: (view, event) => {
          const files = filesIn((event as DragEvent).dataTransfer);
          if (files.length === 0) return false;
          // Consumed either way, so the browser never opens the dropped file
          // in place of the doc. Only an editable doc in Editing uploads it.
          event.preventDefault();
          if (!view.editable || refuseFiles()) return true;
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
          uploadRef.current(files, at);
          return true;
        },
      },
      onUpdate: ({ editor: current }) => {
        setSlash(slashQueryAt(current.state));
        setEmoji(emojiQueryAt(current.state));
      },
      onSelectionUpdate: ({ editor: current }) => {
        setSlash(slashQueryAt(current.state));
        setEmoji(emojiQueryAt(current.state));
      },
    },
    [extensions],
  );
  const editorRef = useRef(editor);
  editorRef.current = editor;

  /** Files can't be suggested: say so, rather than adding them unmarked. */
  function refuseFiles(): boolean {
    if (formattingRef.current) return false;
    setNotice('Images and files can’t be suggested. Switch to Editing to add them.');
    return true;
  }

  /** Close the active Yjs UndoManager capture group so paste is its own undo step. */
  function stopUndoCapture(view: EditorView): void {
    const undoState = yUndoPluginKey.getState(view.state) as
      | { undoManager?: { stopCapturing?: () => void } }
      | undefined;
    undoState?.undoManager?.stopCapturing?.();
  }

  /** Markdown or a pasted table becomes blocks; everything else pastes as usual. */
  function pasteText(view: EditorView, event: ClipboardEvent): boolean {
    const data = event.clipboardData;
    const current = editorRef.current;
    if (!data || !current || view.state.selection.$from.parent.type.name === 'codeBlock') return false;
    const text = data.getData('text/plain');
    if (!text) return false;
    const rows = delimitedRows(text);
    // A spreadsheet sends HTML too; its tab-separated text is the cleaner copy.
    if (rows && (!data.types.includes('text/html') || text.includes('\t'))) {
      current.chain().focus().insertContent(tableFromRows(rows)).run();
      return true;
    }
    if (!data.types.includes('text/html') && looksLikeMarkdown(text)) {
      const { doc } = sanitizeDoc(markdownToDoc(text));
      current.chain().focus().insertContent(doc.content ?? []).run();
      return true;
    }
    return false;
  }

  useEffect(() => {
    editor?.setEditable(editable && !locked);
  }, [editor, editable, locked]);

  // The quiet line under the title.
  useEffect(() => {
    const draw = () => {
      metaElement.textContent = metaText(page, person.id);
    };
    draw();
    const timer = window.setInterval(draw, 30_000);
    return () => window.clearInterval(timer);
  }, [metaElement, page, person.id]);

  // Headings for the contents strip, as everyone writes.
  const [contents, setContents] = useState<ContentsItem[]>([]);
  useEffect(() => {
    if (!editor) return;
    const read = () => {
      const next = liveHeadings(editor).map((heading) => ({
        key: `${heading.pos}`,
        level: heading.level,
        text: heading.text,
        element: () => {
          const dom = editor.isDestroyed ? null : editor.view.nodeDOM(heading.pos);
          return dom instanceof HTMLElement ? dom : null;
        },
      }));
      setContents((previous) =>
        previous.length === next.length && previous.every((item, i) => item.text === next[i]!.text && item.key === next[i]!.key) ? previous : next,
      );
    };
    read();
    editor.on('update', read);
    return () => {
      editor.off('update', read);
    };
  }, [editor]);

  // Sub-pages already shown as cards in the text.
  const [cardIds, setCardIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!editor) return;
    const read = () => {
      const ids = new Set<string>();
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'subPage' && node.attrs.id) ids.add(String(node.attrs.id));
      });
      setCardIds((previous) => (previous.size === ids.size && [...ids].every((id) => previous.has(id)) ? previous : ids));
    };
    read();
    editor.on('update', read);
    return () => {
      editor.off('update', read);
    };
  }, [editor]);

  const pageRoot = useCallback(() => (editor && !editor.isDestroyed ? editor.view.dom : null), [editor]);
  useBlockAnchor(pageRoot, Boolean(editor && live.synced));

  // Everyone's edits, not just this person's, can change the title.
  const onTitleRef = useRef(onTitle);
  onTitleRef.current = onTitle;
  useEffect(() => {
    if (!editor) return;
    let last = '';
    const report = () => {
      const title = editor.state.doc.firstChild?.textContent.trim() || 'Untitled';
      if (title !== last) {
        last = title;
        onTitleRef.current?.(title);
      }
    };
    report();
    editor.on('update', report);
    return () => {
      editor.off('update', report);
    };
  }, [editor]);

  // A brand-new doc opens on an empty title, ready to type into.
  useEffect(() => {
    if (!editor || !live.synced || !editable) return;
    const first = editor.state.doc.firstChild;
    const isBlank = editor.state.doc.childCount === 1 && first?.type.name === 'paragraph' && first.content.size === 0;
    if (isBlank) editor.chain().setHeading({ level: 1 }).focus('start').run();
  }, [editor, live.synced, editable]);

  uploadRef.current = (files, at, kind) => {
    if (!editor) return;
    for (const file of files) {
      setNotice(`Uploading ${file.name}…`);
      // Picked as an attachment stays one; anything else shows as what it is.
      const as = kind === 'file' ? 'file' : mediaFor(file);
      endpoints
        .uploadAsset(artifactId, file, file.name)
        .then((asset) => {
          // The doc may have closed, or shrunk under someone else's edits,
          // while the file was on its way.
          if (editor.isDestroyed) return;
          const node =
            as === 'image'
              ? { type: 'image', attrs: { src: asset.url, alt: file.name.replace(/\.[^.]+$/, '') } }
              : { type: as, attrs: { src: asset.url, name: file.name, size: file.size } };
          if (typeof at === 'number') editor.chain().focus().insertContentAt(clampPos(editor, at), node).run();
          else editor.chain().focus().insertContent(node).run();
          setNotice(null);
        })
        .catch((error: unknown) => {
          if (editor.isDestroyed) return;
          setNotice(error instanceof ApiError ? error.message : `Could not upload ${file.name}.`);
        });
    }
  };

  const runCommand = (command: BlockCommand) => {
    if (!editor) return;
    // Take the "/query" out first, so the block turns into the chosen kind clean.
    if (slash) editor.chain().focus().deleteRange({ from: slash.from, to: slash.to }).run();
    setSlash(null);
    setPalette(null);
    rememberCommand(command.id);
    const at = editor.state.selection.from;
    const need = command.needs;
    if (!need) {
      command.run(editor);
      return;
    }
    switch (need.kind) {
      case 'file':
        setMedia(need.media);
        // The input's accept list must update before it opens.
        window.setTimeout(() => fileInput.current?.click(), 0);
        return;
      case 'emoji':
        setPicker({ at });
        return;
      case 'url':
      case 'doc':
      case 'mention':
      case 'subPage':
        setPrompt({ at, need });
        return;
    }
  };

  const insertFromPrompt = (content: object | object[]) => {
    if (!editor || !prompt) return;
    if (prompt.need.kind === 'mention') editor.chain().focus(prompt.at).insertContent(content).run();
    else {
      editor.commands.focus(prompt.at);
      insertBlock(editor, content);
    }
    setPrompt(null);
  };

  const makeSubPage = (title: string) => {
    if (!editor || !prompt) return;
    const at = prompt.at;
    setPrompt(null);
    setNotice('Making the sub-page…');
    endpoints
      .createSubPage(artifactId, title || undefined)
      .then((child) => {
        if (editor.isDestroyed) return;
        editor.commands.focus(clampPos(editor, at));
        insertBlock(editor, { type: 'subPage', attrs: { id: child.id, title: child.title } });
        setNotice(null);
      })
      .catch((error: unknown) => {
        if (!editor.isDestroyed) setNotice(error instanceof ApiError ? error.message : 'Could not make the sub-page.');
      });
  };

  /** "+" beside a block: a fresh line below it, with the block menu open. */
  const addBelow = (pos: number) => {
    if (!editor) return;
    const node = editor.state.doc.nodeAt(pos);
    if (!node) return;
    const after = pos + node.nodeSize;
    editor.chain().insertContentAt(after, { type: 'paragraph' }).focus(after + 1).run();
    setPalette({ at: after + 1 });
  };

  if (!live.synced || !editor) return <DocSkeleton />;

  // The design is the page's, like its settings: whoever may edit (not just
  // suggest), when it is not locked.
  const canDesign = formatting && !locked && page !== null;
  const sheet = page?.settings.layout === 'page';

  return (
    <div
      className={`oa-doc ${pageClasses(page?.settings)} ${designClasses(page?.settings)}`}
      data-doc-editable={formatting && !locked ? 'true' : 'false'}
    >
      <div className="oa-doc-status" role="status" aria-live="polite">
        {!editable && !addons && live.status !== 'refused' && <span className="oa-doc-pill">View only</span>}
        {locked && <span className="oa-doc-pill">🔒 Locked</span>}
        {addons?.status(editor, live)}
        <StatusText status={live.status} />
        {notice && <span className="oa-doc-notice">{notice}</span>}
        {editable && page && (
          <PageSettingsMenu
            page={page}
            onChange={(settings) => void updatePage({ settings })}
            onDesign={locked ? undefined : () => setDesign('brand')}
          />
        )}
        {design !== false && page && canDesign && (
          <PageDesignPanel
            artifactId={artifactId}
            page={page}
            focus={design}
            onChange={(settings) => void updatePage({ settings })}
            onApplied={replacePage}
            onClose={() => setDesign(false)}
          />
        )}
      </div>

      <div className="oa-doc-page">
        {page?.settings.watermark && <Watermark text={page.settings.watermark.text} />}
        <ContentsStrip items={contents} />
        {page?.settings.header && (
          <Letterhead header={page.settings.header} onEdit={canDesign ? () => setDesign('header') : undefined} />
        )}
        <PageTop page={page} editable={editable && !locked} onIcon={(icon) => void updatePage({ icon })} />
        <EditorContent editor={editor} />
        {page && <SubPages pages={page.children} shown={cardIds} />}
        {page?.settings.footer && (
          <PageFooterView text={page.settings.footer.text} onEdit={canDesign ? () => setDesign('footer') : undefined} />
        )}
        {page && !sheet && <Backlinks links={page.backlinks} />}
      </div>
      {page && sheet && page.backlinks.length > 0 && (
        <div className="oa-doc-after">
          <Backlinks links={page.backlinks} />
        </div>
      )}

      {formatting && !locked && (
        <>
          <BlockHandle
            editor={editor}
            onAddBelow={addBelow}
            onCommentBlock={hooks?.onCommentBlock}
            onAskAI={hooks?.onAskAI}
          />
          <SelectionToolbar
            editor={editor}
            linkRequest={linkRequest}
            onAskAI={hooks?.onAskAI}
            onComment={hooks?.onComment}
            onSuggest={hooks?.onSuggest}
          />
          <TableControls editor={editor} />
        </>
      )}
      {addons?.overlay(editor, live)}
      {formatting && !locked && slash && !palette && (
        <SlashMenu editor={editor} at={slash.from} query={slash.query} onRun={runCommand} onClose={() => setSlash(null)} />
      )}
      {formatting && !locked && palette && (
        <SlashMenu editor={editor} at={palette.at} query="" showSearch onRun={runCommand} onClose={() => setPalette(null)} />
      )}
      {formatting && !locked && emoji && !slash && <EmojiSuggest editor={editor} query={emoji} onClose={() => setEmoji(null)} />}
      {prompt && (
        <InsertPrompt
          editor={editor}
          at={prompt.at}
          need={prompt.need}
          currentId={artifactId}
          onInsert={insertFromPrompt}
          onSubPage={makeSubPage}
          onClose={() => setPrompt(null)}
        />
      )}
      {picker && (
        <div className="oa-floating" style={floatingAt(editor, picker.at)}>
          <EmojiPicker
            onPick={(glyph) => {
              editor.chain().focus(picker.at).insertContent(glyph).run();
              setPicker(null);
            }}
            onClose={() => setPicker(null)}
          />
        </div>
      )}

      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT[media]}
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          if (files.length) uploadRef.current(files, undefined, media);
        }}
      />
    </div>
  );
}

function StatusText({ status }: { status: LiveStatus }) {
  const text: Record<LiveStatus, string> = {
    connecting: 'Connecting…',
    saved: 'Saved',
    saving: 'Saving…',
    offline: 'Offline. Your changes will sync when you reconnect.',
    refused: 'You no longer have access to this doc.',
  };
  return <span className={`oa-doc-state oa-doc-state-${status}`}>{text[status]}</span>;
}

function DocSkeleton() {
  return (
    <div className="oa-doc" aria-busy="true" aria-label="Loading the doc">
      <div className="oa-doc-page">
        <div className="oa-skel oa-skel-title" />
        <div className="oa-skel" />
        <div className="oa-skel" />
        <div className="oa-skel oa-skel-short" />
      </div>
    </div>
  );
}

function filesIn(data: DataTransfer | null): File[] {
  if (!data) return [];
  return Array.from(data.files);
}

function floatingAt(editor: { view: { coordsAtPos: (pos: number) => { left: number; bottom: number } } }, at: number) {
  const coords = editor.view.coordsAtPos(at);
  return { position: 'fixed' as const, zIndex: 60, left: coords.left, top: Math.min(coords.bottom + 6, window.innerHeight - 340) };
}

/** A position remembered before a wait, kept inside the doc as it is now. */
function clampPos(editor: { state: { doc: { content: { size: number } } } }, at: number): number {
  return Math.max(0, Math.min(at, editor.state.doc.content.size));
}
