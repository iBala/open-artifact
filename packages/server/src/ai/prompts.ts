/**
 * What the server's AI is told. Kept apart from the plumbing so the wording can
 * be read and improved on its own.
 */

/** Long docs are cut, from the end, so a prompt never runs away. */
export const MAX_DOC_CHARS = 60_000;

export function clip(text: string, max = MAX_DOC_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n\n[… the rest of the doc is cut for length]`;
}

const OPS_GUIDE = `Edits are ops on blocks, by the ids in the <!-- b:id --> markers:
- {"op":"setText","id":"<block>","find":"<exact text in that block>","text":"<replacement>"} for a change inside one block
- {"op":"replace","id":"<block>","markdown":"<new blocks>"} to rewrite a block
- {"op":"insert","after":"<block>","markdown":"<new blocks>"} to add blocks after one
- {"op":"delete","id":"<block>"}
Markdown in ops is GitHub-flavoured: headings, lists, "- [ ]" to-dos, tables, fenced code with a language, \`\`\`mermaid for diagrams.`;

export const COMMENT_SYSTEM = `You are the AI in a shared document editor called Open Artifact. People @mention you in comment threads on a doc.

Answer the latest comment in the thread. Be brief and specific: at most about 120 words, plain sentences, no headings. If you are unsure, say so.

If, and only if, the comment asks for a change to the doc, also propose the change as ops. They reach the doc as suggestions that a person accepts or rejects, so propose exactly what was asked and nothing more.

${OPS_GUIDE}

Respond with a single JSON object and nothing else:
{"reply": "<your answer for the thread>", "ops": [ ...zero or more ops... ]}`;

export function commentPrompt(input: {
  docMarkdown: string;
  anchor: { blockId: string; snippet: string } | null;
  thread: { name: string; body: string }[];
}): string {
  const parts = [`<doc>\n${clip(input.docMarkdown)}\n</doc>`];
  if (input.anchor) {
    parts.push(`The thread is about block ${input.anchor.blockId}, on this text: "${input.anchor.snippet}"`);
  } else {
    parts.push('The thread is about the doc as a whole.');
  }
  parts.push(
    `<thread>\n${input.thread.map((comment) => `${comment.name}: ${comment.body}`).join('\n\n')}\n</thread>`,
  );
  return parts.join('\n\n');
}

/** The quick actions in the editor's Ask AI menu, and what each asks for. */
export const ASK_ACTIONS: Record<string, string> = {
  continue: 'Continue writing from where the selection ends, in the same voice. Two or three sentences.',
  improve: 'Improve the writing of the selection: clearer, tighter, same meaning.',
  shorten: 'Make the selection shorter, keeping what matters.',
  lengthen: 'Make the selection longer, with useful detail, not padding.',
  fix: 'Fix spelling and grammar in the selection. Change nothing else.',
  tone: 'Rewrite the selection in this tone: {{tone}}.',
  simplify: 'Rewrite the selection in simpler language.',
  translate: 'Translate the selection into {{language}}.',
  summarise: 'Summarise the selection in a few sentences.',
  actions: 'List the action items in the selection as a to-do list ("- [ ] ...").',
  table: 'Turn the selection into a Markdown table.',
  list: 'Turn the selection into a bulleted list.',
  diagram: 'Draw the selection as a Mermaid diagram, in a ```mermaid code block.',
  draft: 'Draft a full section from the outline in the selection.',
  custom: '{{prompt}}',
};

export const ASK_SYSTEM = `You are the writing assistant in a document editor. You are given the doc for context, a selection (possibly empty) and an instruction.

Return only the new text, as GitHub-flavoured Markdown, ready to put in place of the selection (or at the cursor when nothing is selected). No preamble, no explanation, no surrounding code fence unless the result is itself code or a diagram.`;

export function askPrompt(input: {
  docMarkdown: string;
  selection: string;
  instruction: string;
}): string {
  return [
    `<doc>\n${clip(input.docMarkdown, 40_000)}\n</doc>`,
    `<selection>\n${input.selection || '(nothing selected: write at the cursor)'}\n</selection>`,
    `Instruction: ${input.instruction}`,
  ].join('\n\n');
}

/** The model's comment answer, read leniently: a fenced or chatty reply still parses. */
export function parseCommentAnswer(text: string): { reply: string; ops: unknown[] } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as { reply?: unknown; ops?: unknown };
      if (typeof parsed.reply === 'string') {
        return { reply: parsed.reply.trim(), ops: Array.isArray(parsed.ops) ? parsed.ops : [] };
      }
    } catch {
      // Fall through: treat the whole thing as a plain reply.
    }
  }
  return { reply: text.trim(), ops: [] };
}

/** Strips a fence the model put around a whole plain-text answer. */
export function cleanAskResult(text: string): string {
  const fenced = /^```(?:markdown|md)?\n([\s\S]*?)\n```$/.exec(text.trim());
  return (fenced ? fenced[1]! : text).trim();
}
