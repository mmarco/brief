/**
 * The Obsidian fixture (add-obsidian-source 9.1): the switch is honored only
 * where a dev build installed the fixtures, and the synthetic vault imports
 * with everything the spec asks it to cover.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevFixtures } from '../../devFixtures';
import { installDevFixtures } from '../../devFixturePort';
import { obsidianFixtureVault } from './module';
import { open } from '../../../db/index';
import { ensureSourceAccount, setSourceEnabled } from '../../../db/source/sourceAccounts';
import { bindObsidianVault, obsidianNoteFacts } from '../../../db/obsidian/obsidian';
import { runObsidianSource } from '../../obsidianSourceDriver';

const SEED = join(__dirname, '..', '..', '..', '..', 'seeds', 'obsidian-fixture', 'vault');
afterEach(() => installDevFixtures(null));

describe('BRIEF_OBSIDIAN_FIXTURE', () => {
  it('names the checked-in vault or a copy, and nothing otherwise', () => {
    expect(createDevFixtures({ BRIEF_OBSIDIAN_FIXTURE: '1' }).obsidianVault()).toBe(
      join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault'),
    );
    expect(createDevFixtures({ BRIEF_OBSIDIAN_FIXTURE: '/tmp/vault-copy' }).obsidianVault()).toBe('/tmp/vault-copy');
    for (const v of [undefined, '0', 'relative/path'])
      expect(createDevFixtures(v === undefined ? {} : { BRIEF_OBSIDIAN_FIXTURE: v }).obsidianVault()).toBeNull();
  });
  it('is ignored outside a dev build, where no fixtures are installed', () => {
    process.env.BRIEF_OBSIDIAN_FIXTURE = '1';
    try {
      installDevFixtures(null);
      expect(obsidianFixtureVault()).toBeNull();
      installDevFixtures(createDevFixtures());
      expect(obsidianFixtureVault()).toBe(join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault'));
    } finally {
      delete process.env.BRIEF_OBSIDIAN_FIXTURE;
    }
  });
});

describe('the synthetic vault', () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it('imports with every covered feature', async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-obsidian-fixture-')));
    const vault = join(dir, 'vault');
    cpSync(SEED, vault, { recursive: true });
    const db = open(':memory:');
    try {
      const id = ensureSourceAccount(db, 'obsidian', `obsidian:${vault}`).id;
      setSourceEnabled(db, id, true);
      const st = statSync(vault, { bigint: true });
      bindObsidianVault(db, id, { path: vault, device: String(st.dev), inode: String(st.ino), name: 'vault' }, 1);
      await runObsidianSource(db, { accountId: id, signal: new AbortController().signal, timeZone: 'UTC' });
      const notes = db
        .prepare('SELECT path,date_source,note_date,properties_state,record_id FROM obsidian_notes ORDER BY path')
        .all() as Array<{
        path: string;
        date_source: string;
        note_date: string;
        properties_state: string;
        record_id: string;
      }>;
      expect(notes.map((n) => n.path)).toEqual([
        'Archive/Budget.md',
        'Daily/2024-03-12.md',
        'Ideas/Broken properties.md',
        'Ideas/Undated idea.md',
        'Meetings/Standup notes.md',
        'Projects/Budget.md',
        'Projects/Launch Plan.md',
        'Reference/Large note.md',
        'Welcome.md',
      ]);
      const by = (p: string) => notes.find((n) => n.path === p)!;
      expect([
        by('Projects/Launch Plan.md').date_source,
        by('Meetings/Standup notes.md').date_source,
        by('Daily/2024-03-12.md').date_source,
        by('Ideas/Undated idea.md').date_source,
      ]).toEqual(['property', 'inline-field', 'file-name', 'modified']);
      expect(by('Ideas/Broken properties.md').properties_state).toBe('invalid');
      const welcome = obsidianNoteFacts(db, by('Welcome.md').record_id)!;
      const resolution = (target: string) =>
        welcome.links.filter((l) => l.target === target && l.origin === 'body').map((l) => l.resolution);
      expect(resolution('Launch Plan')).toContain('resolved');
      expect(resolution('Nowhere Note')).toEqual(['unresolved']);
      expect(resolution('Budget')).toEqual(['ambiguous']);
      expect(resolution('photo.png')).toEqual(['resolved']);
      expect(welcome.links.some((l) => l.target === 'Hidden Link' || l.target === 'Not A Link')).toBe(false);
      expect(welcome.properties.map((p) => p.type)).toEqual([
        'text',
        'date',
        'number',
        'boolean',
        'number',
        'list',
        'list',
        'list',
        'text',
        'object',
        'null',
      ]);
      const excluded = db.prepare('SELECT path FROM obsidian_files WHERE excluded=1 ORDER BY path').pluck().all();
      expect(excluded).toEqual(['Drawing.excalidraw.md', 'Templates/Daily Template.md']);
      expect(db.prepare("SELECT count(*) FROM obsidian_files WHERE path LIKE '.%'").pluck().get()).toBe(0);
      expect(
        db.prepare("SELECT normalized_body FROM obsidian_notes WHERE path='Welcome.md'").pluck().get(),
      ).not.toContain('private reminder');
    } finally {
      db.close();
    }
  });
});
