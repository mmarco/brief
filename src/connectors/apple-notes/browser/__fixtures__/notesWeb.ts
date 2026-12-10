/**
 * The fixture iCloud Notes service (add-browser-session-sources D10, task 11.4): CloudKit's `changes/zone` and
 * `records/lookup` of the `Notes` zone, in the form of the real answers (2026-12-06), on the app's own fixture host.
 * Each change takes the next change number; a sync token names the last number a page gave. A removed record stays as
 * a tombstone `{ recordName, deleted: true }`, as the real zone sync gives it. All values are invented.
 *
 * A note with `asset` keeps its body as a CloudKit asset: the record gives a signed address on the app's host, and the
 * fixture serves the body there.
 *
 * The fault hooks of the item resilience suite (make-source-imports-resilient 14.1): `setNoteFault` for 1 note,
 * `breakZone` for a zone answer of another form, and `heal`.
 */
import type { FixtureReply, FixtureRoute } from '../../../../shared/node/browser-session/testing/fixturePageServer';
import { buildNoteData } from './noteBody';

export interface FixtureNote {
  key: string;
  title: string;
  text: string;
  folder?: string;
  modifiedAt?: number;
  /** In Recently Deleted. */
  deleted?: boolean;
  /** Locked with a password. */
  locked?: boolean;
  /** The body is a CloudKit asset, and not a field of the record. */
  asset?: boolean;
}

/**
 * A fault of 1 note (`setNoteFault`). `server-error-code`: the record has a per-record `serverErrorCode` and no type.
 * `no-content`: the Note record has no content field and is not locked. `field-type`: the title field is not
 * `ENCRYPTED_BYTES`. `asset-403`, `asset-404`, `asset-410`, `asset-500`: the body is an asset whose download answers
 * that status, for ever.
 */
export type NoteFault =
  'server-error-code' | 'no-content' | 'field-type' | 'asset-403' | 'asset-404' | 'asset-410' | 'asset-500';

interface Entry {
  change: number;
  /** A record that is not a note: a folder or a tombstone. */
  record?: Record<string, unknown>;
  note?: FixtureNote;
}

const b64 = (value: string | Buffer): string => Buffer.from(value).toString('base64');
const DB = '/database/1/com.apple.notes/production/private';
/** The path of the fixture's asset addresses on the app's host. */
const ASSET = '/notes-asset/';

export interface NotesWebFixture {
  route: FixtureRoute;
  note(note: FixtureNote): void;
  folder(key: string, name: string): void;
  remove(key: string): void;
  /** Every call, as `<method> <path>`. */
  calls(): string[];
  /** The next `changes/zone` answer is an expired token. */
  expireToken(): void;
  /** Gives 1 note a fault until `heal` or a call with null (make-source-imports-resilient 14.1). */
  setNoteFault(key: string, fault: NoteFault | null): void;
  /** Every `changes/zone` answer has another form until `heal`. */
  breakZone(): void;
  /** Removes every fault: the notes answer in their own form again. */
  heal(): void;
}

/** The status of the asset download of each asset fault. */
const ASSET_STATUS: Partial<Record<NoteFault, number>> = {
  'asset-403': 403,
  'asset-404': 404,
  'asset-410': 410,
  'asset-500': 500,
};

/** The record of a fixture note in the real form, with its fault. `origin`: the app's origin, for an asset address. */
function noteRecord(n: FixtureNote, fault: NoteFault | undefined, origin: string): Record<string, unknown> {
  if (fault === 'server-error-code') return { recordName: n.key, serverErrorCode: 'BAD_REQUEST', reason: 'invented' };
  const asset = n.asset === true || (fault !== undefined && ASSET_STATUS[fault] !== undefined);
  const content = n.locked
    ? { CryptoInitializationVector: { type: 'BYTES', value: b64('iv') } }
    : asset
      ? { TextDataAsset: { type: 'ASSETID', value: { downloadURL: `${origin}${ASSET}${n.key}/\${f}`, size: 1 } } }
      : { TextDataEncrypted: { type: 'ENCRYPTED_BYTES', value: b64(buildNoteData(n.text)) } };
  const title =
    fault === 'field-type'
      ? { TitleEncrypted: { type: 'STRING', value: n.title } }
      : { TitleEncrypted: { type: 'ENCRYPTED_BYTES', value: b64(n.title) } };
  return {
    recordName: n.key,
    recordType: 'Note',
    fields: {
      ...(fault === 'no-content'
        ? {}
        : { ...title, SnippetEncrypted: { type: 'ENCRYPTED_BYTES', value: b64(n.text.slice(0, 40)) }, ...content }),
      Folder: {
        type: 'REFERENCE',
        value: { recordName: n.folder ?? 'DefaultFolder-CloudKit', action: 'VALIDATE' },
      },
      CreationDate: { type: 'TIMESTAMP', value: (n.modifiedAt ?? 1_700_000_000_000) - 1000 },
      ModificationDate: { type: 'TIMESTAMP', value: n.modifiedAt ?? 1_700_000_000_000 },
      Deleted: { type: 'INT64', value: n.deleted ? 1 : 0 },
    },
    deleted: false,
  };
}

