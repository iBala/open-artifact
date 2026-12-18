/**
 * The dashboard dev page (dashboard-dev.html): the fixture in the viewer and
 * the editor, with filters in the address. Development only: Vite serves it
 * from the dev server, and the production build only builds index.html.
 *
 * Open http://localhost:5173/dashboard-dev.html (add ?rows=10000, ?edit=1, ?dark=1).
 */

import { StrictMode, useCallback, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { planOps, type DashboardOp } from '@open-artifact/dashboard';
import { DashboardView } from '../DashboardView';
import { DashboardEditor } from '../editor/DashboardEditor';
import { useDashboardFilters } from '../filters/useDashboardFilters';
import { purchaseOrderDashboard } from './fixture';
import '../../styles.css';

const params = new URLSearchParams(window.location.search);
const count = Number(params.get('rows') ?? 2000);
if (params.get('dark')) document.documentElement.dataset.theme = 'dark';
const author = { id: 'u:dev', kind: 'user' as const, name: 'Dev' };

function App() {
  const fixture = useMemo(() => purchaseOrderDashboard(count), []);
  const [structure, setStructure] = useState(fixture.structure);
  const [editing, setEditing] = useState(params.get('edit') === '1');
  const [ms, setMs] = useState<number | null>(null);
  const data = useMemo(() => ({ 'd:po': fixture.rows }), [fixture]);
  const filters = useDashboardFilters(structure.filters);

  const onOps = useCallback((ops: DashboardOp[]) => {
    setStructure((s) => {
      const result = planOps(s, ops, { mode: 'direct', author });
      if (!result.ok) console.warn(result.errors);
      return result.ok ? result.structure : s;
    });
  }, []);

  const actions = (
    <>
      {ms !== null && <span className="oa-dash-muted">computed in {ms.toFixed(1)} ms</span>}
      <button type="button" className="oa-dash-button" onClick={() => setEditing((e) => !e)}>
        {editing ? 'Done' : 'Edit'}
      </button>
    </>
  );
  const common = { structure, data, filters, headerActions: actions, onValues: (s: { ms: number | null }) => setMs(s.ms) };
  return editing ? <DashboardEditor {...common} onOps={onOps} author={author} /> : <DashboardView {...common} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
