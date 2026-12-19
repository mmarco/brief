import { createHash } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { open } from '../../db';
import { config, discoverFiles, importBounds, usage, recover, claimPage, beginSend } from '../../db/fileIndex/queue';
import { fileIndexRuntime } from './runtime';
import { readFileEvidence } from '../../db/fileIndex/read';
import { analyze } from './provider';
import { preparePage } from '../fileMedia';
import { downloadVision } from '../fileMedia';
import type { IpcMainInvokeEvent } from 'electron';
vi.mock('./provider', () => ({
  checkRoute: vi.fn(async () => {}),
  analyze: vi.fn(async () => ({ description: 'A green cabin', ocr: 'Lodge' })),
}));
vi.mock('../fileMedia', () => ({
  setVisionDirectory: vi.fn(),
  visionInstalled: () => false,
  downloadVision: vi.fn(async () => {}),
  VISION_RECIPE: 'test',
  preparePage: vi.fn(async () => ({ jpeg: new Uint8Array([1]), nativeText: '', pageCount: 1 })),
  localOcr: async () => 'local OCR',
}));
vi.mock('../storage/sourceFileSafety', () => ({
  openSelectedSourceFile: async () => ({
    identity: { size: 1, inode: 2, device: 1 },
    file: {
      read: async (bytes: Buffer) => {
        bytes[0] = 1;
        return { bytesRead: 1 };
      },
      close: async () => {},
    },
  }),
}));
it('starts without Settings, reuses identical bytes and retains offline OCR', async () => {
  const db = open(':memory:');
  const acquireText = vi.fn(async () => {});
  const runtime = fileIndexRuntime({
    acquireText,
    db: () => db,
    keys: () => ({ ANTHROPIC_API_KEY: 'key' }),
    vendor: () => ({ backend: 'anthropic', model: 'claude-haiku-4-5' }),
    resolve: async () => null,
    directory: () => '',
    backfill: () => ({ knowledgeFiles: async () => ({ action: 'verify' as const, path: 'fixture' }) }),
  });
  const digest = createHash('sha256')
    .update(Buffer.from([1]))
    .digest('hex');
  const add = db.prepare(
    "INSERT INTO knowledge_added_files VALUES(?,'test.png','image/png',1,?,'1','2','ready',123,123)",
  );
  const event = {} as IpcMainInvokeEvent;
  try {
    add.run('a', digest);
    add.run('b', digest);
    expect(config(db)).toBeNull();
    await runtime.tick();
    expect(config(db)?.policy).toMatchObject({ vendor: 'anthropic', paused: false, allowance: 1000, excluded: [] });
    discoverFiles(db, [], importBounds(db));
    await runtime.tick();
    expect(analyze).toHaveBeenCalledTimes(1);
    await runtime.handlers.configureFileIndex(event, {
      vendor: 'anthropic',
      model: 'claude-haiku-4-5',
      paused: false,
      excluded: [],
      allowance: 1,
    });
    await runtime.tick();
    await runtime.tick();
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(readFileEvidence(db, 'added:b', digest, 1)?.ocr).toBe('Lodge');
    expect(usage(db, new Date())).toBe(1);
    expect(acquireText).toHaveBeenCalledTimes(1);
    expect(downloadVision).toHaveBeenCalledTimes(1);
    expect(runtime.handlers.fileIndexStatus().coverage).toEqual([
      expect.objectContaining({ source: 'added', files: 2, complete: 2, oldest: 123, provider: 2 }),
    ]);
    add.run('c', digest);
    discoverFiles(db, [], {});
    const pending = claimPage(db)!;
    beginSend(db, pending, null, new Date());
    recover(db);
    expect(claimPage(db)).toBeUndefined();
    await runtime.handlers.configureFileIndex(event, {
      vendor: null,
      model: '',
      paused: false,
      excluded: [],
      allowance: null,
    });
    db.prepare('DELETE FROM knowledge_added_files').run();
    db.prepare(
      "INSERT INTO knowledge_added_files VALUES('pdf','test.pdf','application/pdf',1,?,'1','2','ready',123,123)",
    ).run(digest);
    discoverFiles(db, [], {});
    vi.mocked(preparePage).mockImplementation(async (_bytes, _mime, page) => {
      if (page === 2) throw Error('damaged');
      return { jpeg: new Uint8Array([1]), nativeText: 'page ' + page, pageCount: 3 };
    });
    await runtime.tick();
    await runtime.tick();
    await runtime.tick();
    expect(readFileEvidence(db, 'added:pdf', digest, 2)?.status).toContain('unavailable');
    expect(readFileEvidence(db, 'added:pdf', digest, 3)?.nativeText).toBe('page 3');
    runtime.handlers.fileIndexAction(event, 'pause');
    await runtime.handlers.configureFileIndex(event, { change: 'search', allowance: 120 });
    await runtime.handlers.configureFileIndex(event, {
      change: 'vision',
      vendor: 'anthropic',
      model: 'new-vision',
      enabled: true,
    });
    expect(config(db)?.policy).toMatchObject({
      paused: true,
      vendor: 'anthropic',
      model: 'new-vision',
      excluded: [],
      allowance: 120,
    });
    await expect(
      runtime.handlers.configureFileIndex(event, { change: 'vision', vendor: 'openai', model: 'stale', enabled: true }),
    ).rejects.toThrow();
    await expect(
      runtime.handlers.configureFileIndex(event, {
        change: 'account',
        source: 'gmail',
        accountId: 'unknown',
        enabled: false,
      }),
    ).rejects.toThrow();
  } finally {
    runtime.stop();
    db.close();
  }
});
