import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as nodeFs from 'node:fs';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateEnvelope, type SourceEnvelope } from '../../source/contract';
import type { StoredFile } from './compare';
import type { ObsidianFs } from './fs';
import { ObsidianSourceConnector, type FileRow, type ObsidianSourceOptions } from './source-connector';
import type { ObsidianPayload } from './source-mapper';

let dir: string, vault: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-obsidian-connector-'));
  vault = join(dir, 'vault');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const write = (rel: string, text: string): void => {
  mkdirSync(join(vault, rel, '..'), { recursive: true });
  writeFileSync(join(vault, rel), text);
};

/** What the driver keeps between checks, applied the way it applies it. */
class FakeStore {
  stored = new Map<string, StoredFile>();
  removedByPath = new Map<string, string>();
  notes = new Map<string, ObsidianPayload>();
  private put(r: FileRow): void {
    this.stored.set(r.path, {
      path: r.path,
      kind: r.kind,
      inode: r.inode,
      size: r.size,
      mtimeNs: r.mtimeNs,
      ctimeNs: r.ctimeNs,
      sha256: r.sha256,
      state: r.state,
      excluded: r.excluded,
      nativeKey: r.nativeKey,
    });
  }
  async check(over: Partial<ObsidianSourceOptions> = {}, fs?: ObsidianFs) {
    const root = statSync(vault, { bigint: true });
    let n = 0;
    const connector = new ObsidianSourceConnector({
      root: vault,
      binding: { device: String(root.dev), inode: String(root.ino) },
      accountId: 'a',
      accountKey: 'obsidian:/vault',
      context: 'ambiguous',
      generation: 1,
      operationId: 'op',
      sequence: 0,
      stored: new Map(this.stored),
      removedByPath: new Map(this.removedByPath),
      excluded: () => false,
      signal: new AbortController().signal,
      mintKey: () => `note:00000000-0000-4000-8000-${String(++n + this.notes.size * 100).padStart(12, '0')}`,
      timeZone: 'UTC',
      ...(fs ? { fs } : {}),
      ...over,
    });
    const upserts: ObsidianPayload[] = [];
    for await (const envelope of connector.backfill() as AsyncIterable<SourceEnvelope>) {
      validateEnvelope(envelope, { id: 'a', source: 'obsidian' });
      if (envelope.type !== 'batch') continue;
      for (const m of envelope.mutations)
        if (m.type === 'upsert' && m.payload.source === 'obsidian') {
          upserts.push(m.payload);
          const file = connector.pendingFiles.get(m.payload.nativeKey)!;
          if (file.replaces) this.stored.delete(file.replaces);
          this.put(file);
          this.notes.set(m.payload.nativeKey, m.payload);
          for (const [path, key] of this.removedByPath)
            if (key === m.payload.nativeKey) this.removedByPath.delete(path);
        }
    }
    const o = connector.outcome;
    for (const r of o.fileRows) this.put(r);
    for (const p of o.goneFiles) this.stored.delete(p);
    if (o.complete && o.notesSeen > 0)
      for (const m of o.missingNotes) {
        this.stored.delete(m.path);
        this.removedByPath.set(m.path, m.nativeKey);
      }
    return { upserts, outcome: o };
  }
  keyOf(path: string): string {
    return [...this.notes.values()].find((p) => p.path === path)!.nativeKey;
  }
}

