import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeSourceNoteStore } from './source-fixtures';
import { listNativeAccounts, noteStoreBinding } from './source-reader';
import { AppleNotesSourceConnector } from './source-connector';
import { canonical } from '../../source/fingerprint';
import type { SourceEnvelope } from '../../source/contract';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'brief-notes-connector-'));
  dirs.push(dir);
  const path = join(dir, 'NoteStore.sqlite');
  const db = makeSourceNoteStore(path);
  const accounts = listNativeAccounts(db);
  db.close();
  return { path, binding: noteStoreBinding(path), accounts };
}

describe('AppleNotesSourceConnector', () => {
  it('emits account-scoped committed checkpoints without legacy batches or a watcher', async () => {
    const { path, binding, accounts } = fixture();
    const connector = new AppleNotesSourceConnector({
      path,
      binding,
      epoch: 'epoch',
      account: accounts[0]!,
      accountId: 'source-account',
      generation: 3,
      operationId: 'operation',
      sequence: -1,
      checkpoint: null,
      signal: new AbortController().signal,
    });
    await connector.initialize({ stateDir: '' });
    const envelopes = [];
    for await (const e of connector.backfill()) envelopes.push(e);
    expect(envelopes.map((e) => e.type)).toEqual(['batch', 'batch']);
    expect(envelopes.map((e) => e.sequence)).toEqual([0, 1]);
    expect(envelopes[0]).toMatchObject({
      terminal: false,
      checkpoint: { after: 100, through: 200 },
      mutations: [{ payload: { nativeKey: 'same-native-key', accountKey: 'account-a' } }],
    });
    expect(envelopes[1]).toMatchObject({ terminal: true, mutations: [] });
    expect(envelopes.every((e) => e.source === 'apple-notes' && e.generation === 3)).toBe(true);
  });

  it('rejects replaced stores and account mismatches before publishing', async () => {
    const { path, binding, accounts } = fixture();
    const options = {
      path,
      binding,
      epoch: 'epoch',
      account: accounts[0]!,
      accountId: 'source-account',
      generation: 0,
      operationId: 'operation',
      sequence: -1,
      checkpoint: null,
      signal: new AbortController().signal,
    };
    await expect(
      new AppleNotesSourceConnector({ ...options, account: { rowId: 1, key: 'wrong' } }).initialize({ stateDir: '' }),
    ).rejects.toThrow('note-account-unavailable');
    await expect(
      new AppleNotesSourceConnector({ ...options, binding: { ...binding, inode: 'wrong' } }).initialize({
        stateDir: '',
      }),
    ).rejects.toThrow('notestore-reimport-required');
    await expect(
      new AppleNotesSourceConnector({
        ...options,
        open: () => {
          throw Object.assign(new Error('denied'), { code: 'EACCES' });
        },
      }).initialize({ stateDir: '' }),
    ).rejects.toThrow('denied');
    const walk = new AppleNotesSourceConnector(options).backfill()[Symbol.asyncIterator]();
    expect((await walk.next()).done).toBe(false);
    // Windows refuses replacing an open SQLite file. Close the held walk there,
    // then prove its original binding refuses the actual replacement on restart.
    if (process.platform === 'win32') await walk.return?.();
    renameSync(path, `${path}.replaced`);
    makeSourceNoteStore(path).close();
    const next =
      process.platform === 'win32'
        ? new AppleNotesSourceConnector(options).backfill()[Symbol.asyncIterator]().next()
        : walk.next();
    await expect(next).rejects.toThrow('notestore-reimport-required');
  });

  describe('a read page over the byte limit', () => {
    /** account-a's note plus four more (Z_PK 101-104), each with a long snippet. */
    function bigFixture() {
      const dir = mkdtempSync(join(tmpdir(), 'brief-notes-connector-'));
      dirs.push(dir);
      const path = join(dir, 'NoteStore.sqlite');
      const db = makeSourceNoteStore(path);
      const insert = db.prepare(`INSERT INTO ZICCLOUDSYNCINGOBJECT
        (Z_PK,Z_ENT,ZIDENTIFIER,ZTITLE1,ZSNIPPET,ZACCOUNT7,ZFOLDER,ZCREATIONDATE1,ZMODIFICATIONDATE1,ZISPINNED,ZMARKEDFORDELETION)
        VALUES (?,12,?,?,?,1,10,100,200,0,0)`);
      for (let pk = 101; pk <= 104; pk++) insert.run(pk, `note-a-${pk}`, `Note ${pk}`, 'x'.repeat(4000));
      const accounts = listNativeAccounts(db);
      db.close();
      return { path, binding: noteStoreBinding(path), account: accounts[0]! };
    }
    async function walk(maxBatchBytes: number) {
      const { path, binding, account } = bigFixture();
      const connector = new AppleNotesSourceConnector({
        path,
        binding,
        epoch: 'epoch',
        account,
        accountId: 'source-account',
        generation: 0,
        operationId: 'operation',
        sequence: -1,
        checkpoint: null,
        signal: new AbortController().signal,
        maxBatchBytes,
      });
      const envelopes: SourceEnvelope[] = [];
      for await (const e of connector.backfill()) envelopes.push(e);
      return envelopes.filter((e) => e.type === 'batch' && e.mutations.length > 0);
    }
    const keys = (e: SourceEnvelope) =>
      e.type === 'batch' ? e.mutations.map((m) => (m.type === 'upsert' ? m.payload.nativeKey : m.nativeKey)) : [];
    const after = (e: SourceEnvelope) => (e.checkpoint as { after: number }).after;
    const all = ['same-native-key', 'note-a-101', 'note-a-102', 'note-a-103', 'note-a-104'];

    it('splits the page in halves until each envelope fits, keeping order and exact checkpoints', async () => {
      const [whole] = await walk(36 * 1024 * 1024);
      expect(keys(whole!)).toEqual(all);
      const limit = Math.floor(Buffer.byteLength(canonical(whole)) * 0.6);
      const pages = await walk(limit);
      // Five notes over the limit: halves of 3 and 2, the 3 again into 2 and 1 when it still does not fit.
      expect(pages.length).toBeGreaterThan(1);
      expect(pages.every((e) => Buffer.byteLength(canonical(e)) <= limit)).toBe(true);
      expect(pages.flatMap(keys)).toEqual(all);
      const rowIds = [100, 101, 102, 103, 104];
      let consumed = 0;
      for (const page of pages) {
        consumed += keys(page).length;
        expect(after(page)).toBe(rowIds[consumed - 1]);
      }
    });

    it('emits a single note larger than the limit on its own', async () => {
      const pages = await walk(1);
      expect(pages.map(keys)).toEqual(all.map((key) => [key]));
      expect(pages.map(after)).toEqual([100, 101, 102, 103, 104]);
    });
  });
});