export function createNotesWebFixture(): NotesWebFixture {
  const entries = new Map<string, Entry>();
  const faults = new Map<string, NoteFault>();
  let change = 0;
  let expire = false;
  let broken = false;
  const calls: string[] = [];
  const put = (key: string, entry: Omit<Entry, 'change'>) => entries.set(key, { change: ++change, ...entry });
  const view = (entry: Entry, origin: string): Record<string, unknown> =>
    entry.note ? noteRecord(entry.note, faults.get(entry.note.key), origin) : entry.record!;
  const json = (body: unknown, origin: string | string[] | undefined): FixtureReply => ({
    type: 'application/json',
    headers: { 'access-control-allow-origin': String(origin ?? ''), 'access-control-allow-credentials': 'true' },
    body: JSON.stringify(body),
  });
  return {
    note(n) {
      put(n.key, { note: { ...n } });
    },
    folder(key, name) {
      put(key, {
        record: {
          recordName: key,
          recordType: 'Folder',
          fields: { TitleEncrypted: { type: 'ENCRYPTED_BYTES', value: b64(name) } },
          deleted: false,
        },
      });
    },
    remove(key) {
      put(key, { record: { recordName: key, deleted: true } });
    },
    calls: () => [...calls],
    expireToken: () => void (expire = true),
    setNoteFault(key, fault) {
      if (fault === null) faults.delete(key);
      else faults.set(key, fault);
    },
    breakZone: () => void (broken = true),
    heal() {
      faults.clear();
      broken = false;
    },
    route(request) {
      if (request.provider !== 'apple' || request.app !== 'icloud') return undefined;
      const url = new URL(request.path, 'http://fixture.invalid');
      const origin = request.headers.origin;
      // An asset download is not a CloudKit call: `calls` does not list it.
      if (url.pathname.startsWith(ASSET) && request.method === 'GET') {
        const key = decodeURIComponent(url.pathname.slice(ASSET.length).split('/')[0] ?? '');
        const note = entries.get(key)?.note;
        const fault = faults.get(key);
        const status = fault === undefined ? undefined : ASSET_STATUS[fault];
        // A real asset address is signed for each answer. The test Chromium must not keep an answer for the next test.
        const headers = { 'cache-control': 'no-store' };
        if (!note) return { status: 404, headers, body: '' };
        if (status !== undefined) return { status, headers, body: '' };
        return { type: 'application/octet-stream', headers, body: buildNoteData(note.text) };
      }
      if (!url.pathname.startsWith(DB)) return undefined;
      calls.push(`${request.method} ${url.pathname}`);
      if (request.method === 'OPTIONS') return { status: 204, body: '' };
      const appOrigin = typeof origin === 'string' ? origin : '';
      const body = JSON.parse(request.body || '{}') as {
        zones?: Array<{ syncToken?: string; resultsLimit?: number }>;
        records?: Array<{ recordName: string }>;
      };
      if (url.pathname === `${DB}/changes/zone` && request.method === 'POST') {
        if (expire) {
          expire = false;
          return { ...json({ serverErrorCode: 'SYNC_TOKEN_EXPIRED' }, origin), status: 400 };
        }
        // A zone answer of another form: the records are not a list.
        if (broken) return json({ zones: [{ syncToken: 'tok-0', records: { changed: true } }] }, origin);
        const zone = body.zones?.[0] ?? {};
        const after = zone.syncToken ? Number(zone.syncToken.replace('tok-', '')) : 0;
        const limit = zone.resultsLimit ?? 200;
        const due = [...entries.values()].filter((e) => e.change > after).sort((a, b) => a.change - b.change);
        const page = due.slice(0, limit);
        const last = page.length ? page[page.length - 1]!.change : after;
        return json(
          {
            zones: [
              {
                zoneID: { zoneName: 'Notes', zoneType: 'REGULAR_CUSTOM_ZONE' },
                syncToken: `tok-${last}`,
                moreComing: due.length > page.length,
                records: page.map((e) => view(e, appOrigin)),
              },
            ],
          },
          origin,
        );
      }
      if (url.pathname === `${DB}/records/lookup` && request.method === 'POST') {
        return json(
          {
            records: (body.records ?? []).map((r) => {
              const entry = entries.get(r.recordName);
              return entry ? view(entry, appOrigin) : { recordName: r.recordName, serverErrorCode: 'NOT_FOUND' };
            }),
          },
          origin,
        );
      }
      return { status: 404, body: '' };
    },
  };
}