describe('Obsidian checks', () => {
  it('imports every note, lists other files, then reads nothing when nothing changed', async () => {
    write('Projects/Plan.md', '# Plan\n[[Budget]]');
    write('Archive/Plan.md', 'old plan');
    write('Budget.md', 'money');
    write('_attachments/d.png', 'png');
    write('.obsidian/workspace.json', '{}');
    write('.trash/gone.md', 'x');
    const store = new FakeStore();
    const first = await store.check();
    expect(first.upserts.map((p) => p.path).sort()).toEqual(['Archive/Plan.md', 'Budget.md', 'Projects/Plan.md']);
    expect(new Set(first.upserts.map((p) => p.nativeKey)).size).toBe(3);
    expect(first.outcome).toMatchObject({ finished: true, complete: true, notesSeen: 3, missingNotes: [] });
    expect([...store.stored.keys()].sort()).toEqual([
      'Archive/Plan.md',
      'Budget.md',
      'Projects/Plan.md',
      '_attachments/d.png',
    ]);
    let reads = 0;
    const counting: ObsidianFs = {
      ...nodeFs,
      openSync: (p: string, f: number) => {
        reads++;
        return nodeFs.openSync(p, f);
      },
    } as unknown as ObsidianFs;
    const second = await store.check({}, counting);
    expect(second.upserts).toEqual([]);
    expect(reads).toBe(0);
  });
  it('reads only the edited note, and a same-bytes rewrite makes no revision', async () => {
    write('a.md', 'one');
    write('b.md', 'two');
    const store = new FakeStore();
    await store.check();
    await new Promise((r) => setTimeout(r, 5));
    write('a.md', 'one edited');
    expect((await store.check()).upserts.map((p) => p.body)).toEqual(['one edited']);
    write('b.md', 'two');
    const touched = await store.check();
    expect(touched.upserts).toEqual([]);
    expect(touched.outcome.fileRows.map((r) => r.path)).toEqual(['b.md']);
  });
  it('keeps identity across a move to another folder and a case-only rename', async () => {
    write('1 Projects/Launch.md', 'launch');
    const store = new FakeStore();
    await store.check();
    const key = store.keyOf('1 Projects/Launch.md');
    mkdirSync(join(vault, '4 Archives'));
    renameSync(join(vault, '1 Projects/Launch.md'), join(vault, '4 Archives/Launch.md'));
    const moved = await store.check();
    expect(moved.upserts).toMatchObject([{ nativeKey: key, path: '4 Archives/Launch.md', folder: '4 Archives' }]);
    expect(moved.outcome.missingNotes).toEqual([]);
    expect(store.stored.has('1 Projects/Launch.md')).toBe(false);
    renameSync(join(vault, '4 Archives/Launch.md'), join(vault, '4 Archives/launch.md'));
    const renamed = await store.check();
    expect(renamed.upserts).toMatchObject([{ nativeKey: key, title: 'launch' }]);
  });
  it('keeps the record for a rename plus an edit in one check', async () => {
    write('Draft.md', 'draft');
    const store = new FakeStore();
    await store.check();
    const key = store.keyOf('Draft.md');
    renameSync(join(vault, 'Draft.md'), join(vault, 'Final.md'));
    writeFileSync(join(vault, 'Final.md'), 'final text');
    expect((await store.check()).upserts).toMatchObject([{ nativeKey: key, title: 'Final', body: 'final text' }]);
  });
  it('treats a copy-then-delete with identical bytes as a move', async () => {
    write('Draft.md', 'same bytes');
    const store = new FakeStore();
    await store.check();
    const key = store.keyOf('Draft.md');
    writeFileSync(join(vault, 'Final.md'), readFileSync(join(vault, 'Draft.md')));
    rmSync(join(vault, 'Draft.md'));
    const result = await store.check();
    expect(result.upserts).toMatchObject([{ nativeKey: key, path: 'Final.md' }]);
    expect(result.outcome.missingNotes).toEqual([]);
  });
  it('makes a new note when two identical notes go missing', async () => {
    write('Template A.md', 'blank');
    write('Template B.md', 'blank');
    const store = new FakeStore();
    await store.check();
    const keys = [store.keyOf('Template A.md'), store.keyOf('Template B.md')];
    writeFileSync(join(vault, 'New.md'), 'blank');
    rmSync(join(vault, 'Template A.md'));
    rmSync(join(vault, 'Template B.md'));
    const result = await store.check();
    expect(keys).not.toContain(result.upserts[0]!.nativeKey);
    expect(result.outcome.missingNotes.map((m) => m.nativeKey).sort()).toEqual(keys.sort());
  });
  it('reports a deleted note missing, and restores it at the same path', async () => {
    write('a.md', 'keep');
    write('b.md', 'delete me');
    const store = new FakeStore();
    await store.check();
    const key = store.keyOf('b.md');
    rmSync(join(vault, 'b.md'));
    expect((await store.check()).outcome.missingNotes).toEqual([{ nativeKey: key, path: 'b.md' }]);
    write('b.md', 'back again');
    expect((await store.check()).upserts).toMatchObject([{ nativeKey: key, body: 'back again', removedAt: null }]);
  });
  it('lists excluded notes without reading them and reports stored ones as excluded', async () => {
    write('Templates/T.md', 'template');
    write('Archive/old.md', 'old');
    write('keep.md', 'k');
    const store = new FakeStore();
    const first = await store.check({ excluded: (p) => p.startsWith('Templates/') });
    expect(first.upserts.map((p) => p.path).sort()).toEqual(['Archive/old.md', 'keep.md']);
    expect(store.stored.get('Templates/T.md')).toMatchObject({ excluded: true, nativeKey: null });
    const key = store.keyOf('Archive/old.md');
    const later = await store.check({ excluded: (p) => p.startsWith('Templates/') || p.startsWith('Archive/') });
    expect(later.outcome.excludedNotes).toEqual([key]);
    expect(later.upserts).toEqual([]);
    const lifted = await store.check({ excluded: () => false });
    expect(lifted.upserts.map((p) => [p.path, p.nativeKey])).toEqual(
      expect.arrayContaining([
        ['Archive/old.md', key],
        ['Templates/T.md', expect.stringMatching(/^note:/)],
      ]),
    );
  });
  it('pages a large import within the page bounds', async () => {
    for (let i = 0; i < 45; i++) write(`n${String(i).padStart(2, '0')}.md`, `note ${i}`);
    const connector = new ObsidianSourceConnector({
      root: vault,
      binding: {
        device: String(statSync(vault, { bigint: true }).dev),
        inode: String(statSync(vault, { bigint: true }).ino),
      },
      accountId: 'a',
      accountKey: 'obsidian:/vault',
      context: 'work',
      generation: 1,
      operationId: 'op',
      sequence: 0,
      stored: new Map(),
      removedByPath: new Map(),
      excluded: () => false,
      signal: new AbortController().signal,
    });
    const sizes: number[] = [];
    for await (const e of connector.backfill()) if (e.type === 'batch') sizes.push(e.mutations.length);
    expect(sizes).toEqual([20, 20, 5, 0]);
  });
  it('refuses a replaced, missing or blocked vault before reading', async () => {
    write('a.md', 'x');
    const store = new FakeStore();
    await expect(store.check({ binding: { device: '1', inode: '1' } })).rejects.toThrow('obsidian-vault-replaced');
    await expect(store.check({ root: join(dir, 'gone') })).rejects.toThrow('obsidian-vault-unavailable');
    const blocked = {
      ...nodeFs,
      lstatSync: () => {
        throw Object.assign(new Error('no'), { code: 'EPERM' });
      },
    } as unknown as ObsidianFs;
    await expect(store.check({}, blocked)).rejects.toThrow('obsidian-permission-needed');
  });
});

