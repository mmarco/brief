/**
 * An explicit read of a Drive file's text (complete-uat-ws05-search-drive D6, REV-17/18): main checks the record and
 * account, fetches the current text through the read-only client and commits it as the record's source version through
 * ordinary ingestion; anything that changed, failed or is not current stores nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { activateGoogleDrive } from '../../db/google/googleDriveAccounts';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { getSourceLifecycle } from '../../db/source/sourceLifecycle';
import { resolveDriveHit } from './googleDriveResolveHit';
import { readDriveFile, DRIVE_READ_MAX_BYTES } from './googleDriveReadFile';
import { GoogleDriveError, type DriveFile } from '../../connectors/google-drive/source-client';
import type { GoogleDriveLiveClient } from '../../connectors/google-drive/live-client';

const NOW = 1_800_000_000_000;
let db: Db;
let accountId: string;
beforeEach(() => {
  db = open(':memory:');
  accountId = activateGoogleDrive(db, 'a@example.com').id;
});
afterEach(() => db.close());

const doc = (over: Partial<DriveFile> = {}): DriveFile => ({
  id: 'doc-1',
  name: 'Review',
  mimeType: 'application/vnd.google-apps.document',
  modifiedTime: '2026-09-29T12:00:00Z',
  version: '7',
  ...over,
});

/** A record for `file`, committed the way an online hit is (metadata only). */
async function held(file: DriveFile): Promise<string> {
  const id = await resolveDriveHit(
    db,
    accountId,
    file.id,
    () => ({ getFile: async () => file }) as unknown as GoogleDriveLiveClient,
    new AbortController().signal,
  );
  if (!id) throw new Error('not held');
  return id;
}

function client(files: DriveFile[], text: { exportText?: unknown; downloadText?: unknown } = {}) {
  let n = 0;
  const fake = {
    getFile: vi.fn(async () => files[Math.min(n++, files.length - 1)]!),
    exportText: vi.fn(
      (text.exportText as never) ?? (async () => ({ text: 'The zephyr review is on Friday.', truncated: false })),
    ),
    downloadText: vi.fn((text.downloadText as never) ?? (async () => ({ text: 'notes', truncated: false }))),
  };
  return { fake, make: () => fake as unknown as GoogleDriveLiveClient };
}
const read = (recordId: string, make: () => GoogleDriveLiveClient) =>
  readDriveFile(db, recordId, make, new AbortController().signal, () => NOW);
const row = (id: string) =>
  db
    .prepare(
      'SELECT read_body body,read_body_status status,read_provider_revision rev,read_at at FROM google_drive_files WHERE record_id=?',
    )
    .get(id) as { body: string | null; status: string | null; rev: string | null; at: number | null };

describe('readDriveFile', () => {
  it('reads a Google Doc as plain text and commits it as the record’s version', async () => {
    const id = await held(doc());
    const { fake, make } = client([doc()]);
    expect(await read(id, make)).toMatchObject({ outcome: 'complete', recordId: id });
    expect(fake.exportText).toHaveBeenCalledWith('doc-1', 'text/plain', DRIVE_READ_MAX_BYTES);
    expect(row(id)).toEqual({ body: 'The zephyr review is on Friday.', status: 'ok', rev: '7', at: NOW });
    expect(
      db
        .prepare('SELECT count(*) FROM source_record_versions WHERE record_id=? AND value_json LIKE ?')
        .pluck()
        .get(id, '%zephyr%'),
    ).toBe(1);
  });

  it('reads a Sheet as CSV of its first tab, marked partial', async () => {
    const sheet = doc({ id: 'sheet-1', mimeType: 'application/vnd.google-apps.spreadsheet' });
    const id = await held(sheet);
    const { fake, make } = client([sheet], { exportText: async () => ({ text: 'a,b\n1,2', truncated: false }) });
    expect(await read(id, make)).toMatchObject({ outcome: 'partial' });
    expect(fake.exportText).toHaveBeenCalledWith('sheet-1', 'text/csv', DRIVE_READ_MAX_BYTES);
    expect(row(id).status).toBe('partial');
  });

  it('downloads a plain-text file, partial when cut at the bound', async () => {
    const txt = doc({ id: 'notes', mimeType: 'text/plain' });
    const id = await held(txt);
    const { fake, make } = client([txt], { downloadText: async () => ({ text: 'start of notes', truncated: true }) });
    expect(await read(id, make)).toMatchObject({ outcome: 'partial' });
    expect(fake.downloadText).toHaveBeenCalledWith('notes', DRIVE_READ_MAX_BYTES);
    expect(row(id)).toMatchObject({ body: 'start of notes', status: 'partial' });
  });

  it('reports a PDF unsupported without fetching contents', async () => {
    const pdf = doc({ id: 'scan', mimeType: 'application/pdf' });
    const id = await held(pdf);
    const { fake, make } = client([pdf]);
    expect(await read(id, make)).toMatchObject({ outcome: 'unsupported' });
    expect(fake.exportText).not.toHaveBeenCalled();
    expect(fake.downloadText).not.toHaveBeenCalled();
    expect(row(id).body).toBeNull();
  });

  it('changed revision stores nothing', async () => {
    const id = await held(doc());
    const { make } = client([doc(), doc({ version: '8' })]);
    expect(await read(id, make)).toMatchObject({ outcome: 'changed' });
    expect(row(id).body).toBeNull();
  });

  it('generation change stores nothing', async () => {
    const id = await held(doc());
    const { make } = client([doc()], {
      exportText: async () => {
        setSourceEnabled(db, accountId, false);
        return { text: 'late text', truncated: false };
      },
    });
    expect(await read(id, make)).toMatchObject({ outcome: 'account-changed' });
    expect(row(id).body).toBeNull();
  });

  it('maps an export size refusal to too-large and a network failure to failed, changing nothing', async () => {
    const id = await held(doc());
    const big = client([doc()], {
      exportText: async () => {
        throw new GoogleDriveError('too-large', 403);
      },
    });
    expect(await read(id, big.make)).toMatchObject({ outcome: 'too-large' });
    const offline = client([doc()], {
      exportText: async () => {
        throw new Error('network');
      },
    });
    expect(await read(id, offline.make)).toMatchObject({ outcome: 'failed' });
    expect(row(id).body).toBeNull();
    expect(getSourceLifecycle(db, id)?.state ?? 'current').toBe('current');
  });

  it('deleted-at-source and access-lost not refetched', async () => {
    const id = await held(doc());
    for (const state of ['deleted-at-source', 'access-lost'] as const) {
      db.prepare(
        `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,epoch,deletion_reason,purge_state,updated_at)
         VALUES(?,'google-drive',?,?,1,'x','none',1)
         ON CONFLICT(record_id) DO UPDATE SET state=excluded.state`,
      ).run(id, accountId, state);
      const { fake, make } = client([doc()]);
      expect(await read(id, make)).toMatchObject({ outcome: 'not-current' });
      expect(fake.getFile).not.toHaveBeenCalled();
    }
  });

  it('refuses a disconnected account and a record of another source before contacting Google', async () => {
    const id = await held(doc());
    setSourceEnabled(db, accountId, false);
    const make = vi.fn();
    expect(await readDriveFile(db, id, make, new AbortController().signal)).toMatchObject({
      outcome: 'account-changed',
    });
    expect(await readDriveFile(db, 'no-such-record', make, new AbortController().signal)).toMatchObject({
      outcome: 'not-current',
    });
    expect(make).not.toHaveBeenCalled();
  });
});
