# Docs M6: converting Markdown to docs on production

Run this once, after the Docs release is deployed and healthy. Every step is run
by a person. Nothing here runs automatically.

Production is one container on the box, configured from `/opt/open-artifact/`. There is
no source checkout and no CD. Commands run inside the container use the image's built
`dist/`, so `node dist/ops/cli.js` is the entry point.

## 1. Back up

Back up before anything touches the data:

```sh
docker run --rm -v open-artifact_artifacts-data:/data:ro -v /opt/open-artifact/backups:/backups \
  alpine:3.20 sh -c "apk add sqlite; sqlite3 /data/open-artifact.db '.backup /backups/pre-docs-convert.db'"
```

Check that the backup exists and opens:

```sh
sqlite3 /opt/open-artifact/backups/pre-docs-convert.db 'select count(*) from artifacts;'
```

## 2. Dry run on a copy

Work on a copy, never the live file:

```sh
cp /opt/open-artifact/backups/pre-docs-convert.db /opt/open-artifact/backups/convert-dry-run.db
docker run --rm -v /opt/open-artifact/backups:/work -e DATABASE_PATH=/work/convert-dry-run.db \
  open-artifact:latest node dist/ops/cli.js convert-markdown-to-docs --dry-run --report /work/convert-report.json
```

The command prints a summary and writes the full report as JSON.

## 3. Read the report

- **Would convert:** these artifacts convert with no lost words, and their text reads
  back to itself.
- **Left as Markdown:** each item gives its reason. The usual reasons are raw HTML,
  which would show as literal tags, and words a doc cannot hold. These items stay
  Markdown and keep working exactly as before. Fix by hand any that matter, or leave
  them.
- **Converted with notes:** each note is something safe to accept, such as an unsafe
  link that keeps its text but loses its target.
- **Comments:** "moved onto blocks" counts threads that now sit on the block holding
  their passage. "Kept on the whole doc" counts threads whose passage could not be
  found. They are not lost; they show as comments on the doc, with the quoted text.

Stop here if the numbers look wrong. Nothing has changed yet.

## 4. Real run

Run against the live database while the app is up. The conversion is one transaction per
artifact, and it skips any artifact that changed since it was checked.

```sh
docker compose -f /opt/open-artifact/docker-compose.yml --project-directory /opt/open-artifact \
  exec app node dist/ops/cli.js convert-markdown-to-docs --report /tmp/convert-report.json
```

To go slowly, add `--limit 10` and run it several times. Use `--id art_…` for one
artifact. Running it again only picks up what is still Markdown, so it is safe to repeat.

## 5. Make new Markdown publishes docs

Add this to `/opt/open-artifact/.env`, then recreate the app container the usual way.
The user runs the promote step themselves; see the deploy procedure.

```
MARKDOWN_PUBLISHES_AS_DOC=true
```

From then on, Markdown published by the CLI, the API or an agent becomes a doc. HTML is
unchanged.

## 6. Check

- Open three converted docs, one with comments, in the browser. Each should open in the
  editor with its text, history and comment threads.
- Publish a Markdown file with the CLI. It should open as a doc.
- Open one artifact that was left as Markdown. It should render as before.

## Rolling back

- **The conversion:** restore the backup from step 1, which undoes it entirely. Do this
  only if no one has edited since, because restoring also discards their edits.
- **New publishes:** to stop Markdown becoming docs, remove `MARKDOWN_PUBLISHES_AS_DOC`
  from `.env` and recreate the container.

## Before running

The production image must include the built `@open-artifact/doc` package, because the
server and the ops command import it. Check that `docker run --rm open-artifact:latest
node -e "import('@open-artifact/doc')"` exits cleanly.