describe('read-only boundary', () => {
  it('never writes, renames, deletes or creates, through a spy over all of node:fs', async () => {
    write('a.md', 'a');
    write('b.md', '[[a]]');
    write('Folder/c.md', 'c');
    write('x.png', 'x');
    const calls: string[] = [];
    const spy = new Proxy(nodeFs as unknown as Record<string, unknown>, {
      get(target, key: string) {
        const f = target[key];
        return typeof f === 'function'
          ? (...args: unknown[]) => {
              calls.push(key);
              return (f as (...a: unknown[]) => unknown)(...args);
            }
          : f;
      },
    }) as unknown as ObsidianFs;
    const store = new FakeStore();
    await store.check({}, spy);
    rmSync(join(vault, 'b.md'));
    writeFileSync(join(vault, 'a.md'), 'edited');
    renameSync(join(vault, 'Folder/c.md'), join(vault, 'c.md'));
    await store.check({}, spy);
    expect(new Set(calls)).toEqual(
      new Set(['readdirSync', 'lstatSync', 'openSync', 'fstatSync', 'readSync', 'closeSync']),
    );
  });
  it('holds no write call anywhere in its source', () => {
    const src = join(__dirname);
    for (const file of readdirSync(src).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')))
      expect(readFileSync(join(src, file), 'utf8'), file).not.toMatch(
        /\b(write|append|rename|unlink|rm|rmdir|mkdir|copyFile|truncate|chmod|chown|utimes|symlink|link)(File)?(Sync)?\(/,
      );
  });
});
