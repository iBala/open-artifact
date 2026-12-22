/** The deck endpoints as openapi.ts describes them. Request bodies come from the same Zod schemas the routes and the MCP tools validate with. */

import type { ZodObject, ZodType } from 'zod';
import { DECK_INPUTS_DOCUMENTED, type DeckToolName } from './inputs.js';
import { DECK_ROUTE_BODIES } from '../http/routes/decks.js';

interface DeckOperation {
  summary: string;
  description?: string;
  auth: 'required' | 'optional' | 'none';
  responses: Record<string, string>;
  requestBody?: ZodType;
}

/** A tool's input as a REST body: the deck comes from the path. */
const bodyOf = (tool: DeckToolName, ...omit: string[]): ZodType =>
  (DECK_INPUTS_DOCUMENTED[tool] as ZodObject).omit(Object.fromEntries(['deck', ...omit].map((key) => [key, true])) as never);

const READ_ERRORS = { '404': 'No such deck you can open', '400': 'Not a deck, or a bad parameter' };
const WRITE_ERRORS = {
  '400': 'A bad input or op, with errors naming each one and what to do',
  '401': 'Not signed in',
  '403': 'Not allowed to change it, or not directly',
  '404': 'No such deck you can open',
};

export const DECK_API_OPERATIONS: Record<string, DeckOperation> = {
  'GET /api/v1/decks/guide': {
    summary: 'The guide to making decks (deck_guide)',
    description: 'Layouts and their slots, elements, themes, operations and what makes a slide work.',
    auth: 'none',
    responses: { '200': '{ text }' },
  },
  'GET /api/v1/decks/templates': {
    summary: 'Deck templates (list_deck_templates)',
    description: 'The gallery, then your own. Each has its first four slides as a preview.',
    auth: 'optional',
    responses: { '200': '{ templates: [{ id, title, description, source, slide_count, theme, preview }] }' },
  },
  'DELETE /api/v1/decks/templates/:templateId': {
    summary: 'Delete a deck template of your own',
    auth: 'required',
    responses: { '204': 'Deleted', '401': 'Not signed in', '404': 'No such template of yours' },
  },
  'POST /api/v1/decks': {
    summary: 'Create a deck (create_deck)',
    description: 'Empty, or from slides, a Markdown outline or a template. Private until shared.',
    auth: 'required',
    requestBody: DECK_INPUTS_DOCUMENTED.create_deck,
    responses: { '201': '{ id, url, title, revision, version, slides, warnings }', ...WRITE_ERRORS },
  },
  'POST /api/v1/decks/compose': {
    summary: 'Write a new deck with the AI (compose_deck)',
    description: 'A preview (ops, summary, warnings and the deck) unless apply is true, which creates it.',
    auth: 'required',
    requestBody: bodyOf('compose_deck', 'slides'),
    responses: { '200': '{ dry_run, deck, title, mode, ops, summary, warnings, attempts, ... }', ...WRITE_ERRORS },
  },
  'GET /api/v1/decks/:id': {
    summary: 'Read a deck (read_deck)',
    description: 'Slides and elements with their ids, theme, revision, and for people who may comment, notes, suggestions and layout problems. ?detail=outline, ?slides=s:one,s:two.',
    auth: 'optional',
    responses: { '200': '{ id, url, title, revision, access, slides, ... }', ...READ_ERRORS },
  },
  'GET /api/v1/decks/:id/state': {
    summary: 'The whole deck, for showing it',
    description: 'What @open-artifact/deck renders. People who can only view get no notes, suggestions or skipped slides.',
    auth: 'optional',
    responses: { '200': '{ id, access, version, revision, deck }', ...READ_ERRORS },
  },
  'DELETE /api/v1/decks/:id': {
    summary: 'Delete a deck (delete_deck)',
    description: 'Permanent. Needs ?confirm=true and to own it.',
    auth: 'required',
    responses: { '200': '{ deleted, id }', ...WRITE_ERRORS },
  },
  'POST /api/v1/decks/:id/ops': {
    summary: 'Change a deck (edit_deck)',
    description: 'A batch of operations that lands whole or not at all. mode "suggest" (default) holds it for a person to accept.',
    auth: 'required',
    requestBody: bodyOf('edit_deck'),
    responses: { '200': '{ ok, mode, applied, revision, created, slides, summary, warnings, suggestion_id? }', ...WRITE_ERRORS, '409': 'The deck changed since base_revision' },
  },
  'POST /api/v1/decks/:id/compose': {
    summary: 'Change a deck with the AI (compose_deck)',
    description: "A preview unless apply is true; applied, it arrives as a suggestion unless the deck's AI setting is direct.",
    auth: 'required',
    requestBody: bodyOf('compose_deck', 'title', 'folder_id'),
    responses: { '200': '{ dry_run, mode, ops, summary, warnings, suggestion_id?, ... }', ...WRITE_ERRORS },
  },
  'POST /api/v1/decks/:id/images': {
    summary: 'Upload a picture for a deck (add_deck_image)',
    description: 'The body is the raw bytes; ?filename= names it. Use the returned src in an image element.',
    auth: 'required',
    responses: { '201': '{ id, src, bytes, content_type }', ...WRITE_ERRORS, '413': 'Larger than this instance allows' },
  },
  'POST /api/v1/decks/:id/brand': {
    summary: 'Apply a brand to a deck',
    description: "The brand's colour, font, logo and footer, as a theme change.",
    auth: 'required',
    requestBody: DECK_ROUTE_BODIES.brand,
    responses: { '200': '{ ok, revision, ... }', ...WRITE_ERRORS },
  },
  'POST /api/v1/decks/:id/template': {
    summary: 'Save a deck as a template of your own',
    auth: 'required',
    requestBody: DECK_ROUTE_BODIES.template,
    responses: { '201': '{ id, title }', ...WRITE_ERRORS },
  },
  'GET /api/v1/decks/:id/versions': {
    summary: "A deck's versions (list_deck_versions)",
    description: 'Needs comment access: earlier versions hold notes and slides that were removed since.',
    auth: 'optional',
    responses: { '200': '{ id, current, versions }', '403': 'You can only view it', ...READ_ERRORS },
  },
  'GET /api/v1/decks/:id/versions/:version': {
    summary: 'The deck as it was at a version',
    auth: 'optional',
    responses: { '200': '{ version, deck }', '403': 'You can only view it', ...READ_ERRORS },
  },
  'POST /api/v1/decks/:id/versions/label': {
    summary: 'Name a version (label_deck_version)',
    description: 'Without a version, the deck as it stands.',
    auth: 'required',
    requestBody: bodyOf('label_deck_version'),
    responses: { '200': '{ version }', ...WRITE_ERRORS },
  },
  'POST /api/v1/decks/:id/versions/:version/restore': {
    summary: 'Restore a version (restore_deck_version)',
    description: 'Puts it back as a new version. Needs edit access.',
    auth: 'required',
    responses: { '200': '{ restored_from, version, revision }', ...WRITE_ERRORS },
  },
  'POST /api/v1/decks/:id/duplicate': {
    summary: 'Duplicate a deck (duplicate_deck)',
    description: 'A private copy of your own, pictures included, without comments or suggestions.',
    auth: 'required',
    requestBody: bodyOf('duplicate_deck'),
    responses: { '201': '{ id, url, title, revision, slides }', ...WRITE_ERRORS },
  },
};
