/** Decks, wired into one app: the service the MCP tools and REST routes share, and its composer. */

import type { AppContext } from '../http/app.js';
import { DeckComposer } from './composer.js';
import { DeckService } from './service.js';

const services = new WeakMap<AppContext, DeckService>();
const composers = new WeakMap<AppContext, DeckComposer>();

export function decksOf(context: AppContext): DeckService {
  let service = services.get(context);
  if (!service) services.set(context, (service = new DeckService(context)));
  return service;
}

export function deckComposerOf(context: AppContext): DeckComposer {
  let composer = composers.get(context);
  if (!composer) composers.set(context, (composer = new DeckComposer(context, decksOf(context))));
  return composer;
}

export { DeckService } from './service.js';
