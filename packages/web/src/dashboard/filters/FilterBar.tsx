/** The filters placed at the top of a dashboard, and a way back to the defaults. */

import { effectiveFilterValue, type FilterValues } from '@open-artifact/dashboard/engine';
import type { StoredFilter } from '@open-artifact/dashboard';
import { FilterControl } from './FilterControl';
import type { ViewContext } from '../widgets/types';

export interface FilterBarProps {
  filters: StoredFilter[];
  values: FilterValues;
  context: Pick<ViewContext, 'setFilter' | 'filterChoices'>;
  onReset?: () => void;
}

export function FilterBar({ filters, values, context, onReset }: FilterBarProps) {
  const top = filters.filter((f) => (f.placement ?? 'top') === 'top');
  if (top.length === 0) return null;
  const changed = Object.keys(values).some((id) => top.some((f) => f.id === id));
  return (
    <div className="oa-dash-filterbar" role="group" aria-label="Filters">
      {top.map((filter) => (
        <FilterControl
          key={filter.id}
          filter={filter}
          value={effectiveFilterValue(filter, values)}
          choices={filter.type === 'select' || filter.type === 'multi_select' ? context.filterChoices(filter) : []}
          onChange={(value) => context.setFilter(filter.id, value)}
        />
      ))}
      {changed && onReset && (
        <button type="button" className="oa-dash-link oa-dash-filter-reset" onClick={onReset}>
          Reset filters
        </button>
      )}
    </div>
  );
}
