/**
 * Obsidian end to end (add-obsidian-source task 9.2) on a temporary copy of
 * the synthetic fixture vault (BRIEF_OBSIDIAN_FIXTURE=<copy>, standing in for
 * the folder picker): connect, Content with properties, tags and links, a
 * followed link, comments hidden, Search, then an edit, a move, a deletion
 * (kept, labelled Deleted at source, still searchable), embedded media, an
 * Excluded files entry (leaves Search), and Disconnect → Delete leaving
 * the vault byte-identical. Owned temporary profile; the dev bundle is not
 * involved. Each "next check" is a Reconnect, which runs one at once.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openContent, openSettings } from './helpers/settings';

const SEED = join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault');

/** Every file and folder of the vault with its bytes, times and name. */
function snapshot(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const name of readdirSync(join(root, rel)).sort()) {
      const path = join(root, rel, name),
        s = statSync(path);
      out.push(
        s.isDirectory()
          ? `${join(rel, name)}/ ${s.mtimeMs}`
          : `${join(rel, name)} ${s.size} ${s.mtimeMs} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`,
      );
      if (s.isDirectory()) walk(join(rel, name));
    }
  };
  walk('');
  return out;
}

test('Obsidian: connect, read, follow, search, edit, move, delete, media, exclude and Delete', async () => {
  test.setTimeout(240_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-obsidian-e2e-')));
  const vault = join(dir, 'Fixture Vault');
  cpSync(SEED, vault, { recursive: true });
  let app: ElectronApplication | undefined;
  const q = <T>(sql: string, ...args: unknown[]): T => {
    const db = new Database(join(dir, 'profile', 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T;
    } finally {
      db.close();
    }
  };
  const idOf = (path: string): string =>
    q<{ id: string }>('SELECT record_id id FROM obsidian_notes WHERE path=?', path).id;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${join(dir, 'profile')}`],
      timeout: 30_000,
      env: { ...process.env, BRIEF_OBSIDIAN_FIXTURE: vault, BRIEF_NOTESTORE_PATH: join(dir, 'absent') },
    });
    const page: Page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const summary = () =>
      page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'obsidian'));
    const nextCheck = async (): Promise<void> => {
      const before = (await summary())?.lastSuccess ?? 0;
      await page.evaluate(() => window.brief.connectConnector('obsidian'));
      await expect.poll(async () => (await summary())?.lastSuccess ?? 0, { timeout: 30_000 }).toBeGreaterThan(before);
    };
    const title = () => page.locator('.content-detail__header h1');
    const searchIds = (text: string) =>
      page.evaluate(async (t) => ((await window.brief.search(t)).sourceHits ?? []).map((h) => h.recordId), text);

    // ── Connect from Settings, Mixed preselected ────────────────────────────
    await openSettings(page, 'obsidian');
    await expect(page.getByTestId('obsidian-context-ambiguous')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('add-obsidian-vault').click();
    await expect.poll(async () => (await summary())?.count, { timeout: 60_000 }).toBe(9);
    await expect(page.getByTestId('account-obsidian-Fixture Vault')).toBeVisible();

    // ── Content: the vault, a note's properties, tags and links ─────────────
    await openContent(page);
    await page.getByRole('tab', { name: /^Obsidian/ }).click();
    await expect(page.getByText('9 stored items')).toBeVisible();
    await expect(page.getByTestId('obsidian-coverage')).toContainText('2 excluded in Obsidian');
    await page
      .getByRole('link', { name: /Welcome/ })
      .first()
      .click();
    await expect(title()).toHaveText('Welcome');
    const body = page.getByTestId('content-body-md');
    await expect(page.getByTestId('obsidian-properties')).toContainText('priority');
    await expect(page.getByTestId('obsidian-properties')).not.toHaveAttribute('open');
    await expect(
      page.locator('.source-document-reader--obsidian details.content-inspector__metadata'),
    ).not.toHaveAttribute('open');
    await expect(page.getByText('#fixture #onboarding', { exact: false })).toBeVisible();
    await expect(page.getByTestId('obsidian-links-unresolved')).toContainText('Nowhere Note');
    await expect(page.getByTestId('obsidian-links-ambiguous')).toContainText('Budget');
    // A comment never renders; wikilinks show their labels, not brackets.
    await expect(body).not.toContainText('private reminder');
    await expect(body).not.toContainText('[[Launch Plan');
    await expect(body).not.toContainText('[[Nowhere Note]]');
    await expect(body.locator('code', { hasText: '[[Not A Link]]' })).toBeVisible();

    // ── Embedded media, from the vault ──────────────────────────────────────
    const gallery = page.getByTestId('content-media');
    await expect(gallery).toBeVisible({ timeout: 20_000 });
    await expect(
      gallery
        .locator('img[src^="brief-media:"], video[src^="brief-media:"], video source[src^="brief-media:"]')
        .first(),
    ).toBeAttached({ timeout: 20_000 });
    await expect(page.getByTestId('reveal-embed-report.pdf')).toBeVisible();
    expect(
      readdirSync(join(dir, 'profile')).includes('source-files')
        ? readdirSync(join(dir, 'profile', 'source-files'))
        : [],
    ).not.toContain('obsidian');

    // ── Follow a resolved link, then Back ───────────────────────────────────
    await body.getByRole('button', { name: 'the launch plan' }).click();
    await expect(title()).toHaveText('Launch Plan');
    await page.goBack();
    await expect(title()).toHaveText('Welcome');

    // ── Search finds a note ─────────────────────────────────────────────────
    const plan = idOf('Projects/Launch Plan.md');
    await expect.poll(() => searchIds('zebrafinch'), { timeout: 60_000 }).toContain(plan);

    // ── An edit on disk shows after the next check ──────────────────────────
    writeFileSync(join(vault, 'Projects', 'Budget.md'), '# Budget\n\nRevised: the pangolinbudget line.');
    await nextCheck();
    await expect.poll(() => searchIds('pangolinbudget'), { timeout: 60_000 }).toContain(idOf('Projects/Budget.md'));

    // ── A move keeps the record, found under its new folder ─────────────────
    mkdirSync(join(vault, 'Archive', 'Launches'));
    renameSync(join(vault, 'Projects', 'Launch Plan.md'), join(vault, 'Archive', 'Launches', 'Launch Plan.md'));
    await nextCheck();
    expect(idOf('Archive/Launches/Launch Plan.md')).toBe(plan);
    expect(q<{ n: number }>('SELECT count(*) n FROM obsidian_notes WHERE removed_at IS NOT NULL').n).toBe(0);
    await expect
      .poll(
        async () =>
          ((await page.evaluate((id) => window.brief.inspectContent(id), plan)) as { folder?: string } | null)?.folder,
      )
      .toBe('Archive/Launches');
    await expect.poll(() => searchIds('zebrafinch'), { timeout: 60_000 }).toContain(plan);

    // ── A deletion: kept in Brief, labelled Deleted at source, still found by Search ──
    // (retain-deleted-source-records: a complete walk that no longer finds the note proves it deleted at source.)
    const idea = idOf('Ideas/Undated idea.md');
    rmSync(join(vault, 'Ideas', 'Undated idea.md'));
    await nextCheck();
    await page.evaluate((id) => {
      window.location.hash = `#/content/${encodeURIComponent(id)}`;
    }, idea);
    await expect(page.getByTestId('obsidian-removed')).toContainText('No longer in the vault');
    await expect(page.getByTestId('source-status-note')).toContainText('Deleted at source');
    await expect
      .poll(
        () =>
          page.evaluate(
            async (id) =>
              ((await window.brief.search('undated idea')).sourceHits ?? []).find((h) => h.recordId === id)
                ?.sourceStatus.state ?? null,
            idea,
          ),
        { timeout: 60_000 },
      )
      .toBe('deleted-at-source');

    // ── An Excluded files entry: those notes leave Search and say why ───────
    const daily = idOf('Daily/2024-03-12.md');
    await expect.poll(() => searchIds('daily note dated'), { timeout: 60_000 }).toContain(daily);
    const settings = JSON.parse(readFileSync(join(vault, '.obsidian', 'app.json'), 'utf8')) as {
      userIgnoreFilters: string[];
    };
    writeFileSync(
      join(vault, '.obsidian', 'app.json'),
      JSON.stringify({ ...settings, userIgnoreFilters: [...settings.userIgnoreFilters, 'Daily/'] }),
    );
    await nextCheck();
    await expect.poll(() => searchIds('daily note dated'), { timeout: 60_000 }).not.toContain(daily);
    await page.evaluate((id) => {
      window.location.hash = `#/content/${encodeURIComponent(id)}`;
    }, daily);
    await expect(page.getByTestId('obsidian-removed')).toContainText('Excluded in Obsidian');

    // ── Disconnect → Delete leaves the vault byte-identical ─────────────────
    const before = snapshot(vault);
    const accountId = q<{ id: string }>("SELECT id FROM source_accounts WHERE source='obsidian'").id;
    await page.evaluate(
      (id) => window.brief.disconnectConnector('obsidian', { retention: 'delete', accountId: id }),
      accountId,
    );
    await expect.poll(() => q<{ n: number }>('SELECT count(*) n FROM obsidian_notes').n, { timeout: 30_000 }).toBe(0);
    expect(snapshot(vault)).toEqual(before);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
