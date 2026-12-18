import { ARTIFACT_TYPES, type ArtifactType } from '@open-artifact/shared';
import { viewOf } from './types/registry';

/** The one-letter badge that tells artifact types apart in lists. */
export const TYPE_LETTER = Object.fromEntries(ARTIFACT_TYPES.map((type) => [type, viewOf(type).letter])) as Record<
  ArtifactType,
  string
>;
