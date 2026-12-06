import { expect, test } from '@playwright/test';
import { mkdirSync, renameSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';
import { readonlySqlText } from './helpers/readonlySql';
import { openSettings } from './helpers/settings';

test('Windows Obsidian picker, Unicode vault, case rename, edit and Keep/Delete preserve owned vault bytes', async () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  test.setTimeout(120000);
  const profile = createTestProfile(),
    vault = join(profile.root, 'Vault Ω & Notes');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  writeFileSync(join(vault, 'Draft.md'), 'Owned pangolinbudget note');
  writeFileSync(join(vault, 'Other.md'), 'Other owned note');
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile.profileDir, { BRIEF_NOTESTORE_PATH: join(profile.root, 'absent') });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await app.evaluate(({ dialog }, vault) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [vault] });
    }, vault);
    await openSettings(page, 'obsidian');
    await page.getByTestId('add-obsidian-vault').click();
    const summaries = () =>
      page.evaluate(async () => (await window.brief.inspectionSummaries()).filter((a) => a.source === 'obsidian'));
    await expect.poll(async () => (await summaries()).reduce((n, a) => n + a.count, 0), { timeout: 60000 }).toBe(2);
    const held = (await summaries()).find((a) => a.accountId)!;
    const idle = async (): Promise<void> => {
      await expect
        .poll(
          () =>
            page.evaluate(
              async (id) =>
                (await window.brief.listConnectorStatus())
                  .find((s) => s.id === 'obsidian')
                  ?.accounts?.find((a) => a.id === id)?.state,
              held.accountId!,
            ),
          { timeout: 30000 },
        )
        .toBe('connected');
    };
    // Record commits precede the end of the walk; another Connect joins a running check.
    await idle();
    const db = join(profile.profileDir, 'brief.db');
    const record = readonlySqlText(db, "SELECT record_id FROM obsidian_notes WHERE path='Draft.md'");
    expect(record).not.toBe('');
    renameSync(join(vault, 'Draft.md'), join(vault, 'draft.md'));
    await page.evaluate(() => window.brief.connectConnector('obsidian'));
    await expect
      .poll(() => readonlySqlText(db, "SELECT record_id FROM obsidian_notes WHERE path='draft.md'"), { timeout: 30000 })
      .toBe(record);
    await idle();
    writeFileSync(join(vault, 'draft.md'), 'Edited zeppelinbudget native note');
    await page.evaluate(() => window.brief.connectConnector('obsidian'));
    await idle();
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await window.brief.sourceSearch({ query: 'zeppelinbudget', mode: 'lexical', k: 10 })).hits.map(
              (h) => h.recordId,
            ),
          ),
        { timeout: 30000 },
      )
      .toContain(record);
    const bytes = readFileSync(join(vault, 'draft.md'));
    await app.evaluate(({ dialog }, vault) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [vault.toLowerCase()] });
    }, vault);
    await page.evaluate(() => window.brief.connectConnector('obsidian'));
    expect((await summaries()).filter((a) => a.accountId)).toHaveLength(1);
    expect((await summaries()).reduce((n, a) => n + a.count, 0)).toBe(2);
    await page.evaluate(
      (accountId) => window.brief.disconnectConnector('obsidian', { accountId, retention: 'keep' }),
      held.accountId!,
    );
    expect((await summaries()).reduce((n, a) => n + a.count, 0)).toBe(2);
    expect(readFileSync(join(vault, 'draft.md'))).toEqual(bytes);
    await page.evaluate(
      (accountId) => window.brief.disconnectConnector('obsidian', { accountId, retention: 'delete' }),
      held.accountId!,
    );
    await expect.poll(async () => (await summaries()).reduce((n, a) => n + a.count, 0)).toBe(0);
    expect(readFileSync(join(vault, 'draft.md'))).toEqual(bytes);
    expect(readFileSync(join(vault, 'Other.md'), 'utf8')).toBe('Other owned note');
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
