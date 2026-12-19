/**
 * Recovery of a WhatsApp send with files on the browser path with fixture pages (add-browser-session-sources task 17.7;
 * e2e/helpers/whatsappSending.ts): a part waits while an earlier part is uncertain or failed, and only an explicit
 * Check, Retry or Send remaining parts acts on it.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import {
  ACCOUNT_KEY,
  ANA,
  attachFiles,
  count,
  connectWhatsappFixture,
  launchWhatsappFixture,
  openConversation,
  pairWhatsappFixture,
  whatsappFixture,
} from './helpers/whatsappSending';

// A write without an acknowledgement waits 30 s for WhatsApp's confirmation before it is uncertain.
test.describe.configure({ timeout: 300_000 });

/** The send in the conversation, shown at its place with its state under it until the import (messaging-polish D4). */
const pendingSend = (page: Page, text: string) => page.locator('[data-chat-send]').filter({ hasText: text });
const states = (dir: string, state: string): number =>
  count(dir, 'SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state=?', state);

test('an uncertain text holds its file until Check confirms the text, then Send remaining parts sends it once', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    const document = join(realpathSync(dir), 'held-document.txt');
    writeFileSync(document, 'Held fixture document bytes\n');
    await attachFiles(app, page, [document]);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Uncertain text fixture');
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await whatsappFixture(app).nextWrite('drop');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(
        () => count(dir, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='text' AND state='uncertain'"),
        {
          timeout: 90_000,
        },
      )
      .toBe(1);
    expect(count(dir, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='file' AND state='prepared'")).toBe(
      1,
    );
    expect(await whatsappFixture(app).sends()).toHaveLength(1);
    // The file never left Brief: it waits behind Send remaining, under the text, until the text is confirmed.
    const batch = page.getByTestId('chat-history');
    await expect(pendingSend(page, 'Uncertain text fixture')).toHaveCount(1);
    await expect(batch.getByRole('button', { name: 'Send remaining', exact: true })).toBeDisabled();

    await whatsappFixture(app).acknowledge();
    await pendingSend(page, 'Uncertain text fixture')
      .getByRole('button', { name: 'Check delivery', exact: true })
      .click();
    await expect
      .poll(() => count(dir, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='text' AND state='sent'"), {
        timeout: 60_000,
      })
      .toBe(1);
    expect(count(dir, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='file' AND state='prepared'")).toBe(
      1,
    );
    expect(await whatsappFixture(app).sends()).toHaveLength(1);
    await expect(batch.getByRole('button', { name: 'Send remaining', exact: true })).toBeEnabled();
    await batch.getByRole('button', { name: 'Send remaining', exact: true }).click();
    await expect.poll(() => states(dir, 'sent'), { timeout: 60_000 }).toBe(2);
    expect((await whatsappFixture(app).sends()).map((s) => s.file?.name ?? null)).toEqual([null, 'held-document.txt']);
    for (const kind of ['text', 'file'])
      expect(
        count(
          dir,
          `SELECT COUNT(*) n FROM whatsapp_send_wire_requests w JOIN whatsapp_send_operations o ON o.id=w.operation_id
           WHERE o.kind=?`,
          kind,
        ),
      ).toBe(1);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('an uncertain file holds the later file, and Check and Send remaining parts never send it again', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    const first = join(realpathSync(dir), 'first-document.txt');
    const second = join(realpathSync(dir), 'second-document.txt');
    writeFileSync(first, 'First private document\n');
    writeFileSync(second, 'Second private document\n');
    await attachFiles(app, page, [first, second]);
    await whatsappFixture(app).nextWrite('drop');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => states(dir, 'uncertain'), { timeout: 90_000 }).toBe(1);
    expect(states(dir, 'prepared')).toBe(1);
    expect((await whatsappFixture(app).sends()).map((s) => s.file?.name)).toEqual(['first-document.txt']);

    // The later file waits while the first is unresolved; Send remaining parts is refused before any page turn.
    const batch = page.getByTestId('chat-history');
    await expect(batch.getByRole('button', { name: 'Send remaining', exact: true })).toBeDisabled();
    const refused = await page.evaluate(async (accountId) => {
      const held = (await window.brief.whatsappBatches({ accountId, limit: 50 })).rows[0]!;
      try {
        await window.brief.whatsappSendAction({
          action: 'send-remaining',
          batchId: held.id,
          revision: held.revision,
          requestId: 'early-remaining',
        });
        return 'resolved';
      } catch (error) {
        return String(error);
      }
    }, account);
    expect(refused).toMatch(/preceding-unresolved/);
    // Check only reads the chat: the file stays uncertain, and nothing is sent again.
    const firstFile = pendingSend(page, 'first-document.txt');
    await firstFile.getByRole('button', { name: 'Check delivery', exact: true }).click();
    await expect(firstFile).toContainText('Not confirmed by WhatsApp', { timeout: 60_000 });
    await expect(firstFile.getByRole('button', { name: 'Check delivery', exact: true })).toBeEnabled();
    expect(states(dir, 'uncertain')).toBe(1);
    expect(states(dir, 'prepared')).toBe(1);
    expect(await whatsappFixture(app).sends()).toHaveLength(1);
    expect(count(dir, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests')).toBe(1);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('Keep, sign in again: no stale dispatch', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    await openConversation(page, account, ANA);
    const first = join(realpathSync(dir), 'stale-first.txt');
    const second = join(realpathSync(dir), 'stale-second.txt');
    writeFileSync(first, 'Stale first private document\n');
    writeFileSync(second, 'Stale second private document\n');
    await attachFiles(app, page, [first, second]);
    await whatsappFixture(app).nextWrite('drop');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => states(dir, 'uncertain'), { timeout: 90_000 }).toBe(1);
    expect(states(dir, 'prepared')).toBe(1);
    const generation = (): number =>
      count(dir, 'SELECT generation n FROM source_connections WHERE account_id=?', account);
    const oldGeneration = generation();
    const held = await page.evaluate((id) => window.brief.whatsappBatches({ accountId: id, limit: 50 }), account);
    expect(held.rows).toHaveLength(1);
    const batch = held.rows[0]!;
    const uncertain = batch.operations.find((operation) => operation.state === 'uncertain')!;
    expect(batch.operations.map((operation) => operation.state)).toEqual(['uncertain', 'prepared']);

    // Keep, then sign in again with the same number: a new generation.
    await page.evaluate(
      (id) => window.brief.disconnectConnector('whatsapp', { retention: 'keep', accountId: id }),
      account,
    );
    const running = app;
    const connected = await pairWhatsappFixture(running, dir, () =>
      page.evaluate((accountKey) => window.brief.connectConnector('whatsapp', { accountKey }), ACCOUNT_KEY),
    );
    expect(connected.error).toBeUndefined();
    await expect.poll(generation, { timeout: 30_000 }).toBeGreaterThan(oldGeneration);
    expect(count(dir, "SELECT COUNT(*) n FROM source_accounts WHERE source='whatsapp'")).toBe(1);
    const wireBefore = count(dir, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests');
    const sendsBefore = (await whatsappFixture(app).sends()).length;
    const refusals = await page.evaluate(
      async ({ batchId, operationId, revision }) => {
        const attempt = async (action: Parameters<typeof window.brief.whatsappSendAction>[0]): Promise<string> => {
          try {
            return `resolved:${JSON.stringify(await window.brief.whatsappSendAction(action))}`;
          } catch (error) {
            return `refused:${String(error)}`;
          }
        };
        return [
          await attempt({ action: 'check', operationId }),
          await attempt({ action: 'send-remaining', batchId, revision, requestId: 'stale-remaining' }),
        ];
      },
      { batchId: batch.id, operationId: uncertain.id, revision: batch.revision },
    );
    // Both are refused before any page turn: Send remaining parts by the old batch's account generation.
    expect(refusals[0]).toMatch(/^refused:/);
    expect(refusals[1]).toMatch(/^refused:.*whatsapp-send-account-changed/);
    expect(count(dir, 'SELECT COUNT(*) n FROM whatsapp_send_wire_requests')).toBe(wireBefore);
    expect(await whatsappFixture(app).sends()).toHaveLength(sendsBefore);
    expect(
      count(dir, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state IN ('sending','uploading','sent')"),
    ).toBe(0);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
