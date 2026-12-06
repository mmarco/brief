import { test, expect, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

test('Apple Mail selected deletion hides data while unsafe file cleanup waits for restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-mail-retention-retry-'));
  let app: ElectronApplication | undefined;
  const launch = () => launchServices(dir, { BRIEF_APPLE_MAIL_FIXTURE: '1' });
  let path: string | undefined;
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect((await page.evaluate(() => window.brief.connectConnector('apple-mail'))).status).toBe('connected');
    const account = await page.evaluate(
      async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'apple-mail')?.retainedAccounts?.[0],
    );
    expect(account?.count).toBeGreaterThan(0);
    const db = new Database(join(dir, 'brief.db'), { readonly: true, fileMustExist: true });
    const downloaded = db.prepare(
      "SELECT relative_path FROM apple_mail_attachment_downloads WHERE state='downloaded' AND relative_path IS NOT NULL LIMIT 1",
    );
    await expect.poll(() => !!downloaded.get()).toBe(true);
    const row = downloaded.get() as { relative_path: string } | undefined;
    db.close();
    expect(row).toBeDefined();
    path = join(dir, 'source-files/apple-mail', row!.relative_path);
    rmSync(path);
    symlinkSync('/etc/passwd', path);
    // The shared keep/delete path (task 11.8) reports an unfinished deletion instead of failing the Disconnect.
    const disconnected = await page.evaluate(
      (id) => window.brief.disconnectConnector('apple-mail', { retention: 'delete', accountId: id }),
      account!.id,
    );
    expect(disconnected).toMatchObject({
      status: 'not-connected',
      error: 'Disconnection is not finished. Retry in Settings.',
      cleanup: 'pending',
    });
    expect(
      await page.evaluate(
        async () =>
          (await window.brief.listConnectorStatus()).find((s) => s.id === 'apple-mail')?.retainedAccounts?.[0]?.cleanup,
      ),
    ).toBe('pending');
    await expect
      .poll(() =>
        page.evaluate(
          async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'apple-mail')?.count,
        ),
      )
      .toBe(0);
    unlinkSync(path);
    path = undefined;
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (await window.brief.listConnectorStatus()).find((s) => s.id === 'apple-mail')?.retainedAccounts?.[0]
              ?.cleanup,
        ),
      )
      .toBeNull();
    expect(
      await page.evaluate(
        async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'apple-mail')?.count,
      ),
    ).toBe(0);
  } finally {
    if (path) {
      try {
        unlinkSync(path);
      } catch {
        /* isolated file already removed */
      }
    }
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Native Apple acquisition is macOS-only; retained readers and pure source contracts stay covered on Windows.
test.skip(process.platform !== 'darwin', 'Apple-only acquisition integration requires macOS');
