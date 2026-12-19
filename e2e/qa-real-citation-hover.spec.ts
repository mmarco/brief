/** Private visual acceptance over an owned real snapshot. No provider/model requests. */
import { test, expect } from '@playwright/test';
import { cpSync, existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { cleanUpSpec, removeTempDir } from './helpers/specCleanup';

test('real saved citations remain readable and actionable in both appearances', async () => {
  const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
  test.skip(
    process.env.BRIEF_CITATION_REAL_QA !== '1' || !snapshot,
    'Set BRIEF_CITATION_REAL_QA=1 and an owned BRIEF_MANUSCRIPT_PROFILE',
  );
  test.setTimeout(300_000);
  const run = mkdtempSync(join(tmpdir(), 'brief-citation-real-run-'));
  const evidence = join(snapshot!, 'evidence', 'citation-hover');
  mkdirSync(evidence, { recursive: true, mode: 0o700 });
  const bundle = join(homedir(), 'Library/Application Support/Brief-Dev/Brief-Dev.app');
  const signature = () =>
    /CDHash=([0-9a-f]+)/.exec(spawnSync('codesign', ['-dvvv', bundle], { encoding: 'utf8' }).stderr)?.[1];
  const beforeHash = signature();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let failed = false;
  try {
    expect(beforeHash).toBeTruthy();
    // Only a closed, checkpointed owned snapshot; migrations run on the disposable copy.
    expect(existsSync(join(snapshot!, 'brief.db-wal'))).toBe(false);
    cpSync(join(snapshot!, 'brief.db'), join(run, 'brief.db'));
    const copied = new Database(join(run, 'brief.db'));
    copied.prepare('UPDATE source_connections SET enabled=0').run();
    copied.close();
    app = await launchServices(run);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1280, height: 850 });
    const selected = await page.evaluate(async () => {
      const rows = (await window.brief.listChats({ cursor: null })).rows;
      for (const row of rows) {
        const chat = await window.brief.getChat(row.id);
        if (chat?.items.length && chat.messages.some((m) => m.role === 'assistant' && m.content.includes('{{cite:')))
          return {
            id: row.id,
            copies: chat.items.length,
            maxBody: Math.max(...chat.items.map((i) => (i.entry.bodyMd ?? '').length)),
            removed: chat.items.filter((i) => i.sourceRemoved).length,
            incomplete: chat.items.filter((i) => i.entry.bodyStatus !== 'ok').length,
          };
      }
      return null;
    });
    expect(selected !== null, 'Owned snapshot needs an existing saved answer with citations').toBe(true);
    await page.evaluate((id) => {
      location.hash = `/ask/${encodeURIComponent(id)}`;
    }, selected!.id);
    const pills = page.locator('a.citation-chip');
    await expect(pills.first()).toBeAttached();
    const count = await pills.count();
    // Inspect the longest accessible source label in this existing chat.
    const index = await pills.evaluateAll((els) =>
      els.reduce(
        (best, el, n) =>
          (el.getAttribute('aria-label')?.length ?? 0) > (els[best]?.getAttribute('aria-label')?.length ?? 0)
            ? n
            : best,
        0,
      ),
    );
    const pill = pills.nth(index);
    const card = page.getByTestId('citation-preview');
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.evaluate(() => {
        localStorage.setItem('brief.appearance', 'system');
        window.dispatchEvent(new Event('brief:appearance-change'));
      });
      await expect(page.locator('body')).toHaveAttribute('data-theme', scheme);
      await page.evaluate(() => document.fonts.ready);
      await pill.scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      await page.mouse.move(1, 1);
      await pill.hover();
      await expect(card).toBeVisible();
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      expect(await card.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      expect(
        await card.locator('.citation-preview__content').evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
      ).toBe(true);
      await expect(card.getByTestId('citation-preview-open')).toHaveAttribute(
        'href',
        (await pill.getAttribute('href'))!,
      );
      await page.screenshot({ path: join(evidence, `${scheme}-1280.png`) });
      await pill.focus();
      await page.keyboard.press('ArrowDown');
      await expect(card.getByTestId('citation-preview-title')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(card).toHaveCount(0);
      await expect(pill).toBeFocused();
      await page.setViewportSize({ width: 1024, height: 720 });
      await page.mouse.move(1, 1);
      await pill.scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      await page.mouse.move(1, 1);
      await pill.hover();
      await expect(card).toBeVisible();
      expect(
        await card.locator('.citation-preview__content').evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
      ).toBe(true);
      await page.screenshot({ path: join(evidence, `${scheme}-1024.png`) });
      await page.mouse.move(1, 1);
      await page.setViewportSize({ width: 1280, height: 850 });
    }
    await page.keyboard.press('Escape');
    const href = await pill.getAttribute('href');
    await pill.click();
    if (href?.includes('?thread=')) {
      await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
      await page.getByRole('link', { name: 'View saved copy' }).click();
    }
    await expect(page.locator('.saved-source__body')).toBeVisible();
    await expect(card).toHaveCount(0);
    writeFileSync(
      join(evidence, 'summary.json'),
      JSON.stringify(
        {
          checkedAt: new Date().toISOString(),
          copies: selected!.copies,
          citations: count,
          maxBody: selected!.maxBody,
          removed: selected!.removed,
          incomplete: selected!.incomplete,
          lightDark: true,
          keyboard: true,
          directNavigation: true,
          cdhashUnchanged: signature() === beforeHash,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    expect(signature()).toBe(beforeHash);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await cleanUpSpec(
      failed,
      () => app?.close(),
      () => removeTempDir(run),
    );
  }
});
