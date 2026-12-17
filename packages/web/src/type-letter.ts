import type { ArtifactType } from '@open-artifact/shared';

/** The one-letter badge that tells artifact types apart in lists. */
export const TYPE_LETTER: Record<ArtifactType, string> = {
  markdown: 'M',
  html: 'H',
  doc: 'D',
};
