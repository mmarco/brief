/**
 * Apple Notes acquisition through the account's signed-in iCloud web app (add-browser-session-sources D5, D5a, D7,
 * D8, task 11.4). The client calls the Notes app's own CloudKit service from inside the app's page
 * (`createIcloudSession`): `changes/zone` for every change of the `Notes` zone after a sync token, and `records/lookup`
 * for a folder that a note names. A body that CloudKit keeps as an asset downloads from its signed address.
 *
 * Read only: every request is checked against `ICLOUD_NOTES_CALLS` before it starts. The client never modifies a
 * record and never creates a subscription. A lost session throws `BrowserSignInNeededError`; an answer of another form
 * throws `BrowserNeedsUpdateError`. With Advanced Data Protection on and no web keys, CloudKit refuses the zone:
 * `IcloudDataProtectedError`, and nothing is stored.
 *
 * Item faults (make-source-imports-resilient 14.2): the zone answer is checked record by record. A record with a
 * per-record error, a record of another form, and a body asset that iCloud refuses (4xx) or does not give (5xx after
 * the retries) are changes of kind `unreadable`, so that the connector sets that note aside and the page commits. A
 * zone answer of another form still throws `BrowserNeedsUpdateError`.
 */
import { createHash } from 'node:crypto';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import {
  assetAllowed,
  createIcloudSession,
  IcloudDataProtectedError,
  IcloudUnavailableError,
  type IcloudSession,
} from '../../../shared/node/browser-session/icloud';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseItems } from '../../../shared/node/browser-session/shape';
import type { JsonValue } from '../../../source/contract';
import { canonical } from '../../../source/fingerprint';
import type { IcloudNoteChange, IcloudNotesReads } from '../source-client';
import {
  ckAssetShape,
  ckLookupShape,
  ckRecordName,
  ckRecordShape,
  ckReferenceShape,
  ckZoneChangesShape,
  type CkRecord,
} from './shapes';

const NOTES_DB = '/database/1/com.apple.notes/production/private';
/** The CloudKit calls that Notes acquisition may make. None of them changes a record. */
export const ICLOUD_NOTES_CALLS: readonly string[] = Object.freeze([
  `POST ${NOTES_DB}/changes/zone`,
  `POST ${NOTES_DB}/records/lookup`,
]);
/** Records of 1 zone page. */
export const ICLOUD_NOTES_PAGE = 100;
/** The folders that the Notes app keeps without a title record. */
const BUILT_IN_FOLDERS: Readonly<Record<string, string>> = {
  'DefaultFolder-CloudKit': 'Notes',
  'TrashFolder-CloudKit': 'Recently Deleted',
};
/** Errors of a zone sync whose token the provider no longer knows: the walk starts again. */
const TOKEN_EXPIRED = new Set(['SYNC_TOKEN_EXPIRED', 'FULL_RESET_NEEDED', 'CHANGE_TOKEN_EXPIRED']);
/** Errors of a zone that the web cannot read without the Advanced Data Protection keys. */
const PROTECTED = new Set(['ZONE_NOT_FOUND', 'ACCESS_DENIED', 'AUTHENTICATION_REQUIRED', 'NOT_AUTHENTICATED']);
/** The code of a note that the zone gave with an error or in another form, or whose body iCloud refused. */
export const NOTE_UNREADABLE = 'apple-notes-note-unreadable';
/** The code of a note whose body asset answered 5xx after the session's retries. */
export const NOTE_UNAVAILABLE = 'apple-notes-note-unavailable';
/** The session's label of its own errors; an asset download that is not 200 throws `BrowserNeedsUpdateError` with it. */
const WHERE = 'icloud.notes';

export interface IcloudNotesClientOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The Apple Account's address. */
  account: string;
  beforeRequest?: () => void;
}

type CkField = NonNullable<CkRecord['fields']>[string];
/** The fields that hold a note's content. A Note record with none of them, and no `Crypto*` field, has changed form. */
const NOTE_CONTENT = ['TitleEncrypted', 'TextDataEncrypted', 'TextDataAsset'];

/** A field of 1 record has another form. The client turns it into an `unreadable` change of that record. */
class RecordFormError extends Error {
  constructor() {
    super('the record has another form');
    this.name = 'RecordFormError';
  }
}

/** The plain bytes of an `ENCRYPTED_BYTES` field, null when the record has no such field. Another form throws. */
function bytesOf(field: CkField | undefined): Buffer | null {
  if (field === undefined) return null;
  if (field.type !== 'ENCRYPTED_BYTES' || typeof field.value !== 'string') throw new RecordFormError();
  return Buffer.from(field.value, 'base64');
}

