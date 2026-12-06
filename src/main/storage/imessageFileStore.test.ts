import { expectPrivateFile } from '../../../tests/fixtures/private-file';
import { describe, it, expect, afterEach } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  cpSync,
  writeFileSync,
  symlinkSync,
  readFileSync,
  statSync,
  existsSync,
  readdirSync,
  mkdirSync,
  appendFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { sep, join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../../db/index';
import {
  activateImessage,
  IMESSAGE_FIXTURE_STORE,
  type ImessageSourceAccount,
} from '../../db/imessage/imessageAccounts';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { changeImessageFile, imessageFileJob } from '../../db/imessage/imessageFiles';
import { ImsgClient } from '../../connectors/imessage/imsg-client';
import { createImessageFixture, DEFAULT_ATTACHMENTS_ROOT } from '../../connectors/imessage/test-fixtures';
import { runImessageSource } from '../imessageSourceDriver';
import {
  copyImessageFiles,
  imessageFileJobs,
  resolveImessageOriginal,
  verifiedImessageFile,
  cleanupImessageFiles,
} from './imessageFileStore';
import { publishSourceFiles } from './sourceFileStore';
import { retainThenPurge, treeDigest } from '../testing/retainedMediaPurge';

const NOW = Date.parse('2026-09-19T12:00:00.000Z');
interface Setup {
  dir: string;
  db: Db;
  account: ImessageSourceAccount;
  attachments: string;
  files: string;
  client: ImsgClient<'read'>;
  import(): Promise<unknown>;
}
const made: Setup[] = [];
function setup(): Setup {
  const dir = mkdtempSync(join(tmpdir(), 'brief-imessage-files-'));
  const attachments = join(dir, 'Attachments');
  cpSync(DEFAULT_ATTACHMENTS_ROOT, attachments, { recursive: true });
  const db = open(join(dir, 'db'));
  const account = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
  const fixture = createImessageFixture({ now: NOW, attachmentsRoot: attachments });
  const client = new ImsgClient({
    binaryPath: '/unused',
    capabilities: ['read'] as const,
    spawnFn: fixture.spawnFn,
    respawn: false,
    stderr: () => {},
  });
  const files = join(dir, 'source-files', 'imessage');
  const s: Setup = {
    dir,
    db,
    account,
    attachments,
    files,
    client,
    import: () =>
      runImessageSource(db, client, account, { region: 'US', signal: new AbortController().signal, now: () => NOW }),
  };
  made.push(s);
  return s;
}
afterEach(() => {
  for (const s of made.splice(0)) {
    s.db.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});
const states = (db: Db): Record<string, string> =>
  Object.fromEntries(
    (
      db
        .prepare(
          'SELECT a.transfer_name name,a.attachment_key k,c.state FROM imessage_attachments a JOIN imessage_attachment_copies c ON c.attachment_id=a.id ORDER BY a.transfer_name,a.attachment_key',
        )
        .all() as Array<{ name: string; k: string; state: string }>
    ).map((r, i) => [`${r.name}#${i}`, r.state]),
  );
/** Attachment IDs by original path fragment, in the order the fragments are given. */
const idOf = (db: Db, ...fragments: string[]): string[] =>
  fragments.map(
    (f) =>
      (
        db
          .prepare("SELECT id FROM imessage_attachments WHERE original_path LIKE '%' || ?")
          .get(f.replaceAll('/', sep)) as { id: string }
      ).id,
  );
const PHOTO_1 = 'aa/01/FX-ATT-1/photo.jpg',
  PHOTO_2 = 'bb/02/FX-ATT-2/photo.jpg';
const digest = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
const copy = (s: Setup, hooks = {}) =>
  copyImessageFiles(
    s.db,
    s.files,
    s.attachments,
    s.account.id,
    s.account.generation,
    new AbortController().signal,
    hooks,
  );

describe('iMessage attachment copies', () => {
  it('copies at most one pending file per scheduled batch', async () => {
    const s = setup();
    await s.import();
    const before = s.db.prepare("SELECT count(*) n FROM imessage_attachment_copies WHERE state='pending'").get() as {
      n: number;
    };
    await copyImessageFiles(
      s.db,
      s.files,
      s.attachments,
      s.account.id,
      s.account.generation,
      new AbortController().signal,
      {},
      1,
    );
    expect(s.db.prepare("SELECT count(*) n FROM imessage_attachment_copies WHERE state='pending'").get()).toEqual({
      n: before.n - 1,
    });
  });
  it('copies same-named originals separately, leaves originals untouched, and marks absent ones unavailable', async () => {
    const s = setup();
    const originals = ['aa/01/FX-ATT-1/photo.jpg', 'bb/02/FX-ATT-2/photo.jpg'].map((p) => join(s.attachments, p));
    const before = originals.map((p) => ({ digest: digest(p), mtime: statSync(p).mtimeMs }));
    await s.import();
    await copy(s);
    expect(states(s.db)).toEqual({
      'note.txt#0': 'unavailable',
      'offloaded.pdf#1': 'unavailable',
      'photo.jpg#2': 'copied',
      'photo.jpg#3': 'copied',
      'video.mov#4': 'unavailable',
    });
    const [a, b] = idOf(s.db, PHOTO_1, PHOTO_2);
    const pa = (await verifiedImessageFile(s.db, s.files, a!))!,
      pb = (await verifiedImessageFile(s.db, s.files, b!))!;
    expect(pa).not.toBe(pb);
    expect([digest(pa), digest(pb)]).toEqual(before.map((x) => x.digest));
    expectPrivateFile(pa);
    expect(originals.map((p) => ({ digest: digest(p), mtime: statSync(p).mtimeMs }))).toEqual(before);
    expect(imessageFileJob(s.db, a!)?.byte_count).toBe(statSync(originals[0]!).size);
  });

  it('re-checks unavailable originals each run and copies a large file that appears', async () => {
    const s = setup();
    await s.import();
    await copy(s);
    const video = join(s.attachments, 'dd/04/FX-ATT-4/video.mov');
    mkdirSync(join(s.attachments, 'dd/04/FX-ATT-4'), { recursive: true });
    writeFileSync(video, Buffer.alloc(0));
    for (let i = 0; i < 8; i++) appendFileSync(video, Buffer.alloc(1024 * 1024, i));
    await copy(s);
    const [videoId, noteId] = idOf(s.db, 'video.mov', 'note.txt');
    expect(imessageFileJob(s.db, videoId!)).toMatchObject({ state: 'copied', byte_count: 8 * 1024 * 1024 });
    // The declared size (5 MB) disagrees with the file; the local original wins and nothing is capped.
    expect(imessageFileJob(s.db, videoId!)?.declared_size).toBe(5_000_000);
    expect(imessageFileJob(s.db, noteId!)).toMatchObject({ state: 'unavailable' });
  });

  it('refuses a file symlink outside the original attachment root when the host permits creating it', async (context) => {
    const s = setup();
    await s.import();
    await copy(s);
    mkdirSync(join(s.attachments, 'ee/05/FX-ATT-5'), { recursive: true });
    const secret = join(s.dir, 'outside-secret.txt');
    writeFileSync(secret, 'must never be copied');
    try {
      symlinkSync(secret, join(s.attachments, 'ee/05/FX-ATT-5/note.txt'));
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
        console.info('Windows file symlink privilege unavailable; directory junction and containment checks still run');
        context.skip();
        return;
      }
      throw error;
    }
    await copy(s);
    const [note] = idOf(s.db, 'note.txt');
    expect(imessageFileJob(s.db, note!)).toMatchObject({ state: 'unavailable' });
    const outputs = readdirSync(join(s.files, s.account.id)).map((f) =>
      readFileSync(join(s.files, s.account.id, f), 'utf8'),
    );
    expect(outputs).not.toContain('must never be copied');
  });

  it('refuses traversal, paths outside the root and symlinked directories', async () => {
    const s = setup();
    await expect(resolveImessageOriginal(s.attachments, join(s.attachments, '..', 'db'))).rejects.toThrow(
      'unsafe-original-path',
    );
    await expect(resolveImessageOriginal(s.attachments, '/etc/hosts')).rejects.toThrow('unsafe-original-path');
    symlinkSync(s.dir, join(s.attachments, 'linked-dir'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(resolveImessageOriginal(s.attachments, join(s.attachments, 'linked-dir', 'db'))).rejects.toThrow(
      'unsafe-original-path',
    );
    await expect(resolveImessageOriginal(s.attachments, join(s.attachments, 'aa'))).rejects.toThrow(
      'unsafe-original-path',
    );
    await expect(resolveImessageOriginal(s.attachments, join(s.attachments, 'zz/none.jpg'))).rejects.toThrow(
      'source-file-unavailable',
    );
    await expect(resolveImessageOriginal(join(s.dir, 'no-root'), join(s.dir, 'no-root/a.jpg'))).rejects.toThrow(
      'source-file-unavailable',
    );
    await expect(resolveImessageOriginal(s.attachments, null)).rejects.toThrow('source-file-unavailable');
  });

  it('retries a changed original and a full disk, supports cancel, and never publishes a partial copy', async () => {
    const s = setup();
    await s.import();
    const [a, b] = idOf(s.db, PHOTO_1, PHOTO_2);
    // Messages rewrites the original while it is being read.
    let changed = false;
    await copy(s, {
      afterRead: async (job: { id: string; original_path: string | null }) => {
        if (job.id === a && !changed) {
          changed = true;
          appendFileSync(job.original_path!, 'more');
        }
      },
    });
    expect(imessageFileJob(s.db, a!)).toMatchObject({
      state: 'failed',
      error_code: 'attachment-changed',
      relative_path: null,
    });
    // A full disk fails the copy visibly; retry succeeds.
    changeImessageFile(s.db, a!, 'retry');
    await publishSourceFiles(
      s.db,
      imessageFileJobs(s.db),
      s.files,
      s.account.id,
      s.account.generation,
      new AbortController().signal,
      {
        cancelledCode: 'copy-cancelled',
        failedCode: 'copy-failed',
        acquire: async () => {
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        },
      },
    );
    expect(imessageFileJob(s.db, a!)).toMatchObject({ state: 'failed', error_code: 'ENOSPC' });
    // Only the other photo's published copy is on disk: no temp or partial file of a.
    expect(readdirSync(join(s.files, s.account.id))).toEqual([imessageFileJob(s.db, b!)!.relative_path!.split('/')[1]]);
    changeImessageFile(s.db, a!, 'retry');
    // b's copy disappears locally; it is queued again and then cancelled before it runs.
    rmSync((await verifiedImessageFile(s.db, s.files, b!))!);
    expect(await verifiedImessageFile(s.db, s.files, b!)).toBeNull();
    changeImessageFile(s.db, b!, 'retry');
    changeImessageFile(s.db, b!, 'cancel');
    await copy(s);
    expect(imessageFileJob(s.db, a!)?.state).toBe('copied');
    expect(imessageFileJob(s.db, b!)?.state).toBe('cancelled');
    // A local copy that disappears is reported missing and can be copied again.
    rmSync((await verifiedImessageFile(s.db, s.files, a!))!);
    expect(await verifiedImessageFile(s.db, s.files, a!)).toBeNull();
    expect(imessageFileJob(s.db, a!)?.state).toBe('missing');
    changeImessageFile(s.db, a!, 'retry');
    await copy(s);
    expect(await verifiedImessageFile(s.db, s.files, a!)).not.toBeNull();
  });

  // Task 14.4: a job whose copy is gone reports no stored size (Content shows `bytes` as "N bytes stored" whatever the state).
  it('a failure after the bytes were measured, and a Retry of a missing copy, leave no stored size or digest', async () => {
    const s = setup();
    await s.import();
    const [a] = idOf(s.db, PHOTO_1);
    await copy(s, {
      afterRename: async () => {
        throw Object.assign(new Error('io'), { code: 'EIO' });
      },
    });
    expect(imessageFileJob(s.db, a!)).toMatchObject({
      state: 'failed',
      error_code: 'EIO',
      relative_path: null,
      byte_count: null,
      digest: null,
    });
    changeImessageFile(s.db, a!, 'retry');
    await copy(s);
    const path = (await verifiedImessageFile(s.db, s.files, a!))!;
    expect(imessageFileJob(s.db, a!)?.byte_count).toBeGreaterThan(0);
    rmSync(path);
    expect(await verifiedImessageFile(s.db, s.files, a!)).toBeNull();
    changeImessageFile(s.db, a!, 'retry');
    expect(imessageFileJob(s.db, a!)).toMatchObject({
      state: 'pending',
      relative_path: null,
      byte_count: null,
      digest: null,
    });
    changeImessageFile(s.db, a!, 'cancel');
    expect(imessageFileJob(s.db, a!)).toMatchObject({ state: 'cancelled', byte_count: null, digest: null });
  });

  it('fences publication when a second connection disconnects mid-copy, and needs a reconnect to retry', async () => {
    const s = setup();
    await s.import();
    const other = open(join(s.dir, 'db'));
    try {
      await expect(
        copy(s, {
          afterRename: async () => {
            setSourceEnabled(other, s.account.id, false);
          },
        }),
      ).rejects.toThrow(/stale/);
      expect(Object.values(states(s.db))).not.toContain('copied');
      await cleanupImessageFiles(s.db, s.files);
      expect(readdirSync(join(s.files, s.account.id))).toEqual([]);
      const [a] = idOf(s.db, PHOTO_1);
      expect(() => changeImessageFile(s.db, a!, 'retry')).toThrow('reconnect-required');
    } finally {
      other.close();
    }
  });

  it('journals copy removal when the message goes, and the journal outlives the rows', async () => {
    const s = setup();
    await s.import();
    await copy(s);
    const paths = (
      s.db.prepare("SELECT relative_path FROM imessage_attachment_copies WHERE state='copied'").all() as {
        relative_path: string;
      }[]
    ).map((r) => r.relative_path);
    expect(paths).toHaveLength(2);
    const { imessageRepository } = await import('../../db/imessage/imessage');
    const record = s.db
      .prepare(
        "SELECT r.* FROM source_records r JOIN imessage_messages m ON m.record_id=r.id WHERE m.guid='FX-CCCC-0003'",
      )
      .get() as import('../../db/source/sourceRecords').SourceRecord;
    s.db.transaction(() => imessageRepository.remove(s.db, record))();
    expect(
      (
        s.db.prepare('SELECT relative_path FROM imessage_file_cleanup ORDER BY relative_path').all() as {
          relative_path: string;
        }[]
      ).map((r) => r.relative_path),
    ).toEqual([...paths].sort());
    expect(s.db.prepare('SELECT count(*) n FROM imessage_attachments').get()).toEqual({ n: 2 });
    await cleanupImessageFiles(s.db, s.files);
    expect(paths.every((p) => !existsSync(join(s.files, p)))).toBe(true);
    expect(s.db.prepare('SELECT count(*) n FROM imessage_file_cleanup').get()).toEqual({ n: 0 });
  });
});

describe('a copied message deleted at source, then Delete from Brief (retain-deleted-source-records)', () => {
  it('shows its held copy in the retained detail, removes only Brief’s copy, and leaves the Messages originals unchanged', async () => {
    const s = setup();
    await s.import();
    await copy(s);
    const [id] = idOf(s.db, PHOTO_1);
    const recordId = s.db.prepare('SELECT record_id FROM imessage_attachments WHERE id=?').pluck().get(id) as string;
    const copyPath = (await verifiedImessageFile(s.db, s.files, id!))!;
    const originalSourceDigestBefore = treeDigest(s.attachments);
    const { manifest, status } = await retainThenPurge(s.db, recordId, s.files, () =>
      cleanupImessageFiles(s.db, s.files, s.account.id),
    );
    expect(manifest?.attachments.find((a) => a.id === id)).toMatchObject({ state: 'copied' });
    expect(status).toMatchObject({ status: 'complete' });
    expect(existsSync(copyPath)).toBe(false);
    const originalSourceDigestAfter = treeDigest(s.attachments);
    expect(originalSourceDigestAfter).toBe(originalSourceDigestBefore);
  });
});
