import { descriptorMap, SOURCE_DESCRIPTORS } from '../shared/web/sourceDescriptors';
import type { SourceKind } from '../source/contract';

/** Product defaults measured from a completed check, not a promise of completion latency. */
export const SOURCE_SYNC_CADENCE_MS: Record<SourceKind, number> = descriptorMap(
  (kind) => SOURCE_DESCRIPTORS[kind].cadenceMs,
);
