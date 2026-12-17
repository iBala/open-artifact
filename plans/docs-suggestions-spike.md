# Spike: suggestion marks (Docs M1, slice 8)

**Verdict: go.** Text-level suggestions built as our own two Tiptap marks work over Yjs,
including two people suggesting at once. There is no need for Tiptap's paid extension.
The code is in `packages/doc/src/suggest/`, and the tests are in
`packages/doc/test/suggest.test.ts` (12 tests).

## What was built

- **Two marks, `suggestInsert` and `suggestDelete`.** Attributes: `id`, `authorId`,
  `authorKind` (`user`, `ai` or `agent`), `authorName`, `createdAt` and `threadId`. They
  render as `<ins>` and `<del>` with `data-*` attributes.
- **Commands:**
  - `suggestInsertText`: typing over a selection becomes a deletion followed by an
    insertion. Consecutive typing keeps one id, and surrounding bold and links are kept.
  - `suggestDeleteRange`: deleting your own pending text removes it for real; text that is
    already struck is skipped.
  - `decideSuggestions(state, id | ids | 'all', 'accept' | 'reject')`.
  - `listSuggestions`.
- **Plugin `suggestModePlugin`:** `handleTextInput` and Backspace/Delete. It is turned on
  or off through transaction meta.
- **Markdown snapshot:** by default it shows the accepted text, with pending insertions
  left out and pending deletions kept.

## Verified over Yjs

The test setup is two headless clients, each with its own Y.Doc, bound through y-tiptap's
`updateYFragment`. After they sync:
- Suggestions in different blocks both survive, and each can be accepted or rejected on
  its own. Both copies converge.
- Suggestions from two authors in the same sentence both survive, and accepting all of
  them gives the expected text.
- A direct edit and a suggestion in the same paragraph merge.

## Limits found

1. **Overlapping deletions collapse to one author.** If two people strike the same text,
   Yjs keeps one `suggestDelete` mark (last writer wins). The text still converges and
   can still be decided; only one author is credited. This is acceptable for v1. The fix,
   if we need one, is to key the mark by author, which y-prosemirror supports as
   "overlapping marks".
2. **Structural edits apply directly in suggest mode.** That covers Enter, joining blocks,
   paste, drag, turning a block into another type, and table and list operations. Next
   step: block-level suggestions as a node attribute (`suggest: { kind: 'insert' |
   'delete', … }`) on top-level blocks, plus an intercept for paste. Backspace at the
   start of a block is swallowed in suggest mode rather than joining blocks.
3. **Format-only suggestions** (making text bold, say) are not done. Same plan: a
   `suggestFormat` mark that records the intended mark change.
4. **Agent ops.** `edit_doc` should build suggestions with these same commands on the
   server, through a headless `EditorState`, then commit with `updateYFragment` through
   Hocuspocus's direct connection. The two-client test proves this path.

## Recommendation

Ship text-level suggest mode in M3 on these marks. Add block-level and paste suggestions
before the launch demo. Keep "last writer wins" on overlapping deletions unless people
notice it.
