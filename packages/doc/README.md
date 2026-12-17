# @open-artifact/doc

The doc type's schema and conversions. The server (headless) and the web editor
both import from here, so they share one schema.

- `docExtensions({ collaboration })`: the Tiptap extension list.
- `getDocSchema()`: the ProseMirror schema.
- `markdownToDoc` / `parseMarkdown`, and `docToMarkdown(json, { withIds, suggestions })`.
- `docToYDoc`, `yDocToDoc`, `applyDocToYDoc` / `applyMarkdownToYDoc`. These are minimal
  diffs into a live Y.Doc. The Y fragment is `"default"`.
- `extractTitle`, `plainText`, `sanitizeDoc`, `isSafeHref`, `isSafeImageSrc`.
- `suggest/`: `suggestInsert` and `suggestDelete` marks, commands, and the suggest-mode plugin.

## How it converts

The converter is `@tiptap/markdown`, which uses the same extension list as the schema.
It runs in Node with no DOM.

Every top-level block carries a `blockId`. Ids are left out of Markdown unless
`withIds: true` asks for them. With it, a `<!-- b:id -->` line comes before each block,
and parsing reads those lines back. An agent can therefore edit the Markdown and send it
back without losing ids.

The test corpus in `test/corpus` is checked on every run:
- Markdown → doc → Markdown is stable after the first pass.
- No words are lost.
- The Y.Doc round-trip is exact.
- Ids survive.

## Known normalisations and losses

- **Tables:** columns are padded to equal width, and alignment markers stay.
- **Bare URLs** become explicit links: `[url](url)`.
- **`***` and `___`** rules become `---`.
- **Formatting inside inline code is lost:** inline code excludes other marks, so
  `` *`x`* `` keeps the code and drops the italic.
- **Bold around a link** is written inside it: `**[a](u)**` becomes `[**a**](u)`.
- **Unneeded escapes** are dropped, for example `\#` mid-sentence. `<` and `>` in text are
  written as `&lt;` and `&gt;`.
- **Empty paragraphs** are dropped from plain Markdown. They are kept when ids are written.
- **Pending suggestions** are not in the Markdown by default, which shows the accepted
  text. `suggestions: 'accept'` shows the text as if every suggestion were accepted.
- **Unsafe content is dropped and counted** by `parseMarkdown`: links other than http,
  https, mailto, tel or in-app paths, and images other than http(s) or `/api/assets/`.
