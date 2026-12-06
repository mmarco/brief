/**
 * Obsidian embedded media (add-obsidian-source D104) through #90's pipeline:
 * displayed from the vault, never copied, only for a live note of a readable,
 * connected vault, and only while the file is the one the last check recorded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db/index';
import { ensureSourceAccount, setSourceEnabled } from '../../db/source/sourceAccounts';
import { bindObsidianVault, setObsidianAccountState } from '../../db/obsidian/obsidian';
import { runObsidianSource } from '../obsidianSourceDriver';
import { inProcessReader } from '../ipc/testing/reader';
import { createContentMedia, type ContentMedia, type MediaOwner } from './contentMedia';
import { mediaResponse } from './sourceMediaProtocol';
import * as fileSafety from '../storage/sourceFileSafety';
import { MediaPipeline } from './media-pipeline';

const MEDIA = join(__dirname, '..', '..', 'connectors', 'testing', 'media');
const owner: MediaOwner = { window: 1, frame: '1:1' };
let dir: string, vault: string, db: Db, accountId: string, media: ContentMedia;
beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-obsidian-media-')));
  vault = join(dir, 'Vault');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  mkdirSync(join(vault, '_attachments'));
  copyFileSync(join(MEDIA, 'photo.png'), join(vault, '_attachments', 'photo.png'));
  copyFileSync(join(MEDIA, 'clip.webm'), join(vault, '_attachments', 'clip.webm'));
  writeFileSync(join(vault, '_attachments', 'report.pdf'), '%PDF-1.4 synthetic');
  writeFileSync(
    join(vault, 'Note.md'),
    'Look: ![[photo.png]] and ![[clip.webm]] and ![[report.pdf]] and again ![[photo.png]]',
  );
  db = open(join(dir, 'brief.db'));
  accountId = ensureSourceAccount(db, 'obsidian', `obsidian:${vault}`).id;
  setSourceEnabled(db, accountId, true);
  const st = statSync(vault, { bigint: true });
  bindObsidianVault(db, accountId, { path: vault, device: String(st.dev), inode: String(st.ino), name: 'Vault' }, 1);
  await check();
  media = createContentMedia({
    db: () => db,
    reader: () => inProcessReader(() => db),
    root: () => join(dir, 'source-files'),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  media.dispose();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
const check = () => runObsidianSource(db, { accountId, signal: new AbortController().signal });
const noteId = (): string =>
  db.prepare("SELECT record_id FROM obsidian_notes WHERE path='Note.md'").pluck().get() as string;
// Obsidian embeds show only in the note's Content detail: the retained-record detail owner.
const prepare = () => media.prepare(owner, noteId(), () => true, undefined, undefined, 'retained-reader');

describe('Obsidian embeds in the gallery', () => {
  it('keeps expanded formats Reveal-only and refuses conversion and PDF work for vault embeds', async () => {
    for (const name of ['photo.heic', 'pages.tiff', 'static.svg', 'tone.mp3'])
      copyFileSync(join(MEDIA, 'formats', name), join(vault, '_attachments', name));
    writeFileSync(
      join(vault, 'Note.md'),
      '![[photo.png]] ![[photo.heic]] ![[pages.tiff]] ![[static.svg]] ![[tone.mp3]] ![[report.pdf]]',
    );
    await check();
    const work = vi.fn(),
      pdf = vi.fn();
    const scoped = createContentMedia({
      db: () => db,
      reader: () => inProcessReader(() => db),
      root: () => join(dir, 'source-files'),
      pipeline: { prepare: work, release: vi.fn(), reconcile: vi.fn(async () => {}) } as never,
      pdf: { open: pdf, stop: vi.fn() },
    });
    try {
      const manifest = (await scoped.prepare(owner, noteId(), () => true))!;
      expect(manifest.attachments[0]).toMatchObject({
        filename: 'photo.png',
        kind: 'image',
        preview: 'ready',
        state: 'available',
      });
      expect(manifest.attachments.slice(1).map((a) => [a.filename, a.kind, a.preview, a.url])).toEqual([
        ['photo.heic', 'unsupported', 'unsupported', null],
        ['pages.tiff', 'unsupported', 'unsupported', null],
        ['static.svg', 'unsupported', 'unsupported', null],
        ['tone.mp3', 'unsupported', 'unsupported', null],
        ['report.pdf', 'unsupported', 'unsupported', null],
      ]);
      for (const attachment of manifest.attachments) {
        expect(
          await scoped.prepareFile(owner, {
            grantId: manifest.grantId,
            fileId: attachment.id,
            requestId: 'a'.repeat(64),
            page: 0,
            normalize: true,
          }),
        ).toBeNull();
        expect(await scoped.openPdf(owner, manifest.grantId, attachment.id)).toBe(false);
      }
      expect(work).not.toHaveBeenCalled();
      expect(pdf).not.toHaveBeenCalled();
      expect(existsSync(join(dir, 'source-files'))).toBe(false);
    } finally {
      scoped.dispose();
    }
  });
  it('revokes a deleted vault grant without entering the private-copy cache or altering vault files', async () => {
    const pipeline = new MediaPipeline({
      root: join(dir, 'media-previews'),
      workerPath: 'unused',
      font: 'unused',
      current: () => false,
      helpers: async () => {
        throw new Error('unexpected helper');
      },
    });
    const scoped = createContentMedia({
      db: () => db,
      reader: () => inProcessReader(() => db),
      root: () => join(dir, 'source-files'),
      pipeline,
    });
    const before = readFileSync(join(vault, '_attachments', 'photo.png'));
    try {
      const manifest = (await scoped.prepare(owner, noteId(), () => true))!;
      const url = manifest.attachments[0]!.url!;
      expect(scoped.allowed(owner, url)).toBe(true);
      await expect(scoped.deleteAccount('obsidian', accountId)).resolves.toBeUndefined();
      expect(scoped.allowed(owner, url)).toBe(false);
      expect(readFileSync(join(vault, '_attachments', 'photo.png'))).toEqual(before);
      expect(existsSync(join(dir, 'source-files'))).toBe(false);
      expect(existsSync(join(dir, 'media-previews'))).toBe(false);
    } finally {
      await scoped.stop();
    }
  });
  it('offers the image and video from the vault, lists the PDF for Reveal, once each, in embed order', async () => {
    const manifest = (await prepare())!;
    expect(manifest.source).toBe('obsidian');
    expect(manifest.attachments.map((a) => [a.filename, a.kind, a.state, !!a.url])).toEqual([
      ['photo.png', 'image', 'available', true],
      ['clip.webm', 'video', 'available', true],
      ['report.pdf', 'unsupported', 'available', false],
    ]);
    const response = await mediaResponse(media, new Request(manifest.attachments[0]!.url!));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(readFileSync(join(vault, '_attachments', 'photo.png')));
    // Nothing was copied into Brief's private file folders.
    expect(existsSync(join(dir, 'source-files'))).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(
      ['Vault', 'brief.db', 'brief.db-shm', 'brief.db-wal'].filter((n) => existsSync(join(dir, n))).sort(),
    );
  });
  it('shows an image edited after the last check as changed until the next check records it', async () => {
    await new Promise((r) => setTimeout(r, 5));
    writeFileSync(join(vault, '_attachments', 'photo.png'), readFileSync(join(MEDIA, 'photo.jpg')));
    const stale = (await prepare())!;
    expect(stale.attachments[0]).toMatchObject({ filename: 'photo.png', state: 'changed', url: null });
    await check();
    expect((await prepare())!.attachments[0]).toMatchObject({
      state: 'available',
      url: expect.stringMatching(/^brief-media:/),
    });
  });
  it('refuses a file replaced by a symbolic link when the OS permits creating it', async (ctx) => {
    const outside = join(dir, 'outside.png');
    copyFileSync(join(MEDIA, 'photo.png'), outside);
    rmSync(join(vault, '_attachments', 'photo.png'));
    try {
      symlinkSync(outside, join(vault, '_attachments', 'photo.png'));
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
        ctx.skip();
        return;
      }
      throw error;
    }
    expect((await prepare())!.attachments[0]).toMatchObject({ state: 'changed', url: null });
  });
  it('refuses traversal and directory junctions inside the vault', async () => {
    await expect(fileSafety.safeVaultFilePath(vault, '../outside.png')).rejects.toThrow('invalid-file-path');
    await expect(fileSafety.safeVaultFilePath(vault, '/etc/hosts')).rejects.toThrow('invalid-file-path');
    renameSync(join(vault, '_attachments'), join(dir, 'moved'));
    symlinkSync(join(dir, 'moved'), join(vault, '_attachments'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(fileSafety.safeVaultFilePath(vault, '_attachments/clip.webm')).rejects.toThrow('unsafe-file-symlink');
  });
  it('opens the vault file through the vault mode when it is available (the spy below sees it)', async () => {
    const opened = vi.spyOn(fileSafety, 'openVaultFile');
    await prepare();
    expect(opened).toHaveBeenCalled();
  });
  it.each([
    [
      'a removed note',
      'note-removed',
      () => {
        rmSync(join(vault, 'Note.md'));
        writeFileSync(join(vault, 'Other.md'), 'x');
        return check();
      },
    ],
    [
      'a disconnected vault kept',
      'disconnected',
      async () => {
        setSourceEnabled(db, accountId, false);
      },
    ],
    [
      'a blocked vault',
      'vault-unavailable',
      async () => {
        setObsidianAccountState(db, accountId, { access_state: 'permission-needed' }, 2);
      },
    ],
  ] as const)('%s grants nothing and reads no vault file', async (_name, state, arrange) => {
    await arrange();
    const opened = vi.spyOn(fileSafety, 'openVaultFile');
    const manifest = (await prepare())!;
    expect(manifest.attachments.every((a) => a.state === state && a.url === null)).toBe(true);
    expect(opened).not.toHaveBeenCalled();
  });
});

describe('Reveal of an embedded file', () => {
  it('shows the original in Finder by the embed id alone, and refuses once the note is removed', async () => {
    const { createContentIpc } = await import('../ipc/content');
    const revealed: string[] = [];
    const ipc = createContentIpc({
      db: () => db,
      reader: () => inProcessReader(() => db),
      filesRoot: () => join(dir, 'source-files'),
      reveal: (p) => revealed.push(p),
      summary: (s) => s,
      retry: {
        appleMail: () => undefined,
        gmail: () => undefined,
        imessage: () => undefined,
        whatsapp: () => undefined,
        slack: () => undefined,
        outlookMail: () => undefined,
      },
    });
    const pdf = (await prepare())!.attachments.find((a) => a.filename === 'report.pdf')!;
    await ipc.attachmentAction({} as never, pdf.id, 'reveal');
    expect(revealed).toEqual([join(vault, '_attachments', 'report.pdf')]);
    await expect(ipc.attachmentAction({} as never, pdf.id, 'retry')).rejects.toThrow('only be revealed');
    rmSync(join(vault, 'Note.md'));
    writeFileSync(join(vault, 'Other.md'), 'x');
    await check();
    await expect(ipc.attachmentAction({} as never, pdf.id, 'reveal')).rejects.toThrow('not available');
    expect(revealed).toHaveLength(1);
  });
});

describe('a retained or purged note (retain-deleted-source-records)', () => {
  it('a note Deleted at source gains no private copy, and Delete from Brief revokes it without touching the vault', async () => {
    const { acceptRecordDeletion, previewRecordDeletion } = await import('../../db/source/sourceRecordPurge');
    const { getSourceLifecycle } = await import('../../db/source/sourceLifecycle');
    const { createHash } = await import('node:crypto');
    const digest = (name: string) =>
      createHash('sha256')
        .update(readFileSync(join(vault, '_attachments', name)))
        .digest('hex');
    const before = ['photo.png', 'clip.webm', 'report.pdf'].map(digest);
    const id = noteId();
    const live = (await prepare())!;
    const url = live.attachments[0]!.url!;
    renameSync(join(vault, 'Note.md'), join(dir, 'Note.md.outside'));
    writeFileSync(join(vault, 'Other.md'), 'x');
    await check();
    expect(getSourceLifecycle(db, id)?.state).toBe('deleted-at-source');
    expect(media.allowed(owner, url)).toBe(false);
    const retained = (await media.prepare(owner, id, () => true, undefined, undefined, 'retained-reader'))!;
    expect(retained.attachments.every((a) => a.state === 'note-removed' && a.url === null)).toBe(true);
    const epoch = acceptRecordDeletion(db, previewRecordDeletion(db, id)!, Date.now()).epoch;
    media.revokeRecordMedia(id, epoch);
    expect(await media.prepare(owner, id, () => true, retained.grantId, undefined, 'retained-reader')).toBeNull();
    expect(existsSync(join(dir, 'source-files'))).toBe(false);
    expect(['photo.png', 'clip.webm', 'report.pdf'].map(digest)).toEqual(before);
    expect(readdirSync(join(vault, '_attachments')).sort()).toEqual(['clip.webm', 'photo.png', 'report.pdf']);
  });
});
