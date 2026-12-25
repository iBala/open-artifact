/**
 * Read-only viewer for public or view-only Spreadsheet links.
 */

import { SheetWorkspace } from './SheetPage.js';
import type { ReaderProps } from '../types/registry.js';

export default function SheetReader(props: ReaderProps) {
  return (
    <SheetWorkspace
      artifactId={props.artifactId}
      title="Spreadsheet"
      canEdit={false}
      liveEnabled={false}
      person={null}
    />
  );
}
