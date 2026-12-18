/** The "Add widget" menu: the catalogue by group, v1.1 types shown but not yet offered. */

import { useEffect, useRef, useState } from 'react';
import { WIDGET_INFO, WIDGET_TYPES, type WidgetType } from '@open-artifact/dashboard';
import { isCoreWidgetType } from '@open-artifact/dashboard/engine';
import { humanize } from './SchemaForm';

const GROUPS = ['numbers', 'charts', 'tables', 'content', 'controls'] as const;

export interface AddWidgetMenuProps {
  onAdd: (type: WidgetType, extra?: { artifactId?: string }) => void;
}

export function AddWidgetMenu({ onAdd }: AddWidgetMenuProps) {
  const [open, setOpen] = useState(false);
  const [embed, setEmbed] = useState(false);
  const [artifactId, setArtifactId] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const pick = (type: WidgetType) => {
    if (type === 'embed') return setEmbed(true);
    onAdd(type);
    setOpen(false);
  };

  return (
    <div className="oa-dash-menu-wrap" ref={box}>
      <button type="button" className="oa-dash-button is-primary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Add widget
      </button>
      {open && (
        <div className="oa-dash-popover oa-dash-menu" role="menu" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
          {GROUPS.map((group) => (
            <div key={group} className="oa-dash-menu-group">
              <div className="oa-dash-menu-title">{humanize(group)}</div>
              {WIDGET_TYPES.filter((t) => WIDGET_INFO[t].group === group).map((t) => {
                const ready = isCoreWidgetType(t);
                return (
                  <button
                    key={t}
                    type="button"
                    role="menuitem"
                    className="oa-dash-menu-item"
                    disabled={!ready}
                    title={WIDGET_INFO[t].use_when}
                    onClick={() => pick(t)}
                  >
                    <span>{humanize(t)}</span>
                    <span className="oa-dash-muted">{ready ? WIDGET_INFO[t].description : 'Coming soon'}</span>
                  </button>
                );
              })}
            </div>
          ))}
          {embed && (
            <form
              className="oa-dash-form-inline"
              onSubmit={(e) => {
                e.preventDefault();
                onAdd('embed', { artifactId: artifactId.trim() });
                setEmbed(false);
                setArtifactId('');
                setOpen(false);
              }}
            >
              <input className="oa-dash-input" aria-label="Artifact id to embed" placeholder="art_…" value={artifactId} onChange={(e) => setArtifactId(e.target.value)} autoFocus />
              <button type="submit" className="oa-dash-button">
                Embed
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
