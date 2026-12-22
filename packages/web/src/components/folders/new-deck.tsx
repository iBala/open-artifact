/**
 * Asking for a new deck from anywhere in the shell. The gallery and the slide
 * renderer it draws with load the first time somebody asks.
 */

import { Suspense, lazy, useEffect, useState } from 'react';

const NewDeck = lazy(() => import('../../deck/NewDeckHost'));
const NEW_DECK_EVENT = 'oa:new-deck';

export interface NewDeckRequest { folderId: string | null }

export function requestNewDeck(folderId: string | null = null): void {
  window.dispatchEvent(new CustomEvent<NewDeckRequest>(NEW_DECK_EVENT, { detail: { folderId } }));
}

export function NewDeckHost() {
  const [request, setRequest] = useState<NewDeckRequest | null>(null);
  useEffect(() => {
    const onRequest = (event: Event) => setRequest((event as CustomEvent<NewDeckRequest>).detail);
    window.addEventListener(NEW_DECK_EVENT, onRequest);
    return () => window.removeEventListener(NEW_DECK_EVENT, onRequest);
  }, []);
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <NewDeck request={request} onClose={() => setRequest(null)} />
    </Suspense>
  );
}
