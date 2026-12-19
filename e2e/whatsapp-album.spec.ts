/**
 * WhatsApp album grid (messaging-polish D3, task 12.5) on the browser path with the fixture WhatsApp Web
 * (e2e/helpers/whatsappSending.ts). Before pairing, the spec adds 1 album to the fixture's Family group: 5 synthetic
 * photos and 1 video from 1 sender, linked to 1 album message, with the caption on the first photo. After the first import, the
 * conversation shows 1 grid of 4 tiles in 2 × 2 with "+2" on the fourth tile and the caption once, and no member draws
 * its own row. Tile 2 opens the shared media viewer at photo 2, and Next reaches photo 6. Owned temporary profile on the
 * stock Electron; no real data.
 */
import { test, expect, type ElectronApplication } from '@playwright/test';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WaFixtureChat } from '../src/connectors/whatsapp/browser/__fixtures__/whatsappWeb';
import { conversationHref } from '../src/shared/web/chat';
import { createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';
import { count, launchWhatsappFixture, pairWhatsappFixture } from './helpers/whatsappSending';

/** The album message's bare id. WhatsApp never imports the album message itself, only its members. */
const ALBUM = '3A00000000000000AAAA';
const MEMBERS = Array.from({ length: 6 }, (_, i) => `3A00000000000000BBB${i + 1}`);
const CAPTION = 'Lake weekend';
const COLORS = ['#7a9e7e', '#c9a66b', '#6b8fb5', '#b56b6b', '#8a7ab5', '#5f9ea0'];
const CHECK_MS = 120_000;

function recordIdOf(dir: string, messageId: string): string {
  const db = new Database(join(dir, 'brief.db'), { readonly: true });
  try {
    return (
      db.prepare('SELECT record_id id FROM whatsapp_messages WHERE message_id=?').get(messageId) as { id: string }
    ).id;
  } finally {
    db.close();
  }
}

test('WhatsApp: a mixed album of 6 items shows as 1 grid with +2 and opens the shared viewer', async () => {
  test.setTimeout(240_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const launched = await launchWhatsappFixture(dir, []);
    app = launched.app;
    const { page } = launched;
    const pngs = await Promise.all(
      COLORS.map(async (background) =>
        (
          await sharp({ create: { width: 160, height: 160, channels: 3, background } })
            .png()
            .toBuffer()
        ).toString('base64'),
      ),
    );
    await openSettings(page, 'whatsapp');
    const running = app;
    await pairWhatsappFixture(running, dir, () => page.getByTestId('add-whatsapp-account').click(), {
      beforePairing: () =>
        running.evaluate(
          (_electron, a) => {
            const fixture = (
              globalThis as unknown as { __briefBrowserFixture: { whatsapp: { chats: WaFixtureChat[] } } }
            ).__briefBrowserFixture.whatsapp;
            const family = fixture.chats.find((c) => c.name === 'Family')!;
            const start = Math.floor(Date.now() / 60_000) * 60_000 - 30 * 60_000;
            a.members.forEach((id, i) =>
              family.messages.push({
                id,
                at: start + i * 1000,
                sender: '15550003333',
                senderName: 'Bo',
                kind: i === 3 ? 'video' : 'image',
                ...(i === 0 ? { text: a.caption } : {}),
                album: a.album,
                media: {
                  mime: i === 3 ? 'video/webm' : 'image/png',
                  bytes: Buffer.from(i === 3 ? a.clip : a.pngs[i]!, 'base64'),
                },
              }),
            );
          },
          {
            members: MEMBERS,
            album: ALBUM,
            caption: CAPTION,
            clip: readFileSync('src/connectors/testing/media/clip.webm').toString('base64'),
            pngs,
          },
        ),
    });
    await expect
      .poll(() => count(dir, 'SELECT count(*) n FROM whatsapp_messages WHERE album_key=?', ALBUM), {
        timeout: CHECK_MS,
      })
      .toBe(6);
    const ids = MEMBERS.map((id) => recordIdOf(dir, id));
    for (const id of ids)
      await expect
        .poll(() => page.evaluate((id) => window.brief.inspectContent(id), id), { timeout: 60_000 })
        .toMatchObject({ attachments: [{ mediaType: id === ids[3] ? 'video' : 'image', state: 'downloaded' }] });

    const target = await page.evaluate((id) => window.brief.chatRecordTarget(id), ids[0]!);
    expect(target).not.toBeNull();
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref(target!.conversation, ids[0]!),
    );
    const row = page.locator(`article[data-chat-record="${ids[0]}"]`);
    await expect(row).toBeVisible({ timeout: 30_000 });

    // ── One grid of 4 tiles in 2 × 2, "+2" on the fourth, the caption once, no member as its own row ──
    const tiles = row.locator('.album-grid__tile');
    await expect(row.locator('.album-grid__tiles')).toHaveAttribute('data-count', '4');
    await expect(tiles).toHaveCount(4);
    await expect(row.locator('.album-grid__more')).toHaveText('+2');
    await expect(tiles.nth(3).locator('.album-grid__more')).toHaveCount(1);
    await expect(row.locator('.album-grid__caption')).toHaveText(CAPTION);
    await expect(row.getByText(CAPTION, { exact: true })).toHaveCount(1);
    await expect(row).not.toContainText(/this item has no body/i);
    for (const id of ids.slice(1)) await expect(page.locator(`article[data-chat-record="${id}"]`)).toHaveCount(0);
    const [first, second, third] = await Promise.all([0, 1, 2].map((i) => tiles.nth(i).boundingBox()));
    expect(second!.x).toBeGreaterThan(first!.x);
    expect(Math.abs(second!.y - first!.y)).toBeLessThan(1);
    expect(third!.y).toBeGreaterThan(first!.y);
    // The existing thumbnail grant shows the first photo's still.
    await expect(tiles.first().locator('img')).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(() =>
        tiles
          .first()
          .locator('img')
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);

    // ── Tile 2 opens the shared viewer at photo 2; Next reaches photo 6 ──
    await tiles.nth(1).locator('.album-grid__open').click();
    const viewer = page.getByTestId('pane-media-preview');
    await expect(viewer.locator('.yarl__counter')).toHaveText('2 of 6');
    await expect(viewer).toHaveAttribute('data-album-member', ids[1]!);
    await expect(row.locator('.album-grid__viewer')).toHaveCount(0);
    await expect(viewer.locator('.yarl__counter')).toHaveCount(1);
    await expect(viewer.locator('.yarl__slide_current img')).toBeVisible({ timeout: 30_000 });
    const next = viewer.getByRole('button', { name: 'Next item' });
    await viewer.getByRole('button', { name: 'Full screen', exact: true }).click();
    await page.keyboard.press('ArrowRight');
    await expect(viewer).toHaveAttribute('data-album-member', ids[2]!);
    await expect(viewer.locator('.yarl__slide_current img')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible();
    for (let i = 3; i < 6; i++) {
      await next.click();
      await expect(viewer).toHaveAttribute('data-album-member', ids[i]!);
      if (i === 3) {
        await expect(viewer.locator('video')).toBeVisible();
      } else await expect(viewer.locator('.yarl__slide_current img')).toBeVisible();
    }
    await expect(viewer.locator('.yarl__counter')).toHaveText('6 of 6');
    await expect(viewer).toHaveAttribute('data-album-member', ids[5]!);
    await expect(viewer.locator('.yarl__slide_current img')).toBeVisible({ timeout: 30_000 });
    await expect(next).toBeDisabled();
    await viewer.getByRole('button', { name: 'Close preview' }).click();
    await expect(viewer).toHaveCount(0);
    await tiles.nth(3).locator('.album-grid__open').click();
    await expect(viewer).toHaveAttribute('data-album-member', ids[3]!);
    await expect(viewer.locator('video')).toBeVisible();
    await expect(viewer.locator('video')).toHaveJSProperty('paused', true);
    const video = viewer.locator('video');
    await expect(video).toHaveAttribute('controlslist', /nofullscreen/);
    await video.dblclick();
    await expect(video).toBeVisible();
    expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
    expect(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((win) => win.isFullScreen())),
    ).toBe(false);
    await viewer.getByRole('button', { name: 'Close preview' }).focus();
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
