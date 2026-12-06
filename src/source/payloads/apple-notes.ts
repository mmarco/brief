/** apple-notes source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import { requireSource, key, optionalDate, nullableText, type PayloadFields } from '../checks';
import type { BasePayload } from './base';
export type AppleNotesPayload = BasePayload & {
  source: 'apple-notes';
  storeEpoch: string;
  accountKey: string;
  folderKey: string | null;
  folderName: string | null;
  folderParentKey: string | null;
  pinned: boolean;
  createdAt: number | null;
  modifiedAt: number | null;
};
/** The `apple-notes` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateAppleNotesPayload(value: PayloadFields): asserts value is PayloadFields & AppleNotesPayload {
  key(value.storeEpoch);
  key(value.accountKey);
  nullableText(value.folderKey);
  nullableText(value.folderName);
  nullableText(value.folderParentKey);
  requireSource(
    value.folderKey !== null || (value.folderName === null && value.folderParentKey === null),
    'orphan-folder-metadata',
  );
  requireSource(typeof value.pinned === 'boolean', 'invalid-note-pinned');
  optionalDate(value.createdAt);
  optionalDate(value.modifiedAt);
}
