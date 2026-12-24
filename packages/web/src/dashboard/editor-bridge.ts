/**
 * How the editor reaches into the view without the view knowing about
 * editing: selection, live layout while dragging, and the pointer handlers
 * for moving and resizing. The viewer runs with no bridge.
 */

import { createContext, useContext, type PointerEvent as ReactPointerEvent } from 'react';
import type { Rect, Widget } from '@open-artifact/dashboard';

export type ResizeEdge = 'e' | 's' | 'se';

export interface EditorBridge {
  selectedId: string | null;
  select: (id: string | null) => void;
  /** Positions shown instead of the stored ones while a drag is in progress. */
  preview: Record<string, Rect>;
  startMove: (event: ReactPointerEvent, widget: Widget, grid: HTMLElement) => void;
  startResize: (event: ReactPointerEvent, widget: Widget, edge: ResizeEdge, grid: HTMLElement) => void;
  /** Ids a pending suggestion would change, to mark them. */
  touched?: ReadonlySet<string>;
  /** Inline rename of the dashboard title while editing. */
  rename?: (title: string) => void;
}

export const EditorBridgeContext = createContext<EditorBridge | null>(null);

export const useEditorBridge = () => useContext(EditorBridgeContext);
