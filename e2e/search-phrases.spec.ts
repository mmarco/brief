/**
 * Quoted phrases in Search (complete-uat-ws05-search-drive task 1.7, REV-29/30)
 * on a temporary copy of the synthetic Obsidian vault
 * (BRIEF_OBSIDIAN_FIXTURE=<copy>) with five control notes added: the exact
 * phrase, its words apart, one word only, an accented Portuguese line and an
 * all-CJK line. A quoted query returns only the exact-phrase note and the
 * Notes tab counts it alone; unquoted stays broad; `sao` finds São; a quoted
 * CJK query returns nothing without an error. Owned temporary profile; no
 * network, model or provider request.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSettings } from './helpers/settings';

const SEED = join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault');

const CONTROLS: Record<string, string> = {
  'Phrase Exact.md': 'The zephyr review happens on Friday.\n',
  'Phrase Apart.md': 'A zephyr for the review, later.\n',
  'Phrase Single.md': 'Only the zephyr is here.\n',
  'Reuniao.md': 'Reunião em São Paulo na sexta.\n',
  'Huiyi.md': '会议记录\n',
};

test('Search: quoted phrases, broad words, accents and non-Latin text', async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-phrases-e2e-')));
  const vault = join(dir, 'Phrase Vault');
  cpSync(SEED, vault, { recursive: true });
  for (const [name, body] of Object.entries(CONTROLS)) writeFileSync(join(vault, name), body);
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${join(dir, 'profile')}`],
      timeout: 30_000,
      env: { ...process.env, BRIEF_OBSIDIAN_FIXTURE: vault, BRIEF_NOTESTORE_PATH: join(dir, 'absent') },
    });
    const page: Page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await openSettings(page, 'obsidian');
    await page.getByTestId('add-obsidian-vault').click();

    const titles = (text: string) =>
      page.evaluate(
        async (t) => ((await window.brief.search(t, { group: 'notes' })).sourceHits ?? []).map((h) => h.title),
        text,
      );
    // Indexing settles: every control note is findable by its own word.
    await expect.poll(async () => (await titles('zephyr')).length, { timeout: 90_000 }).toBe(3);

    // Q02-a/b/c: only the exact phrase answers the quoted query, and its excerpt shows it.
    expect(await titles('"zephyr review"')).toEqual(['Phrase Exact']);
    const [hit] = await page.evaluate(
      async () => (await window.brief.search('"zephyr review"', { group: 'notes' })).sourceHits ?? [],
    );
    expect(hit?.snippet.toLowerCase()).toContain('zephyr review');
    // Q02-f: unquoted stays broad.
    expect((await titles('zephyr review')).sort()).toEqual(['Phrase Apart', 'Phrase Exact', 'Phrase Single']);
    // Q02-g: the Notes tab counts the phrase records only.
    const counts = await page.evaluate(() => window.brief.searchCounts('"zephyr review"'));
    expect(counts.counts.notes).toBe(1);
    // Q02-h: an unbalanced quote while typing searches broadly.
    expect((await titles('"zephyr rev')).length).toBe(3);
    // Q01-c: accent folding.
    expect(await titles('sao paulo')).toContain('Reuniao');
    // Q01-e/f: entirely non-Latin text, quoted or not, returns no keyword match and no error (REV-30 limit).
    expect(await titles('会议')).toEqual([]);
    expect(await titles('"会议"')).toEqual([]);

    // The Search page shows the same narrowing.
    await page.evaluate(() => {
      location.hash = `#/search?q=${encodeURIComponent('"zephyr review"')}&in=notes`;
    });
    const results = page.locator('#search-results');
    await expect(results.getByText('Phrase Exact').first()).toBeVisible({ timeout: 20_000 });
    await expect(results.getByText('Phrase Apart')).toHaveCount(0);
    await expect(results.getByText('Phrase Single')).toHaveCount(0);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
