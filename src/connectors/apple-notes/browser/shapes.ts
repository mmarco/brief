/**
 * The answer forms of the iCloud Notes calls (CloudKit web services), as the real web app received them on 2026-12-06.
 * `changes/zone` gives the records of the `Notes` zone after a sync token, and a record that no longer exists as
 * `{ recordName, deleted: true }`. A field is `{ type, value }`; an `ENCRYPTED_BYTES` value is base64 of plain bytes
 * on the web (the service decrypts it), so a title is UTF-8 and a body is the gzip of the Notes protobuf.
 */
import { z } from 'zod';

const field = z.object({ type: z.string().max(40).optional(), value: z.unknown() }).passthrough();

export const ckRecordShape = z
  .object({
    recordName: z.string().min(1).max(300),
    recordType: z.string().max(80).optional(),
    deleted: z.boolean().optional(),
    fields: z.record(z.string(), field).optional(),
    serverErrorCode: z.string().max(80).optional(),
  })
  .passthrough();
export type CkRecord = z.infer<typeof ckRecordShape>;

/**
 * The frame of a `changes/zone` answer: 1 zone with its paging fields. Each record is checked on its own
 * (`ckRecordShape`, make-source-imports-resilient 14.2), so 1 record of another form fails only that record.
 */
export const ckZoneChangesShape = z.object({
  zones: z
    .array(
      z
        .object({
          syncToken: z.string().min(1).max(4000).optional(),
          moreComing: z.boolean().optional(),
          records: z.array(z.unknown()).max(5000).optional(),
          serverErrorCode: z.string().max(80).optional(),
        })
        .passthrough(),
    )
    .length(1),
});

/** The frame of a `records/lookup` answer. Each record is checked on its own. */
export const ckLookupShape = z.object({ records: z.array(z.unknown()).max(500) });

/** The record name of a raw record, or null when it has none. */
export function ckRecordName(raw: unknown): string | null {
  const name = raw !== null && typeof raw === 'object' ? (raw as { recordName?: unknown }).recordName : undefined;
  return typeof name === 'string' && name.length > 0 && name.length <= 300 ? name : null;
}

export const ckReferenceShape = z.object({ recordName: z.string().min(1).max(300) }).passthrough();
export const ckAssetShape = z
  .object({ downloadURL: z.string().min(1).max(4000), size: z.number().optional() })
  .passthrough();
