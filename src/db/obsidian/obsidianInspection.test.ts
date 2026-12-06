/**
 * Content's Obsidian reads (add-obsidian-source 8.1): per-vault entries with
 * honest coverage, notes paged newest note date then newest modification,
 * and a detail with grouped links and the live reader's link map.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../index';
import { ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { bindObsidianVault, setObsidianAccountState } from './obsidian';
import {
  inspectContent,
  inspectionSummaries,
  listInspectedContent,
  readAccountContent,
} from '../source/sourceInspection';
import { runObsidianSource } from '../../main/obsidianSourceDriver';
import type { ObsidianDetail } from '../../shared/web/sourceInspection';

let dir: string, vault: string, db: Db, accountId: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-obsidian-inspection-'));
  vault = realpathSync(dir);
  mkdirSync(join(vault, '.obsidian'));
  db = open(':memory:');
  accountId = ensureSourceAccount(db, 'obsidian', `obsidian:${vault}`).id;
  setSourceEnabled(db, accountId, true);
  const st = statSync(vault, { bigint: true });
  bindObsidianVault(db, accountId, { path: vault, device: String(st.dev), inode: String(st.ino), name: 'Research' }, 1);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
const write = (rel: string, text: string, mtime?: string): void => {
  mkdirSync(join(vault, rel, '..'), { recursive: true });
  writeFileSync(join(vault, rel), text);
  if (mtime) utimesSync(join(vault, rel), new Date(mtime), new Date(mtime));
};
const check = () => runObsidianSource(db, { accountId, signal: new AbortController().signal, timeZone: 'UTC' });
const summary = () => inspectionSummaries(db).find((s) => s.source === 'obsidian')!;

describe('Obsidian coverage', () => {
  it('names the vault and says an import is pending until a check completes', async () => {
    write('a.md', 'a');
    expect(summary()).toMatchObject({ label: 'Research', phase: 'importing', count: 0, enabled: true });
    await check();
    expect(summary()).toMatchObject({
      phase: 'complete',
      count: 1,
      lastSuccess: expect.any(Number),
      vaultAccess: 'connected',
    });
  });
  it('keeps notes browsable when macOS blocks the vault, and says so', async () => {
    write('a.md', 'a');
    write('b.md', 'b');
    await check();
    setObsidianAccountState(db, accountId, { access_state: 'permission-needed' }, 2);
    expect(summary()).toMatchObject({ vaultAccess: 'permission-needed', count: 2 });
    expect(listInspectedContent(db, { source: 'obsidian', accountId, limit: 10 }).rows).toHaveLength(2);
  });
  it('counts removed, excluded, invalid entries and unreadable notes', async () => {
    writeFileSync(join(vault, '.obsidian/app.json'), JSON.stringify({ userIgnoreFilters: ['Templates/', '/[bad/'] }));
    write('Templates/T.md', 't');
    write('keep.md', 'k');
    write('gone.md', 'g');
    await check();
    rmSync(join(vault, 'gone.md'));
    await check();
    expect(summary()).toMatchObject({
      count: 2,
      removedCount: 1,
      excludedCount: 1,
      invalidExclusions: ['/[bad/'],
      notDownloadedCount: 0,
      failedCount: 0,
    });
  });
});

describe('Obsidian list and detail', () => {
  it.each(['source', 'account'] as const)(
    'pages the %s view by note date and modification with a cursor that round-trips',
    async (view) => {
      write('Old.md', '---\ndate: 2020-01-01\n---\n');
      write('Same day early.md', '---\ndate: 2024-05-05\n---\n', '2024-05-05T08:00:00Z');
      write('Same day late.md', '---\ndate: 2024-05-05\n---\n', '2024-05-06T08:00:00Z');
      write('New.md', '---\ndate: 2025-01-01\n---\n');
      await check();
      const titles: string[] = [];
      let cursor: string | undefined;
      do {
        const page =
          view === 'source'
            ? listInspectedContent(db, { source: 'obsidian', accountId, limit: 1, ...(cursor ? { cursor } : {}) })
            : readAccountContent(db, {
                brand: 'obsidian',
                key: `key:obsidian:${vault}`,
                limit: 1,
                ...(cursor ? { cursor } : {}),
              }).page;
        titles.push(...page.rows.map((r) => r.title!));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(titles).toEqual(['New', 'Same day late', 'Same day early', 'Old']);
    },
  );
  it('marks a removed note in the list and says since when and why in its detail', async () => {
    write('a.md', 'a');
    write('b.md', 'last text of b');
    await check();
    rmSync(join(vault, 'b.md'));
    await check();
    const row = listInspectedContent(db, { source: 'obsidian', accountId, limit: 10 }).rows.find(
      (r) => r.title === 'b',
    )!;
    expect(row.removed).toBe(true);
    const detail = inspectContent(db, row.id) as ObsidianDetail;
    expect(detail).toMatchObject({
      source: 'obsidian',
      bodyMd: 'last text of b',
      bodyFormat: 'markdown',
      removed: { at: expect.any(Number), reason: 'missing' },
    });
  });
  it('groups links and maps each resolved body link to its note', async () => {
    write('Budget.md', 'money');
    write('Other/Budget two.md', 'x');
    write('_att/d.png', 'png');
    write(
      'Plan.md',
      '---\nrelated: "[[Budget]]"\n---\n[[Budget|the budget]] [[#Self]] [[Missing]] ![[d.png]] ![[Budget]]',
    );
    await check();
    const id = listInspectedContent(db, { source: 'obsidian', accountId, limit: 10 }).rows.find(
      (r) => r.title === 'Plan',
    )!.id;
    const budget = listInspectedContent(db, { source: 'obsidian', accountId, limit: 10 }).rows.find(
      (r) => r.title === 'Budget',
    )!.id;
    const detail = inspectContent(db, id) as ObsidianDetail;
    expect(detail.links.map((l) => [l.origin, l.target, l.resolution, l.note?.recordId ?? l.file])).toEqual([
      ['property', 'Budget', 'resolved', budget],
      ['body', 'Budget', 'resolved', budget],
      ['body', 'Missing', 'unresolved', null],
      ['body', 'd.png', 'resolved', 'd.png'],
      ['body', 'Budget', 'resolved', budget],
    ]);
    // Body numbers: 0 Budget, 1 Missing, 2 d.png, 3 embed of Budget (the self-link takes none).
    expect(detail.bodyLinks).toEqual([
      { index: 0, recordId: budget, title: 'Budget' },
      { index: 3, recordId: budget, title: 'Budget' },
    ]);
    expect(JSON.stringify(detail)).not.toContain(vault);
  });
});

describe('coverage: list cursor', () => {
  it('refuses a malformed cursor', async () => {
    write('a.md', 'a');
    await check();
    for (const cursor of ['nope', '1|notanumber|x', '1|5'])
      expect(() => listInspectedContent(db, { source: 'obsidian', accountId, limit: 1, cursor }), cursor).toThrow();
  });
});
