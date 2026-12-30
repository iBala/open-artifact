/**
 * ⌘K: find any doc or artifact you can open, by title or by what it says.
 */

import { useEffect, useRef, useState } from 'react';
import { endpoints, type SearchHit } from '../api';
import { useRouter } from '../router';
import './search.css';
import { ArtifactTypeIcon } from './ArtifactTypeIcon';

/** Opens the palette from anywhere, such as the sidebar's Search row. */
export function openSearch(): void {
  window.dispatchEvent(new Event('oa:search'));
}

export function SearchPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const { navigate } = useRouter();
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // An editor that used ⌘K for a link has already claimed it.
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('oa:search', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('oa:search', onOpen);
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    let live = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      endpoints
        .search(query)
        .then(({ results }) => {
          if (!live) return;
          setHits(results);
          setActive(0);
        })
        .catch(() => live && setHits([]))
        .finally(() => live && setLoading(false));
    }, 120);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;

  const go = (hit: SearchHit) => {
    setOpen(false);
    navigate(`/a/${hit.slug}`);
  };

  return (
    <div className="oa-search-backdrop" onMouseDown={() => setOpen(false)}>
      <div className="oa-search" role="dialog" aria-label="Search" onMouseDown={(event) => event.stopPropagation()}>
        <div className="oa-search-input">
          <span aria-hidden="true">⌕</span>
          <input
            autoFocus
            value={query}
            placeholder="Search docs and artifacts"
            aria-label="Search docs and artifacts"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setOpen(false);
              else if (event.key === 'ArrowDown') setActive((i) => Math.min(i + 1, hits.length - 1));
              else if (event.key === 'ArrowUp') setActive((i) => Math.max(i - 1, 0));
              else if (event.key === 'Enter' && hits[active]) go(hits[active]);
              else return;
              event.preventDefault();
            }}
          />
          <kbd>esc</kbd>
        </div>
        <p className="oa-search-label">{query.trim() ? 'Results' : 'Recent'}</p>
        <ul ref={list} role="listbox" aria-label="Results">
          {hits.map((hit, index) => (
            <li key={hit.id}>
              <button
                type="button"
                role="option"
                aria-selected={index === active}
                onMouseEnter={() => setActive(index)}
                onClick={() => go(hit)}
              >
                <span className="oa-search-icon" aria-hidden="true">
                  {hit.icon ? hit.icon : <ArtifactTypeIcon type={hit.type} />}
                </span>
                <span className="oa-search-text">
                  <span className="oa-search-title">{hit.title}</span>
                  {hit.snippet && <span className="oa-search-snippet">{hit.snippet}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {!loading && hits.length === 0 && (
          <p className="oa-search-empty">{query.trim() ? `Nothing you can open mentions “${query.trim()}”.` : 'Nothing here yet.'}</p>
        )}
      </div>
    </div>
  );
}