/** A 5xx after the session's retries: no answer within the time limit and a slow-down (503) are not of 1 item. */
function serverFailed(error: unknown): boolean {
  return (
    error instanceof IcloudUnavailableError &&
    !error.timedOut &&
    error.status !== null &&
    error.status >= 500 &&
    error.status !== 503
  );
}
const text = (field: CkField | undefined): string | null => {
  const decoded = bytesOf(field)?.toString('utf8') ?? '';
  return decoded.replace(/\u0000/g, '').trim() || null;
};
const time = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const reference = (value: unknown): string | null => {
  const parsed = ckReferenceShape.safeParse(value);
  return parsed.success ? parsed.data.recordName : null;
};

/** The folder of a folder record or a built-in folder key. A folder of another form stops the account. */
function folderOf(record: CkRecord): Extract<IcloudNoteChange, { kind: 'folder' }> {
  const f = record.fields ?? {};
  let name: string | null;
  try {
    name = text(f.TitleEncrypted);
  } catch (error) {
    if (error instanceof RecordFormError) throw new BrowserNeedsUpdateError('icloud.notes.record');
    throw error;
  }
  return {
    kind: 'folder',
    key: record.recordName,
    name: name ?? BUILT_IN_FOLDERS[record.recordName] ?? null,
    parentKey: reference(f.ParentFolder?.value),
  };
}

/** A short digest of a raw record, the same for the same record at each run. */
const digestOf = (raw: unknown): string =>
  createHash('sha256')
    .update(canonical((raw ?? null) as JsonValue))
    .digest('hex')
    .slice(0, 16);

const unreadable = (key: string | null, code = NOTE_UNREADABLE, digest?: string): IcloudNoteChange => ({
  kind: 'unreadable',
  key,
  code,
  ...(digest !== undefined ? { digest } : {}),
});

