import { expectPrivateFile } from '../../../tests/fixtures/private-file';
import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { link, unlink } from 'node:fs/promises';
import { prepareFileRelocation } from '../../db/source/sourceFileRelocations';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts';
import { gmailFileJobs } from './gmailFileStore';
import { namedSourceFile, recoverFileRelocations } from './sourceFileNaming';
import { publishSourceFiles } from './sourceFileStore';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, link: vi.fn(actual.link), unlink: vi.fn(actual.unlink) };
});
vi.mock('../../db/source/sourceFileRelocations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../db/source/sourceFileRelocations')>();
  return { ...actual, prepareFileRelocation: vi.fn(actual.prepareFileRelocation) };
});
const owned: Array<{ db: Db; dir: string }> = [];
afterEach(() => {
  vi.clearAllMocks();
  for (const f of owned.splice(0)) {
    f.db.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

function setup(bytes = Buffer.from('verified source bytes'), legacy = true) {
  const dir = mkdtempSync(join(tmpdir(), 'brief-naming-fences-')),
    db = open(join(dir, 'db'));
  owned.push({ db, dir });
  const record = seedRecord(db, 'gmail', 'file', {
    edit: (p) => {
      if (p.source === 'gmail')
        p.attachments = [
          {
            partKey: '1',
            attachmentId: 'provider',
            filename: 'Report.pdf',
            mimeType: 'application/pdf',
            size: bytes.length,
            disposition: 'attachment',
            contentId: null,
            bodyFormat: null,
            charset: null,
            inlineData: null,
          },
        ];
    },
  });
  const id = (db.prepare('SELECT id FROM gmail_attachments WHERE record_id=?').get(record.id) as { id: string }).id;
  const root = join(dir, 'files'),
    account = record.account_id,
    relative = account + '/' + id + '-legacy',
    path = join(root, relative);
  mkdirSync(join(root, account), { recursive: true });
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (legacy) {
    writeFileSync(path, bytes, { mode: 0o600 });
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='downloaded',phase='ready',relative_path=?,byte_count=?,digest=? WHERE attachment_id=?",
    ).run(relative, bytes.length, digest, id);
  }
  return { db, dir, root, account, relative, path, id, bytes, digest, record, jobs: gmailFileJobs(db) };
}

it('publishes and reveals a verified empty file with private modes and no transfer leftovers', async () => {
  const f = setup(Buffer.alloc(0), false);
  setSourceEnabled(f.db, f.account, true);
  await publishSourceFiles(
    f.db,
    f.jobs,
    f.root,
    f.account,
    getSourceConnection(f.db, f.account).generation,
    new AbortController().signal,
    {
      cancelledCode: 'cancelled',
      failedCode: 'failed',
      maxJobs: 1,
      acquire: async (_job, path) => {
        writeFileSync(path, f.bytes, { flag: 'wx' });
      },
    },
  );
  expect(f.jobs.local(f.id)).toMatchObject({ state: 'downloaded', byte_count: 0, digest: f.digest });
  const path = await namedSourceFile(f.jobs, f.root, f.id);
  expect(readFileSync(path)).toEqual(f.bytes);
  expectPrivateFile(path);
  if (process.platform === 'win32') expectPrivateFile(join(f.root, f.account));
  else expect(statSync(join(f.root, f.account)).mode & 0o777).toBe(0o700);
  expect(readdirSync(join(f.root, f.account))).toEqual(['Report.pdf']);
});

it('preserves the available legacy copy when hard links are unsupported, then permits retry', async () => {
  const f = setup();
  vi.mocked(link).mockRejectedValueOnce(Object.assign(new Error('Hard links unsupported'), { code: 'ENOTSUP' }));
  await expect(namedSourceFile(f.jobs, f.root, f.id)).rejects.toMatchObject({ code: 'ENOTSUP' });
  expect(f.jobs.local(f.id)).toMatchObject({ state: 'downloaded', relative_path: f.relative, digest: f.digest });
  expect(readFileSync(f.path)).toEqual(f.bytes);
  expect(existsSync(join(f.root, f.account, 'Report.pdf'))).toBe(false);
  const path = await namedSourceFile(f.jobs, f.root, f.id);
  expect(readFileSync(path)).toEqual(f.bytes);
  expect(existsSync(f.path)).toBe(false);
});

it('keeps concurrent legacy Reveal and new publication of the same name separate', async () => {
  const f = setup(),
    incoming = Buffer.from('independent new bytes');
  const record = seedRecord(f.db, 'gmail', 'incoming', {
    edit: (p) => {
      if (p.source === 'gmail')
        p.attachments = [
          {
            partKey: '1',
            attachmentId: 'incoming-provider',
            filename: 'Report.pdf',
            mimeType: 'application/pdf',
            size: incoming.length,
            disposition: 'attachment',
            contentId: null,
            bodyFormat: null,
            charset: null,
            inlineData: null,
          },
        ];
    },
  });
  const id = (f.db.prepare('SELECT id FROM gmail_attachments WHERE record_id=?').get(record.id) as { id: string }).id;
  setSourceEnabled(f.db, f.account, true);
  let written!: () => void, release!: () => void;
  const reached = new Promise<void>((resolve) => {
      written = resolve;
    }),
    pause = new Promise<void>((resolve) => {
      release = resolve;
    });
  const publishing = publishSourceFiles(
    f.db,
    f.jobs,
    f.root,
    f.account,
    getSourceConnection(f.db, f.account).generation,
    new AbortController().signal,
    {
      cancelledCode: 'cancelled',
      failedCode: 'failed',
      maxJobs: 1,
      acquire: async (_job, path) => {
        writeFileSync(path, incoming, { flag: 'wx' });
      },
    },
    {
      afterWrite: async () => {
        written();
        await pause;
      },
    },
  );
  await reached;
  const legacy = await namedSourceFile(f.jobs, f.root, f.id);
  release();
  await publishing;
  const current = f.jobs.local(id)!;
  expect(current.state).toBe('downloaded');
  expect(current.relative_path).not.toBe(f.jobs.local(f.id)?.relative_path);
  expect(readFileSync(legacy)).toEqual(f.bytes);
  expect(readFileSync(join(f.root, current.relative_path!))).toEqual(incoming);
  expect(readdirSync(join(f.root, f.account))).toHaveLength(2);
});

it.each(['reservation', 'cleanup'] as const)(
  'recovers interruption after %s without losing verified bytes',
  async (boundary) => {
    const f = setup();
    if (boundary === 'reservation')
      vi.mocked(prepareFileRelocation).mockImplementationOnce(() => {
        throw Error('terminated before intent');
      });
    else vi.mocked(unlink).mockRejectedValueOnce(Error('terminated during cleanup'));
    await expect(namedSourceFile(f.jobs, f.root, f.id)).rejects.toThrow(/terminated/);
    const current = f.jobs.local(f.id)!;
    expect(readFileSync(join(f.root, current.relative_path!))).toEqual(f.bytes);
    expect(f.db.prepare('SELECT count(*) n FROM source_file_names').get()).toEqual({ n: 1 });
    f.db.close();
    const reopened = open(join(f.dir, 'db'));
    owned[owned.length - 1]!.db = reopened;
    const jobs = gmailFileJobs(reopened);
    await recoverFileRelocations(jobs, f.root);
    const path = await namedSourceFile(jobs, f.root, f.id);
    expect(readFileSync(path)).toEqual(f.bytes);
    expect(reopened.prepare('SELECT count(*) n FROM source_file_relocations').get()).toEqual({ n: 0 });
    expect(readdirSync(join(f.root, f.account))).toEqual(['Report.pdf']);
  },
);

it('can retry against retained bytes after keep disconnect fences a linked relocation', async () => {
  const f = setup();
  setSourceEnabled(f.db, f.account, true);
  const other = open(join(f.dir, 'db'));
  try {
    await expect(
      namedSourceFile(f.jobs, f.root, f.id, {
        afterLink: async () => {
          setSourceEnabled(other, f.account, false);
        },
      }),
    ).rejects.toThrow('stale-file-relocation');
    await recoverFileRelocations(f.jobs, f.root);
    expect(f.jobs.local(f.id)).toMatchObject({ state: 'downloaded', relative_path: f.relative });
    expect(getSourceConnection(f.db, f.account).enabled).toBe(0);
    expect(readFileSync(await namedSourceFile(f.jobs, f.root, f.id))).toEqual(f.bytes);
  } finally {
    other.close();
  }
});

it.each(['revision', 'fingerprint', 'path', 'job generation', 'connection generation'] as const)(
  'fences %s changes from an independent writer after linking',
  async (change) => {
    const f = setup(),
      other = open(join(f.dir, 'db'));
    let currentPath = f.relative;
    try {
      await expect(
        namedSourceFile(f.jobs, f.root, f.id, {
          afterLink: async () => {
            if (change === 'revision')
              other.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(f.record.id);
            if (change === 'fingerprint')
              other.prepare("UPDATE gmail_attachments SET fingerprint='replacement' WHERE id=?").run(f.id);
            if (change === 'job generation')
              other
                .prepare('UPDATE gmail_attachment_downloads SET generation=generation+1 WHERE attachment_id=?')
                .run(f.id);
            if (change === 'connection generation')
              other.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(f.account);
            if (change === 'path') {
              currentPath = f.account + '/replacement.pdf';
              writeFileSync(join(f.root, currentPath), f.bytes);
              other
                .prepare('UPDATE gmail_attachment_downloads SET relative_path=? WHERE attachment_id=?')
                .run(currentPath, f.id);
            }
          },
        }),
      ).rejects.toThrow('stale-file-relocation');
      expect(f.jobs.local(f.id)?.relative_path).toBe(currentPath);
      expect(readFileSync(join(f.root, currentPath))).toEqual(f.bytes);
      await recoverFileRelocations(f.jobs, f.root);
      expect(f.jobs.local(f.id)?.relative_path).toBe(currentPath);
      expect(readFileSync(join(f.root, currentPath))).toEqual(f.bytes);
      expect(existsSync(join(f.root, f.account, 'Report.pdf'))).toBe(false);
      expect(f.db.prepare('SELECT count(*) n FROM source_file_relocations').get()).toEqual({ n: 0 });
    } finally {
      other.close();
    }
  },
);
