/**
 * One Obsidian check against a real temporary vault and an in-memory profile
 * (add-obsidian-source tasks 5.1–5.6): the file list commits with the notes,
 * identity survives moves, Excluded files are honored, absence marks only
 * after a complete walk, links resolve from stored text, and a removed note
 * leaves every Ask tool.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as nodeFs from 'node:fs';
import {
  mkdirSync,
  mkdtempSync,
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
import { open, type Db } from '../db/index';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
import {
  bindObsidianVault,
  obsidianAccountState,
  obsidianFileList,
  obsidianRepository,
  obsidianVault,
} from '../db/obsidian/obsidian';
import { getSourceRecord } from '../db/source/sourceRecords';
import { indexAll } from '../db/rag/testing';
import { runRagSearch } from '../db/rag/search';
import { listRecordsTool } from '../mcp/tools/listRecords';
import { search } from '../mcp/tools/search';
import { fakeRetrieval, toolDeps, getRecord } from '../mcp/tools/testing';
import type { ObsidianFs } from '../connectors/obsidian/fs';
import { runObsidianSource } from './obsidianSourceDriver';
import { getSourceLifecycle, isSourceIdentitySuppressed } from '../db/source/sourceLifecycle';
import { acceptRecordDeletion, previewRecordDeletion, runRecordPurgePages } from '../db/source/sourceRecordPurge';

let dir: string, vault: string, db: Db, accountId: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-obsidian-driver-'));
  vault = join(dir, 'vault');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  db = open(':memory:');
  const real = realpathSync(vault);
  const st = statSync(real, { bigint: true });
  const account = ensureSourceAccount(db, 'obsidian', `obsidian:${real}`);
  accountId = account.id;
  setSourceEnabled(db, accountId, true);
  bindObsidianVault(db, accountId, { path: real, device: String(st.dev), inode: String(st.ino), name: 'vault' }, 1);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const write = (rel: string, text: string): void => {
  mkdirSync(join(vault, rel, '..'), { recursive: true });
  writeFileSync(join(vault, rel), text);
};
const check = (over: Partial<Parameters<typeof runObsidianSource>[1]> = {}) =>
  runObsidianSource(db, { accountId, signal: new AbortController().signal, timeZone: 'UTC', ...over });
interface NoteRow {
  record_id: string;
  path: string;
  title: string;
  folder: string;
  removed_at: number | null;
  removed_reason: string | null;
  revision: number;
  body: string;
}
const noteAt = (path: string): NoteRow | undefined =>
  db
    .prepare(
      `SELECT n.record_id,n.path,n.title,n.folder,n.removed_at,n.removed_reason,n.body,r.revision
  FROM obsidian_notes n JOIN source_records r ON r.id=n.record_id WHERE n.account_id=? AND n.path=? ORDER BY n.removed_at IS NULL DESC LIMIT 1`,
    )
    .get(accountId, path) as NoteRow | undefined;
const noteById = (id: string): NoteRow =>
  db
    .prepare(
      `SELECT n.record_id,n.path,n.title,n.folder,n.removed_at,n.removed_reason,n.body,r.revision
  FROM obsidian_notes n JOIN source_records r ON r.id=n.record_id WHERE n.record_id=?`,
    )
    .get(id) as NoteRow;
const links = (path: string) =>
  db
    .prepare('SELECT target,resolution,target_path FROM obsidian_note_links WHERE record_id=? ORDER BY ordinal')
    .all(noteAt(path)!.record_id);
const tick = () => new Promise((r) => setTimeout(r, 5));

describe('5.1 repository and the file list', () => {
  it('round-trips a stored note and commits its file row with it', async () => {
    write('Projects/Plan.md', '---\ntags: [p]\ndate: 2024-01-02\n---\n# Plan #inline [[Budget]] ![[d.png]]');
    await check();
    const row = noteAt('Projects/Plan.md')!;
    const stored = obsidianRepository.readStored(db, getSourceRecord(db, row.record_id)!)!;
    expect(stored.payload).toMatchObject({
      source: 'obsidian',
      path: 'Projects/Plan.md',
      folder: 'Projects',
      noteDate: '2024-01-02',
      dateSource: 'property',
      tags: [
        { tag: 'p', origin: 'property' },
        { tag: 'inline', origin: 'body' },
      ],
      links: [
        { target: 'Budget', embed: false, origin: 'body' },
        { target: 'd.png', embed: true, origin: 'body' },
      ],
    });
    expect(obsidianFileList(db, accountId).get('Projects/Plan.md')).toMatchObject({
      kind: 'note',
      nativeKey: stored.payload.nativeKey,
      state: 'ok',
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });
  it('makes no revision for a same-bytes rewrite, and replaces tags and links on a new one', async () => {
    write('a.md', 'one #t1 [[x]]');
    await check();
    const first = noteAt('a.md')!;
    await tick();
    write('a.md', 'one #t1 [[x]]');
    await check();
    expect(noteAt('a.md')!.revision).toBe(first.revision);
    await tick();
    write('a.md', 'two #t2 [[y]] [[z]]');
    await check();
    expect(noteAt('a.md')!.revision).toBe(first.revision + 1);
    expect(db.prepare('SELECT tag FROM obsidian_note_tags WHERE record_id=?').pluck().all(first.record_id)).toEqual([
      't2',
    ]);
    expect(links('a.md').map((l) => (l as { target: string }).target)).toEqual(['y', 'z']);
  });
});

describe('5.2 identity across moves', () => {
  it('keeps the record ID across folders, a rename with an edit, a copy-then-delete and a case-only rename', async () => {
    write('1 Projects/Launch.md', 'launch');
    await check();
    const id = noteAt('1 Projects/Launch.md')!.record_id;
    mkdirSync(join(vault, '4 Archives'));
    renameSync(join(vault, '1 Projects/Launch.md'), join(vault, '4 Archives/Launch.md'));
    await check();
    expect(noteById(id)).toMatchObject({ path: '4 Archives/Launch.md', folder: '4 Archives', removed_at: null });
    expect(db.prepare('SELECT count(*) FROM obsidian_notes WHERE removed_at IS NOT NULL').pluck().get()).toBe(0);
    renameSync(join(vault, '4 Archives/Launch.md'), join(vault, '4 Archives/Final.md'));
    writeFileSync(join(vault, '4 Archives/Final.md'), 'final');
    const before = noteById(id).revision;
    await check();
    expect(noteById(id)).toMatchObject({ title: 'Final', body: 'final', revision: before + 1 });
    writeFileSync(join(vault, 'Copy.md'), readFileSync(join(vault, '4 Archives/Final.md')));
    rmSync(join(vault, '4 Archives/Final.md'));
    await check();
    expect(noteById(id)).toMatchObject({ path: 'Copy.md', removed_at: null });
    renameSync(join(vault, 'Copy.md'), join(vault, 'copy.md'));
    await check();
    expect(noteById(id)).toMatchObject({ path: 'copy.md', title: 'copy' });
  });
  it('makes a new note when two identical notes go missing', async () => {
    write('A.md', 'blank');
    write('B.md', 'blank');
    await check();
    const ids = [noteAt('A.md')!.record_id, noteAt('B.md')!.record_id];
    write('C.md', 'blank');
    rmSync(join(vault, 'A.md'));
    rmSync(join(vault, 'B.md'));
    await check();
    expect(ids).not.toContain(noteAt('C.md')!.record_id);
    for (const id of ids) expect(noteById(id).removed_reason).toBe('missing');
  });
});

describe('5.3 Excluded files', () => {
  const settings = (filters: unknown): void =>
    writeFileSync(join(vault, '.obsidian/app.json'), JSON.stringify({ userIgnoreFilters: filters, other: true }));
  it('never imports a folder or regex match, and imports the rest', async () => {
    settings(['Templates/', '/\\.excalidraw\\.md$/']);
    write('Templates/Daily.md', 'template {{date}}');
    write('Drawing.excalidraw.md', 'x');
    write('Real.md', 'real');
    await check();
    expect([noteAt('Templates/Daily.md'), noteAt('Drawing.excalidraw.md')]).toEqual([undefined, undefined]);
    expect(noteAt('Real.md')).toBeDefined();
    expect(obsidianFileList(db, accountId).get('Templates/Daily.md')).toMatchObject({
      excluded: true,
      nativeKey: null,
    });
  });
  it('removes notes excluded later, returns them when lifted, and keeps the last list on a broken file', async () => {
    write('Archive/Old.md', 'old');
    write('Keep.md', '[[Old]]');
    await check();
    const id = noteAt('Archive/Old.md')!.record_id;
    expect(links('Keep.md')).toEqual([{ target: 'Old', resolution: 'resolved', target_path: 'Archive/Old.md' }]);
    settings(['Archive/']);
    await check();
    expect(noteById(id)).toMatchObject({ removed_reason: 'excluded' });
    expect(links('Keep.md')).toEqual([{ target: 'Old', resolution: 'excluded', target_path: null }]);
    writeFileSync(join(vault, '.obsidian/app.json'), '{"userIgnoreFilters": ["Arch');
    await check();
    expect(noteById(id).removed_reason).toBe('excluded');
    expect(JSON.parse(obsidianVault(db, accountId)!.exclusions_json)).toEqual(['Archive/']);
    settings([]);
    await check();
    expect(noteById(id)).toMatchObject({ removed_at: null, removed_reason: null });
    expect(links('Keep.md')).toEqual([{ target: 'Old', resolution: 'resolved', target_path: 'Archive/Old.md' }]);
  });
  it('skips an invalid pattern into coverage while the others apply', async () => {
    settings(['/[unclosed/', 'Drafts']);
    write('Drafts/a.md', 'a');
    write('b.md', 'b');
    await check();
    expect(noteAt('Drafts/a.md')).toBeUndefined();
    expect(JSON.parse(obsidianAccountState(db, accountId)!.invalid_exclusions_json)).toEqual(['/[unclosed/']);
  });
  it('matches a plain entry as Obsidian does: a prefix, ignoring case, with no folder boundary', async () => {
    settings(['arch']);
    write('Archive/Old.md', 'old');
    write('Arch notes.md', 'a');
    write('Projects/Archive plan.md', 'p');
    write('March.md', 'm');
    await check();
    expect([noteAt('Archive/Old.md'), noteAt('Arch notes.md')]).toEqual([undefined, undefined]);
    expect([noteAt('Projects/Archive plan.md'), noteAt('March.md')].every(Boolean)).toBe(true);
  });
  it('opens no .obsidian file but app.json', async () => {
    settings([]);
    write('.obsidian/workspace.json', '{}');
    write('.obsidian/plugins/x/data.json', '{}');
    write('n.md', 'n');
    const opened: string[] = [];
    const fs = {
      ...nodeFs,
      openSync: (p: string, f: number) => {
        opened.push(p);
        return nodeFs.openSync(p, f);
      },
    } as unknown as ObsidianFs;
    await check({ fs });
    expect(opened.filter((p) => p.includes('.obsidian'))).toEqual([join(realpathSync(vault), '.obsidian', 'app.json')]);
  });
});

describe('5.4 removal only on complete evidence', () => {
  it('marks a deleted note, and clears the mark when it comes back', async () => {
    write('a.md', 'a');
    write('b.md', 'b');
    await check();
    const id = noteAt('b.md')!.record_id;
    rmSync(join(vault, 'b.md'));
    await check();
    expect(noteById(id)).toMatchObject({ removed_reason: 'missing' });
    // The authorized complete walk's missing note is retained, Deleted at source.
    expect(getSourceLifecycle(db, id)).toMatchObject({ state: 'deleted-at-source', reason: 'missing-from-vault' });
    write('b.md', 'b is back');
    await check();
    expect(noteById(id)).toMatchObject({ removed_at: null, body: 'b is back' });
    expect(getSourceLifecycle(db, id)?.state).toBe('current');
  });
  it('marks nothing after an empty, cancelled, blocked or replaced walk', async () => {
    write('a.md', 'a');
    write('Sub/b.md', 'b');
    await check();
    const ids = [noteAt('a.md')!.record_id, noteAt('Sub/b.md')!.record_id];
    const removed = () => db.prepare('SELECT count(*) FROM obsidian_notes WHERE removed_at IS NOT NULL').pluck().get();
    // Emptied.
    rmSync(join(vault, 'a.md'));
    rmSync(join(vault, 'Sub'), { recursive: true });
    await check();
    expect(removed()).toBe(0);
    // An empty walk proves nothing: no note is Deleted at source (retain-deleted-source-records).
    for (const id of ids) expect(getSourceLifecycle(db, id)?.state).toBe('current');
    write('a.md', 'a');
    write('Sub/b.md', 'b');
    await check();
    // Cancelled mid-check.
    rmSync(join(vault, 'a.md'));
    const abort = new AbortController();
    abort.abort();
    await expect(check({ signal: abort.signal })).rejects.toThrow();
    expect(removed()).toBe(0);
    // A folder macOS refuses: the walk is partial.
    const fs = {
      ...nodeFs,
      readdirSync: (p: string) => {
        if (p.endsWith('Sub')) throw Object.assign(new Error('no'), { code: 'EPERM' });
        return nodeFs.readdirSync(p);
      },
    } as unknown as ObsidianFs;
    await check({ fs });
    expect(removed()).toBe(0);
    // The vault itself refused, or replaced by another folder.
    const denied = {
      ...nodeFs,
      lstatSync: () => {
        throw Object.assign(new Error('no'), { code: 'EACCES' });
      },
    } as unknown as ObsidianFs;
    await expect(check({ fs: denied })).rejects.toThrow('obsidian-permission-needed');
    expect(obsidianAccountState(db, accountId)!.access_state).toBe('permission-needed');
    renameSync(vault, `${vault}-old`);
    mkdirSync(join(vault, '.obsidian'), { recursive: true });
    write('other.md', 'o');
    await expect(check()).rejects.toThrow('obsidian-vault-replaced');
    expect(obsidianAccountState(db, accountId)!.access_state).toBe('replaced');
    expect(removed()).toBe(0);
    for (const id of ids) expect(noteById(id).removed_at).toBeNull();
  });
});

describe('5.5 links resolve from stored text', () => {
  it('resolves a link once its target exists, without a new revision of the linking note', async () => {
    write('A.md', 'See [[Budget]] and [[Projects/Plan]] and [[Missing]]');
    await check();
    const rev = noteAt('A.md')!.revision;
    expect(links('A.md').map((l) => (l as { resolution: string }).resolution)).toEqual([
      'unresolved',
      'unresolved',
      'unresolved',
    ]);
    write('Budget.md', 'money');
    write('Projects/Plan.md', 'plan');
    write('Other/Plan.md', 'other plan');
    await check();
    expect(links('A.md')).toEqual([
      { target: 'Budget', resolution: 'resolved', target_path: 'Budget.md' },
      { target: 'Projects/Plan', resolution: 'resolved', target_path: 'Projects/Plan.md' },
      { target: 'Missing', resolution: 'unresolved', target_path: null },
    ]);
    expect(noteAt('A.md')!.revision).toBe(rev);
    write('Archive/Budget.md', 'second budget');
    await check();
    expect(links('A.md')[0]).toEqual({ target: 'Budget', resolution: 'ambiguous', target_path: null });
  });
  it('resolves embeds to files, and never across vaults', async () => {
    write('_attachments/diagram.png', 'png');
    write('Note.md', '![[diagram.png]] [[Elsewhere]]');
    await check();
    expect(links('Note.md')[0]).toEqual({
      target: 'diagram.png',
      resolution: 'resolved',
      target_path: '_attachments/diagram.png',
    });
    // A second vault with an Elsewhere note resolves nothing here.
    const other = join(dir, 'other');
    mkdirSync(join(other, '.obsidian'), { recursive: true });
    writeFileSync(join(other, 'Elsewhere.md'), 'x');
    const st = statSync(other, { bigint: true });
    const second = ensureSourceAccount(db, 'obsidian', `obsidian:${realpathSync(other)}`);
    setSourceEnabled(db, second.id, true);
    bindObsidianVault(
      db,
      second.id,
      { path: realpathSync(other), device: String(st.dev), inode: String(st.ino), name: 'other' },
      1,
    );
    await runObsidianSource(db, { accountId: second.id, signal: new AbortController().signal });
    await check();
    expect(links('Note.md')[1]).toEqual({ target: 'Elsewhere', resolution: 'unresolved', target_path: null });
  });
});

describe('5.6 a note missing from its vault stays historical evidence, labelled', () => {
  // retain-deleted-source-records (brief-mcp-tools "Removed Obsidian note"): the last acquired note is returned with
  // Deleted at source and its missing-from-vault provenance, and is current again once restored.
  it('is returned by get_record, list_records and search as Deleted at source, and current after restore', async () => {
    write('Quokka.md', 'quokkaplan notes');
    await check();
    const id = noteAt('Quokka.md')!.record_id;
    await indexAll(db);
    const deps = () =>
      toolDeps(
        db,
        fakeRetrieval(() => runRagSearch(db, 'quokkaplan', 8, 'lexical', null)),
      );
    expect((await getRecord(deps(), { id })).ok).toBe(true);
    rmSync(join(vault, 'Quokka.md'));
    write('Other.md', 'keeps the walk non-empty');
    await check();
    await indexAll(db);
    const read = await getRecord(deps(), { id });
    expect(read.ok && JSON.stringify(read.data)).toContain('quokkaplan notes');
    expect(read.ok && read.data).toMatchObject({
      sourceStatus: { state: 'deleted-at-source', reason: 'missing-from-vault' },
    });
    const listed = await listRecordsTool(deps(), { sources: ['obsidian'] });
    expect(listed.ok && JSON.stringify(listed.data)).toContain(id);
    expect(runRagSearch(db, 'quokkaplan', 8, 'lexical', null).hits).toEqual([
      expect.objectContaining({ recordId: id, sourceStatus: expect.objectContaining({ state: 'deleted-at-source' }) }),
    ]);
    const searched = await search(deps(), { query: 'quokkaplan' });
    expect(searched.ok && JSON.stringify(searched.data)).toContain(id);
    write('Quokka.md', 'quokkaplan notes');
    await check();
    await indexAll(db);
    expect((await getRecord(deps(), { id })).ok).toBe(true);
    expect(runRagSearch(db, 'quokkaplan', 8, 'lexical', null).hits).toEqual([
      expect.objectContaining({ recordId: id, sourceStatus: expect.objectContaining({ state: 'current' }) }),
    ]);
  });
});

describe('coverage: partial checks and settings file edges', () => {
  it('marks nothing removed when a check stops at its page budget, and finishes the removal once complete', async () => {
    for (let i = 0; i < 45; i++) write(`n${String(i).padStart(2, '0')}.md`, `note ${i}`);
    await check();
    const gone = noteAt('n00.md')!.record_id;
    rmSync(join(vault, 'n00.md'));
    for (let i = 0; i < 45; i++) write(`new${String(i).padStart(2, '0')}.md`, `fresh ${i}`);
    const partial = await check({ maxCommittedPages: 1 });
    expect(partial.yielded).toBe(true);
    expect(noteById(gone).removed_at).toBeNull();
    let result = partial;
    for (let i = 0; i < 10 && result.yielded; i++) result = await check({ maxCommittedPages: 1 });
    expect(result.yielded).toBe(false);
    expect(noteById(gone).removed_reason).toBe('missing');
  });
  it('keeps the last Excluded files list when app.json is a symbolic link or over 1 MiB', async () => {
    writeFileSync(join(vault, '.obsidian/app.json'), JSON.stringify({ userIgnoreFilters: ['Private/'] }));
    write('Private/a.md', 'secret');
    write('b.md', 'b');
    await check();
    expect(noteAt('Private/a.md')).toBeUndefined();
    const elsewhere = join(dir, 'app.json');
    writeFileSync(elsewhere, JSON.stringify({ userIgnoreFilters: [] }));
    rmSync(join(vault, '.obsidian/app.json'));
    symlinkSync(
      process.platform === 'win32' ? dir : elsewhere,
      join(vault, '.obsidian/app.json'),
      process.platform === 'win32' ? 'junction' : 'file',
    );
    await check();
    expect(noteAt('Private/a.md')).toBeUndefined();
    rmSync(join(vault, '.obsidian/app.json'));
    writeFileSync(join(vault, '.obsidian/app.json'), `{"userIgnoreFilters": [], "pad": "${'x'.repeat(1024 * 1024)}"}`);
    await check();
    expect(noteAt('Private/a.md')).toBeUndefined();
    expect(JSON.parse(obsidianVault(db, accountId)!.exclusions_json)).toEqual(['Private/']);
  });
});

describe('coverage: link names, partial walks, a refused root and stale requests', () => {
  it('re-resolves links to a note renamed in place, removed, and restored', async () => {
    write('Draft.md', 'draft');
    write('Index.md', '[[Final]] [[Draft]]');
    await check();
    expect(links('Index.md')).toEqual([
      { target: 'Final', resolution: 'unresolved', target_path: null },
      { target: 'Draft', resolution: 'resolved', target_path: 'Draft.md' },
    ]);
    const id = noteAt('Draft.md')!.record_id;
    renameSync(join(vault, 'Draft.md'), join(vault, 'Final.md'));
    await check();
    expect(noteAt('Final.md')!.record_id).toBe(id);
    expect(links('Index.md')).toEqual([
      { target: 'Final', resolution: 'resolved', target_path: 'Final.md' },
      { target: 'Draft', resolution: 'unresolved', target_path: null },
    ]);
    rmSync(join(vault, 'Final.md'));
    await check();
    expect(links('Index.md')[0]).toEqual({ target: 'Final', resolution: 'unresolved', target_path: null });
    write('Final.md', 'back');
    await check();
    expect(noteAt('Final.md')!.record_id).toBe(id);
    expect(links('Index.md')[0]).toEqual({ target: 'Final', resolution: 'resolved', target_path: 'Final.md' });
  });
  it('keeps the file rows of a folder it could not list', async () => {
    write('a.md', '![[d.png]]');
    write('Sub/d.png', 'png');
    await check();
    expect(links('a.md')[0]).toMatchObject({ resolution: 'resolved', target_path: 'Sub/d.png' });
    const fs = {
      ...nodeFs,
      readdirSync: (p: string) => {
        if (p.endsWith('Sub')) throw Object.assign(new Error('no'), { code: 'EPERM' });
        return nodeFs.readdirSync(p);
      },
    } as unknown as ObsidianFs;
    await check({ fs });
    expect(obsidianFileList(db, accountId).has('Sub/d.png')).toBe(true);
    expect(links('a.md')[0]).toMatchObject({ resolution: 'resolved', target_path: 'Sub/d.png' });
  });
  it('reports a vault whose folder macOS will stat but not list as needing permission', async () => {
    write('a.md', 'a');
    await check();
    const fs = {
      ...nodeFs,
      readdirSync: () => {
        throw Object.assign(new Error('no'), { code: 'EPERM' });
      },
    } as unknown as ObsidianFs;
    await expect(check({ fs })).rejects.toThrow('obsidian-permission-needed');
    expect(obsidianAccountState(db, accountId)!.access_state).toBe('permission-needed');
    expect(noteAt('a.md')!.removed_at).toBeNull();
  });
  it('refuses a request made for an older generation', async () => {
    write('a.md', 'a');
    const generation = db
      .prepare('SELECT generation FROM source_connections WHERE account_id=?')
      .pluck()
      .get(accountId) as number;
    await expect(check({ generation: generation - 1 })).rejects.toThrow('stale-generation');
    expect(noteAt('a.md')).toBeUndefined();
    await check({ generation });
    expect(noteAt('a.md')).toBeDefined();
  });
});

describe('Delete from Brief (retain-deleted-source-records)', () => {
  it('purges the note and its stored vault path; later complete walks neither store the path nor recreate the note', async () => {
    write('Secret Plan.md', '# Secret Plan\nthe body');
    write('Other.md', 'another note');
    await check();
    const id = noteAt('Secret Plan.md')!.record_id;
    const pathRows = (): number =>
      db
        .prepare("SELECT count(*) FROM obsidian_files WHERE account_id=? AND path='Secret Plan.md'")
        .pluck()
        .get(accountId) as number;
    expect(pathRows()).toBe(1);

    const job = acceptRecordDeletion(db, previewRecordDeletion(db, id)!, Date.now());
    expect(runRecordPurgePages(db, job.id).status).toBe('complete');
    expect(pathRows()).toBe(0);
    expect(db.prepare('SELECT count(*) FROM obsidian_files WHERE record_id=?').pluck().get(id)).toBe(0);

    await check();
    await check();

    expect(pathRows()).toBe(0);
    expect(db.prepare('SELECT count(*) FROM obsidian_notes WHERE account_id=?').pluck().get(accountId)).toBe(1);
    expect(noteAt('Secret Plan.md')).toBeUndefined();
    expect(getSourceRecord(db, id)?.state).toBe('deleted');
    expect(getSourceLifecycle(db, id)?.state).toBe('deleted-from-brief');
    const native = (db.prepare('SELECT native_key FROM source_records WHERE id=?').get(id) as { native_key: string })
      .native_key;
    const key = (
      db.prepare('SELECT account_key FROM source_accounts WHERE id=?').get(accountId) as { account_key: string }
    ).account_key;
    expect(isSourceIdentitySuppressed(db, 'obsidian', key, native)).toBe(true);
    expect(
      db.prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'").pluck().get(accountId),
    ).toBe(1);
    // The vault original is untouched.
    expect(readFileSync(join(vault, 'Secret Plan.md'), 'utf8')).toBe('# Secret Plan\nthe body');
    expect(noteAt('Other.md')).toBeDefined();
  });
});