export function createIcloudNotesBrowserClient(page: Page, o: IcloudNotesClientOptions): IcloudNotesReads {
  const session: IcloudSession = createIcloudSession(page, {
    origins: o.origins,
    account: o.account,
    pacer: o.pacer,
    signal: o.signal,
    where: 'icloud.notes',
    ...(o.beforeRequest ? { beforeRequest: o.beforeRequest } : {}),
    assertCall: (method, service, path) => {
      if (service !== 'ckdatabasews' || !ICLOUD_NOTES_CALLS.includes(`${method} ${path}`))
        throw new Error('icloud-notes-call-not-allowed');
    },
  });

  const zoneError = async (code: string): Promise<never> => {
    if (PROTECTED.has(code) && (await session.open()).dataProtection)
      throw new IcloudDataProtectedError('ckdatabasews');
    throw new BrowserNeedsUpdateError('icloud.notes.changes');
  };

  /** The body bytes of an asset. A download that iCloud refuses or does not give is a fault of this note. */
  async function assetBody(value: unknown): Promise<Buffer> {
    const asset = ckAssetShape.safeParse(value);
    if (!asset.success) throw new RecordFormError();
    const url = asset.data.downloadURL.replace('${f}', 'body');
    // An address off the provider's hosts is a changed app, not a fault of 1 note.
    if (!assetAllowed(url, o.origins.siteDataDomains)) throw new BrowserNeedsUpdateError('icloud.notes.asset');
    return session.asset(url);
  }

  async function noteOf(record: CkRecord): Promise<IcloudNoteChange> {
    const f = record.fields ?? {};
    const locked = Object.keys(f).some((name) => name.startsWith('Crypto'));
    // A Note with no content field would store a held note with no title and no body.
    if (!locked && !NOTE_CONTENT.some((name) => f[name] !== undefined)) return unreadable(record.recordName);
    try {
      let body: Buffer | null = null;
      if (!locked && f.TextDataEncrypted !== undefined) body = bytesOf(f.TextDataEncrypted);
      // A large body is an asset: its signed address downloads it.
      else if (!locked && f.TextDataAsset?.value !== undefined) body = await assetBody(f.TextDataAsset.value);
      return {
        kind: 'note',
        key: record.recordName,
        title: text(f.TitleEncrypted),
        snippet: text(f.SnippetEncrypted),
        body,
        locked,
        folderKey: reference(f.Folder?.value),
        createdAt: time(f.CreationDate?.value),
        modifiedAt: time(f.ModificationDate?.value),
        deleted: f.Deleted?.value === 1,
      };
    } catch (error) {
      if (error instanceof RecordFormError) return unreadable(record.recordName);
      // The asset download answered 4xx: `session.asset` gives every status but 200 and 5xx as this error.
      if (error instanceof BrowserNeedsUpdateError && error.where === WHERE) return unreadable(record.recordName);
      if (serverFailed(error)) return unreadable(record.recordName, NOTE_UNAVAILABLE);
      throw error;
    }
  }

  /**
   * The change of 1 record. A tombstone is a removal. A record with a per-record error, or with no type, cannot be
   * skipped, because the page token moves past it: it is an `unreadable` change, which the connector sets aside.
   */
  async function changeOf(record: CkRecord): Promise<IcloudNoteChange> {
    if (record.deleted === true) return { kind: 'removed', key: record.recordName };
    if (record.serverErrorCode !== undefined || record.recordType === undefined) return unreadable(record.recordName);
    if (record.recordType === 'Note') return noteOf(record);
    if (record.recordType === 'Folder') return folderOf(record);
    return { kind: 'other', key: record.recordName };
  }

  /** The records of a lookup answer. A record of another form is checked on its own. */
  async function lookup(keys: readonly string[]): Promise<{ records: CkRecord[]; bad: Array<string | null> }> {
    const response = await session.call('ckdatabasews', {
      method: 'POST',
      path: `${NOTES_DB}/records/lookup`,
      json: { records: keys.map((recordName) => ({ recordName })), zoneID: { zoneName: 'Notes' } },
    });
    if (response.status !== 200) throw new BrowserNeedsUpdateError('icloud.notes.lookup');
    const parsed = parseItems(
      { frame: ckLookupShape, items: (frame) => frame.records, item: ckRecordShape, key: ckRecordName },
      response.json,
      'icloud.notes.lookup',
    );
    return { records: parsed.items, bad: parsed.bad.map((b) => b.key) };
  }

  return {
    async account() {
      return (await session.open()).address;
    },
    async changes(syncToken) {
      const response = await session.call('ckdatabasews', {
        method: 'POST',
        path: `${NOTES_DB}/changes/zone`,
        json: {
          zones: [
            {
              zoneID: { zoneName: 'Notes' },
              resultsLimit: ICLOUD_NOTES_PAGE,
              ...(syncToken === null ? {} : { syncToken }),
            },
          ],
        },
      });
      const code = (response.json as { serverErrorCode?: unknown } | null)?.serverErrorCode;
      if (response.status !== 200) {
        if (typeof code === 'string' && TOKEN_EXPIRED.has(code)) return { expired: true };
        return zoneError(typeof code === 'string' ? code : '');
      }
      const parsed = parseItems(
        {
          frame: ckZoneChangesShape,
          items: (frame) => frame.zones[0]!.records ?? [],
          item: ckRecordShape,
          key: ckRecordName,
        },
        response.json,
        'icloud.notes.changes',
      );
      const zone = parsed.frame.zones[0]!;
      if (zone.serverErrorCode) {
        if (TOKEN_EXPIRED.has(zone.serverErrorCode)) return { expired: true };
        return zoneError(zone.serverErrorCode);
      }
      if (!zone.syncToken) throw new BrowserNeedsUpdateError('icloud.notes.changes');
      const changes: IcloudNoteChange[] = [];
      for (const record of parsed.items) changes.push(await changeOf(record));
      // A record of another form fails only that record. A record with no name gets a digest of its raw form.
      const raw = (parsed.frame.zones[0]!.records ?? []) as unknown[];
      for (const bad of parsed.bad)
        changes.push(
          bad.key !== null ? unreadable(bad.key) : unreadable(null, NOTE_UNREADABLE, digestOf(raw[bad.index])),
        );
      return { changes, syncToken: zone.syncToken, moreComing: zone.moreComing === true };
    },
    async folders(keys) {
      if (keys.length === 0) return [];
      const { records } = await lookup(keys);
      return records.flatMap((record) => {
        if (record.serverErrorCode === 'NOT_FOUND' && BUILT_IN_FOLDERS[record.recordName])
          return [
            {
              kind: 'folder' as const,
              key: record.recordName,
              name: BUILT_IN_FOLDERS[record.recordName]!,
              parentKey: null,
            },
          ];
        return record.serverErrorCode || record.recordType !== 'Folder' ? [] : [folderOf(record)];
      });
    },
    async records(keys) {
      if (keys.length === 0) return [];
      const { records, bad } = await lookup(keys);
      const changes: IcloudNoteChange[] = [];
      for (const record of records)
        // Absence is never evidence: a key that iCloud does not find is not in the answer.
        if (record.serverErrorCode !== 'NOT_FOUND') changes.push(await changeOf(record));
      for (const key of bad) changes.push(unreadable(key));
      return changes;
    },
  };
}
