import { afterEach, describe, expect, it } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  rmSync,
  symlinkSync,
  rmdirSync,
  renameSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { setSourceEnabled, getSourceConnection } from '../../db/source/sourceAccounts';
import type { SourceKind } from '../../source/contract';
import { gmailFileJobs } from './gmailFileStore';
import { appleMailFileJobs } from './appleMailFileStore';
import { imessageFileJobs } from './imessageFileStore';
import { whatsappFileJobs } from './whatsappFileStore';
import { namedSourceFile, recoverFileRelocations, type FileNamingHooks } from './sourceFileNaming';
import { cleanupSourceFiles, publishSourceFiles, type SourceFileJobs, type SourceFileJob } from './sourceFileStore';
import { sourceFileMinute } from '../../shared/node/sourceFileName';
import { withRunActivity } from '../../shared/node/runActivity';
const kinds = ['gmail', 'apple-mail', 'imessage', 'whatsapp'] as const;
type Kind = (typeof kinds)[number];
const ports: Record<Kind, (db: Db) => SourceFileJobs<SourceFileJob>> = {
  gmail: gmailFileJobs,
  'apple-mail': appleMailFileJobs,
  imessage: imessageFileJobs,
  whatsapp: whatsappFileJobs,
};
const tables: Record<Kind, string> = {
  gmail: 'gmail_attachment_downloads',
  'apple-mail': 'apple_mail_attachment_downloads',
  imessage: 'imessage_attachment_copies',
  whatsapp: 'whatsapp_attachment_downloads',
};
const attachmentTables: Record<Kind, string> = {
  gmail: 'gmail_attachments',
  'apple-mail': 'apple_mail_attachments',
  imessage: 'imessage_attachments',
  whatsapp: 'whatsapp_attachments',
};
const made: Array<{ db: Db; dir: string }> = [];
afterEach(() => {
  for (const f of made.splice(0)) {
    f.db.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});
function setup(kind: Kind = 'gmail') {
  const dir = mkdtempSync(join(tmpdir(), 'brief-naming-'));
  const db = open(join(dir, 'db'));
  made.push({ db, dir });
  const root = join(dir, 'files');
  const jobs = ports[kind](db);
  const seed = (key: string, filename = 'Statement.pdf', bytes = Buffer.from('exact private bytes'), legacy = true) => {
    const record = seedRecord(db, kind as SourceKind, key, {
      edit: (p) => {
        if (p.source === 'gmail')
          p.attachments = [
            {
              partKey: '1',
              attachmentId: 'provider',
              filename,
              mimeType: 'application/pdf',
              disposition: 'attachment',
              contentId: null,
              size: bytes.length,
              bodyFormat: null,
              charset: null,
              inlineData: null,
            },
          ];
        if (p.source === 'apple-mail')
          p.attachments = [
            {
              partKey: '1',
              filename,
              mimeType: 'application/pdf',
              disposition: 'attachment',
              contentId: null,
              size: bytes.length,
              bodyFormat: null,
              charset: null,
              locator: null,
            },
          ];
        if (p.source === 'imessage')
          p.attachments = [
            {
              key: '1',
              filename,
              transferName: filename,
              uti: null,
              mimeType: null,
              size: bytes.length,
              sticker: false,
              originalPath: null,
              missing: false,
            },
          ];
        if (p.source === 'whatsapp')
          p.attachments = [
            {
              key: '1',
              mediaType: 'image',
              filename: filename || null,
              mimeType: 'image/jpeg',
              size: bytes.length,
              caption: null,
              downloadable: true,
              unavailableAt: null,
            },
          ];
      },
    });
    const id = (
      db.prepare(`SELECT id FROM ${attachmentTables[kind]} WHERE record_id=?`).get(record.id) as { id: string }
    ).id;
    const account = record.account_id;
    mkdirSync(join(root, account), { recursive: true });
    const relative = account + '/' + id + '-legacy';
    const path = join(root, relative);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (legacy) {
      writeFileSync(path, bytes, { mode: 0o600 });
      db.prepare(
        `UPDATE ${tables[kind]} SET state=?,phase='ready',relative_path=?,byte_count=?,digest=? WHERE attachment_id=?`,
      ).run(jobs.readyState, relative, bytes.length, digest, id);
    }
    return { id, account, path, relative, bytes, digest };
  };
  return { db, dir, root, jobs, seed, kind };
}
for (const kind of kinds)
  describe(kind + ' named copies', () => {
    it('names retained legacy bytes locally and coalesces repeated Reveal', async () => {
      const f = setup(kind),
        a = f.seed('first');
      setSourceEnabled(f.db, a.account, false);
      const [one, two] = await Promise.all([
        namedSourceFile(f.jobs, f.root, a.id),
        namedSourceFile(f.jobs, f.root, a.id),
      ]);
      expect(one).toBe(two);
      expect(basename(one)).toBe('Statement.pdf');
      expect(readFileSync(one)).toEqual(a.bytes);
      expect(existsSync(a.path)).toBe(false);
      expect(f.jobs.snapshot(a.id)?.filename).toBe('Statement.pdf');
      expect(await namedSourceFile(f.jobs, f.root, a.id)).toBe(one);
      await cleanupSourceFiles(f.jobs, f.root);
      expect(readdirSync(join(f.root, a.account))).toEqual(['Statement.pdf']);
    });
    it('uses flat timestamp names and a stable ID for same-minute duplicates', async () => {
      const f = setup(kind),
        a = f.seed('first'),
        b = f.seed('second'),
        c = f.seed('third');
      const timestamp = Date.parse('2026-09-27T18:35:00Z');
      const messages = kind === 'apple-mail' ? 'apple_mail_messages' : kind + '_messages';
      f.db.prepare(`UPDATE ${messages} SET timestamp=?`).run(timestamp);
      const one = await namedSourceFile(f.jobs, f.root, a.id),
        two = await namedSourceFile(f.jobs, f.root, b.id),
        three = await namedSourceFile(f.jobs, f.root, c.id);
      const minute = sourceFileMinute(timestamp, timestamp, Intl.DateTimeFormat().resolvedOptions().timeZone);
      expect(basename(one)).toBe('Statement.pdf');
      expect(basename(two)).toBe(`Statement (${minute}).pdf`);
      expect(basename(three)).toMatch(new RegExp(' ' + c.id.slice(0, 8) + '\\)\\.pdf$'));
      expect(readFileSync(two)).toEqual(b.bytes);
      expect([one, two, three].every((p) => basename(dirname(p)) === a.account)).toBe(true);
    });
    it('preserves a replacement at the legacy path after relocation and later cleanup', async () => {
      const f = setup(kind),
        a = f.seed('legacy');
      await namedSourceFile(f.jobs, f.root, a.id);
      writeFileSync(a.path, 'unrelated replacement');
      await cleanupSourceFiles(f.jobs, f.root);
      expect(readFileSync(a.path, 'utf8')).toBe('unrelated replacement');
    });
    it('preserves a same-content replacement at the old path before committed cleanup', async () => {
      const f = setup(kind),
        a = f.seed('legacy');
      await namedSourceFile(f.jobs, f.root, a.id, {
        afterCommit: async () => {
          // Simulate a committed045 cleanup row, before ownership fields existed.
          const cleanup = kind === 'apple-mail' ? 'apple_mail_file_cleanup' : kind + '_file_cleanup';
          f.db
            .prepare(`UPDATE ${cleanup} SET expected_device=NULL,expected_inode=NULL WHERE relative_path=?`)
            .run(a.relative);
          renameSync(a.path, a.path + '-owned');
          writeFileSync(a.path, a.bytes);
        },
      });
      expect(readFileSync(a.path)).toEqual(a.bytes);
      await cleanupSourceFiles(f.jobs, f.root);
      expect(readFileSync(a.path)).toEqual(a.bytes);
    });
    it('publishes new bytes with the same naming policy and never overwrites an occupant', async () => {
      const f = setup(kind),
        a = f.seed('new', 'Statement.pdf', Buffer.from('new bytes'), false);
      setSourceEnabled(f.db, a.account, true);
      writeFileSync(join(f.root, a.account, 'Statement.pdf'), 'external occupant');
      if (kind === 'whatsapp')
        f.db.prepare('UPDATE whatsapp_attachment_downloads SET requested_at=1 WHERE attachment_id=?').run(a.id);
      const generation = getSourceConnection(f.db, a.account).generation;
      await publishSourceFiles(f.db, f.jobs, f.root, a.account, generation, new AbortController().signal, {
        cancelledCode: 'cancelled',
        failedCode: 'failed',
        maxJobs: 1,
        acquire: async (_j, path) => {
          writeFileSync(path, a.bytes, { flag: 'wx' });
        },
      });
      const row = f.jobs.local(a.id)!;
      expect(row.state).toBe(f.jobs.readyState);
      expect(row.relative_path).toMatch(/Statement \(.*\)\.pdf$/);
      expect(readFileSync(join(f.root, a.account, 'Statement.pdf'), 'utf8')).toBe('external occupant');
      expect(readFileSync(join(f.root, row.relative_path!))).toEqual(a.bytes);
      expect(readdirSync(join(f.root, a.account))).toHaveLength(2);
    });
  });
for (const boundary of ['afterIntent', 'afterLink', 'afterVerify', 'afterCommit'] as const)
  it('recovers interruption ' + boundary + ' without losing the verified copy', async () => {
    const f = setup(),
      a = f.seed('legacy');
    const hook: FileNamingHooks = {
      [boundary]: async () => {
        throw new Error('termination boundary');
      },
    };
    await expect(namedSourceFile(f.jobs, f.root, a.id, hook)).rejects.toThrow('termination boundary');
    const current = f.jobs.local(a.id)!;
    expect(readFileSync(join(f.root, current.relative_path!))).toEqual(a.bytes);
    await recoverFileRelocations(f.jobs, f.root);
    const path = await namedSourceFile(f.jobs, f.root, a.id);
    expect(basename(path)).toBe('Statement.pdf');
    expect(readFileSync(path)).toEqual(a.bytes);
    expect(f.db.prepare('SELECT count(*) n FROM source_file_relocations').get()).toEqual({ n: 0 });
  });
it('fences replacement/deletion through an independent SQLite writer and preserves unrelated files', async () => {
  const f = setup(),
    a = f.seed('legacy');
  const other = open(join(f.dir, 'db'));
  try {
    await expect(
      namedSourceFile(f.jobs, f.root, a.id, {
        afterLink: async () => {
          other.prepare('DELETE FROM source_records WHERE id=?').run('gmail:legacy');
        },
      }),
    ).rejects.toThrow('stale-file-relocation');
    await recoverFileRelocations(f.jobs, f.root);
    expect(existsSync(join(f.root, a.account, 'Statement.pdf'))).toBe(false);
    expect(existsSync(a.path)).toBe(true); // Last copy stays until source cleanup.
  } finally {
    other.close();
  }
});
it('keeps the old copy ready after a local destination refusal and can retry', async () => {
  const f = setup(),
    a = f.seed('legacy');
  symlinkSync(f.dir, join(f.root, a.account, 'Statement.pdf'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(namedSourceFile(f.jobs, f.root, a.id)).rejects.toThrow('unsafe-file-symlink');
  expect(f.jobs.local(a.id)?.state).toBe(f.jobs.readyState);
  expect(readFileSync(a.path)).toEqual(a.bytes);
  if (process.platform === 'win32') rmdirSync(join(f.root, a.account, 'Statement.pdf'));
  else rmSync(join(f.root, a.account, 'Statement.pdf'));
  expect(basename(await namedSourceFile(f.jobs, f.root, a.id))).toBe('Statement.pdf');
});
it('recognizes generic iMessage bytes during both publication and legacy naming', async () => {
  const f = setup('imessage');
  const png = Buffer.alloc(64);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(13, 8);
  png.write('IHDR', 12);
  png.writeUInt32BE(180, 16);
  png.writeUInt32BE(180, 20);
  const a = f.seed('image', 'image.pluginPayloadAttachment', png);
  const path = await namedSourceFile(f.jobs, f.root, a.id);
  expect(basename(path)).toBe('image.png');
  expect(readFileSync(path)).toEqual(png);
  const b = f.seed('unknown', 'unknown.pluginPayloadAttachment');
  expect(basename(await namedSourceFile(f.jobs, f.root, b.id))).toBe('unknown.pluginPayloadAttachment');
  const c = f.seed('new-image', 'image.pluginPayloadAttachment', png, false);
  setSourceEnabled(f.db, c.account, true);
  await publishSourceFiles(
    f.db,
    f.jobs,
    f.root,
    c.account,
    getSourceConnection(f.db, c.account).generation,
    new AbortController().signal,
    {
      cancelledCode: 'cancelled',
      failedCode: 'failed',
      maxJobs: 1,
      acquire: async (_job, path) => {
        writeFileSync(path, png, { flag: 'wx' });
      },
    },
  );
  const published = f.jobs.local(c.id)!;
  expect(published.state).toBe(f.jobs.readyState);
  expect(published.relative_path).toMatch(/image \(.*\)\.png$/);
  expect(readFileSync(join(f.root, published.relative_path!))).toEqual(png);
});
it('keeps the last verified old copy and durable intent when a committed destination is replaced', async () => {
  const f = setup(),
    a = f.seed('legacy');
  await expect(
    namedSourceFile(f.jobs, f.root, a.id, {
      afterCommit: async () => {
        throw Error('crash');
      },
    }),
  ).rejects.toThrow('crash');
  const destination = join(f.root, f.jobs.local(a.id)!.relative_path!);
  // Unlink first: writing through the hard link would also corrupt the retained copy.
  rmSync(destination);
  writeFileSync(destination, Buffer.alloc(a.bytes.length, 1));
  await expect(recoverFileRelocations(f.jobs, f.root)).rejects.toThrow('local-file-changed');
  expect(readFileSync(a.path)).toEqual(a.bytes);
  expect(f.db.prepare('SELECT phase FROM source_file_relocations').get()).toEqual({ phase: 'committed' });
  rmSync(destination);
  writeFileSync(destination, a.bytes);
  await recoverFileRelocations(f.jobs, f.root);
  expect(existsSync(a.path)).toBe(false);
  expect(readFileSync(destination)).toEqual(a.bytes);
  expect(f.db.prepare('SELECT count(*) n FROM source_file_relocations').get()).toEqual({ n: 0 });
});
it('preserves an unrelated occupant while abandoning a stale relocation and cleaning its old copy', async () => {
  const f = setup(),
    a = f.seed('legacy');
  await expect(
    namedSourceFile(f.jobs, f.root, a.id, {
      afterLink: async () => {
        throw Error('crash');
      },
    }),
  ).rejects.toThrow('crash');
  const destination = join(f.root, a.account, 'Statement.pdf');
  rmSync(destination);
  writeFileSync(destination, 'unrelated occupant');
  f.db
    .prepare('INSERT INTO gmail_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)')
    .run('old', a.account, a.relative);
  f.db
    .prepare('INSERT INTO gmail_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)')
    .run('destination', a.account, a.account + '/Statement.pdf');
  f.db.prepare('DELETE FROM source_records WHERE id=?').run('gmail:legacy');
  await cleanupSourceFiles(f.jobs, f.root, a.account);
  expect(readFileSync(destination, 'utf8')).toBe('unrelated occupant');
  expect(existsSync(a.path)).toBe(false);
  expect(f.db.prepare('SELECT count(*) n FROM source_file_relocations').get()).toEqual({ n: 0 });
  expect(f.jobs.cleanupPage(a.account)).toEqual([]);
});
it('retries legacy naming around an occupied readable leaf without deleting external bytes', async () => {
  const f = setup(),
    a = f.seed('legacy');
  const occupant = join(f.root, a.account, 'Statement.pdf');
  writeFileSync(occupant, 'external bytes');
  const path = await namedSourceFile(f.jobs, f.root, a.id);
  expect(basename(path)).toMatch(/^Statement \(.*\)\.pdf$/);
  expect(readFileSync(path)).toEqual(a.bytes);
  expect(readFileSync(occupant, 'utf8')).toBe('external bytes');
  expect(existsSync(a.path)).toBe(false);
  await cleanupSourceFiles(f.jobs, f.root, a.account);
  expect(readFileSync(occupant, 'utf8')).toBe('external bytes');
});
it('does not let stale cleanup remove a current named path', async () => {
  const f = setup(),
    a = f.seed('legacy');
  const path = await namedSourceFile(f.jobs, f.root, a.id);
  const row = f.jobs.local(a.id)!;
  f.db
    .prepare('INSERT INTO gmail_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)')
    .run('stale', a.account, row.relative_path);
  await cleanupSourceFiles(f.jobs, f.root);
  expect(readFileSync(path)).toEqual(a.bytes);
});
it('restarts against the durable journal on a reopened owned profile', async () => {
  const f = setup(),
    a = f.seed('legacy');
  await expect(
    namedSourceFile(f.jobs, f.root, a.id, {
      afterLink: async () => {
        throw Error('crash');
      },
    }),
  ).rejects.toThrow('crash');
  f.db.close();
  const reopened = open(join(f.dir, 'db'));
  made[made.length - 1]!.db = reopened;
  const jobs = gmailFileJobs(reopened);
  await recoverFileRelocations(jobs, f.root);
  expect(readFileSync(await namedSourceFile(jobs, f.root, a.id))).toEqual(a.bytes);
});
it('keeps filenames stable when a failed publication is retried with another attempt', async () => {
  const f = setup(),
    a = f.seed('new', 'Report.pdf', Buffer.from('bytes'), false);
  setSourceEnabled(f.db, a.account, true);
  const generation = getSourceConnection(f.db, a.account).generation;
  let name = '';
  const options = {
    cancelledCode: 'cancelled',
    failedCode: 'failed',
    maxJobs: 1,
    acquire: async (_j: SourceFileJob, path: string) => {
      writeFileSync(path, a.bytes, { flag: 'wx' });
    },
  };
  await publishSourceFiles(f.db, f.jobs, f.root, a.account, generation, new AbortController().signal, options, {
    afterRename: async () => {
      name = f.jobs.local(a.id)!.relative_path!;
      throw Error('local failure');
    },
  });
  f.db.prepare("UPDATE gmail_attachment_downloads SET state='pending' WHERE attachment_id=?").run(a.id);
  await publishSourceFiles(f.db, f.jobs, f.root, a.account, generation, new AbortController().signal, options);
  expect(f.jobs.local(a.id)!.relative_path).toBe(name);
  expect(readdirSync(join(f.root, a.account))).toEqual(['Report.pdf']);
});
it('source deletion fences an in-flight Reveal and cleans both journaled paths', async () => {
  const f = setup(),
    a = f.seed('legacy');
  let ready!: () => void, release!: () => void;
  const intent = new Promise<void>((resolve) => {
      ready = resolve;
    }),
    pause = new Promise<void>((resolve) => {
      release = resolve;
    });
  const reveal = namedSourceFile(f.jobs, f.root, a.id, {
    afterLink: async () => {
      ready();
      await pause;
    },
  });
  const rejected = expect(reveal).rejects.toThrow('stale-file-relocation');
  await intent;
  f.db
    .prepare("UPDATE source_connections SET enabled=0,phase='deleting',generation=generation+1 WHERE account_id=?")
    .run(a.account);
  // Source repositories queue existing copies before deleting record rows.
  f.db
    .prepare('INSERT INTO gmail_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)')
    .run('original', a.account, a.relative);
  f.db.prepare('DELETE FROM source_records WHERE id=?').run('gmail:legacy');
  const cleanup = cleanupSourceFiles(f.jobs, f.root, a.account);
  release();
  await rejected;
  await cleanup;
  expect(readdirSync(join(f.root, a.account))).toEqual([]);
  expect(f.db.prepare('SELECT count(*) n FROM source_file_names').get()).toEqual({ n: 0 });
  expect(f.db.prepare('SELECT count(*) n FROM source_file_relocations').get()).toEqual({ n: 0 });
});
// Value: protects=a file batch of quick copies counts as its source run's progress, so main's progress deadline never ends a batch that is still publishing (refactoring-roadmap-2026-10 D9); fails_when=publishSourceFiles stops calling noteRunActivity per job (only the transfer watcher, which never polls a copy that finishes at once, would be left to report); why_new=sourceFileProgress.test covers only growth during a transfer, nothing covers the per-job note; seam=none (withRunActivity, the public run context)
it('notes run activity once per published job, even when no transfer is slow enough to be polled', async () => {
  const f = setup(),
    a = f.seed('one', 'One.pdf', Buffer.from('one'), false),
    b = f.seed('two', 'Two.pdf', Buffer.from('two'), false);
  setSourceEnabled(f.db, a.account, true);
  const generation = getSourceConnection(f.db, a.account).generation;
  let notes = 0;
  await withRunActivity(
    () => notes++,
    () =>
      publishSourceFiles(f.db, f.jobs, f.root, a.account, generation, new AbortController().signal, {
        cancelledCode: 'cancelled',
        failedCode: 'failed',
        // The transfer watcher never polls here, so every note comes from the batch itself.
        progressOptions: { every: () => () => undefined },
        acquire: async (job, path) => {
          writeFileSync(path, job.id === a.id ? a.bytes : b.bytes, { flag: 'wx' });
        },
      }),
  );
  expect([f.jobs.local(a.id)?.state, f.jobs.local(b.id)?.state]).toEqual([f.jobs.readyState, f.jobs.readyState]);
  expect(notes).toBe(2);
});

it.runIf(process.platform === 'win32').each(kinds)(
  'reserves legal case-insensitive Windows copies across restart without changing %s source metadata',
  async (kind) => {
    const f = setup(kind);
    const filenames = [
      'CON.txt',
      'Photo.PNG',
      'photo.png',
      'Reçu <draft>?.pdf',
      'É.PDF',
      'e\u0301.pdf',
      '🙂'.repeat(200) + '.tar.gz',
    ];
    const files = filenames.map((name, i) => f.seed('windows-' + i, name, Buffer.from('original ' + i)));
    let jobs = f.jobs;
    const first = files[0]!;
    await expect(
      namedSourceFile(jobs, f.root, first.id, {
        afterLink: async () => {
          throw Error('owned interruption');
        },
      }),
    ).rejects.toThrow('owned interruption');
    const reservation = f.db
      .prepare('SELECT basename,token FROM source_file_names WHERE attachment_id=?')
      .get(first.id);
    f.db.close();
    const reopened = open(join(f.dir, 'db'));
    made[made.length - 1]!.db = reopened;
    jobs = ports[kind](reopened);
    await recoverFileRelocations(jobs, f.root);
    const paths: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i]!,
        before = jobs.snapshot(file.id)!;
      expect(before.filename).toBe(filenames[i]);
      const path = await namedSourceFile(jobs, f.root, file.id);
      paths.push(path);
      expect(readFileSync(path)).toEqual(file.bytes);
      expect(jobs.snapshot(file.id)?.filename).toBe(filenames[i]);
      expect(jobs.snapshot(file.id)?.fingerprint).toBe(before.fingerprint);
      expect(await namedSourceFile(jobs, f.root, file.id)).toBe(path);
      expect(basename(path)).not.toMatch(/[<>:"/\\|?*\x00-\x1f]/);
      expect(basename(path)).not.toMatch(/[. ]$/);
      expect(Buffer.byteLength(basename(path))).toBeLessThanOrEqual(240);
    }
    expect(basename(paths[0]!)).toBe('_CON.txt');
    expect(new Set(paths.map((p) => basename(p).normalize('NFD').toLowerCase())).size).toBe(files.length);
    expect(
      reopened.prepare('SELECT basename,token FROM source_file_names WHERE attachment_id=?').get(first.id),
    ).toEqual(reservation);
    expect(readdirSync(join(f.root, first.account))).toHaveLength(files.length);
  },
);
