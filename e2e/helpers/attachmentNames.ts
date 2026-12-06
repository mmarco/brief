/** Capture the production Finder port without opening windows in fixture E2E. */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
export async function captureFinder(app: Pick<ElectronApplication, 'evaluate'>): Promise<void> {
  await app.evaluate(({ shell }) => {
    const state = globalThis as typeof globalThis & { briefFinderPaths: string[] };
    state.briefFinderPaths = [];
    shell.showItemInFolder = (path: string) => {
      state.briefFinderPaths.push(path);
    };
  });
}
export async function finderPaths(app: Pick<ElectronApplication, 'evaluate'>): Promise<string[]> {
  return app.evaluate(() => (globalThis as typeof globalThis & { briefFinderPaths: string[] }).briefFinderPaths);
}
export async function assertAttachmentNames(
  app: Pick<ElectronApplication, 'evaluate'>,
  page: Page,
  dir: string,
  source: 'gmail' | 'apple-mail' | 'imessage' | 'whatsapp',
): Promise<void> {
  const table = {
    gmail: 'gmail_attachment_downloads',
    'apple-mail': 'apple_mail_attachment_downloads',
    imessage: 'imessage_attachment_copies',
    whatsapp: 'whatsapp_attachment_downloads',
  }[source];
  const db = new Database(join(dir, 'brief.db'), { readonly: true });
  const attachments = {
    gmail: 'gmail_attachments',
    'apple-mail': 'apple_mail_attachments',
    imessage: 'imessage_attachments',
    whatsapp: 'whatsapp_attachments',
  }[source];
  const name = source === 'imessage' ? "COALESCE(NULLIF(a.transfer_name,''),a.filename)" : 'a.filename';
  const body = source === 'gmail' || source === 'apple-mail' ? 'a.body_format' : 'NULL';
  let files: Array<{
    id: string;
    account_id: string;
    relative_path: string;
    digest: string;
    filename: string | null;
    mime: string | null;
    body: string | null;
    minute: string;
  }>;
  try {
    files = db
      .prepare(
        `SELECT d.attachment_id id,d.account_id,d.relative_path,d.digest,${name} filename,a.mime_type mime,${body} body,n.minute
  FROM ${table} d JOIN ${attachments} a ON a.id=d.attachment_id JOIN source_file_names n ON n.source=? AND n.attachment_id=a.id AND d.relative_path=d.account_id||'/'||n.basename
  WHERE d.state IN ('downloaded','copied') ORDER BY d.attachment_id`,
      )
      .all(source) as typeof files;
  } finally {
    db.close();
  }
  expect(files.length).toBeGreaterThan(0);
  await captureFinder(app);
  for (const file of files.slice(0, 4)) {
    expect(file.relative_path.split('/')).toHaveLength(2);
    const path = join(dir, 'source-files', source, file.relative_path);
    expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(file.digest);
    const inferred: Record<string, string> = {
      'image/jpeg': 'Photo.jpg',
      'video/mp4': 'Video.mp4',
      'image/webp': 'Sticker.webp',
      'audio/ogg': 'Audio.ogg',
    };
    const ordinary = file.filename?.split(/[\\/]/).at(-1);
    const expected =
      ordinary ||
      (file.body === 'html'
        ? 'Message.html'
        : file.body === 'text'
          ? 'Message.txt'
          : inferred[file.mime?.split(';')[0]?.trim().toLowerCase() ?? '']);
    expect(expected, 'fixture must declare an exact expected readable name').toBeTruthy();
    const dot = expected!.lastIndexOf('.'),
      stem = expected!.slice(0, dot),
      extension = expected!.slice(dot);
    const allowed = [
      expected!,
      `${stem} (${file.minute})${extension}`,
      ...[8, 16, 32, 64].map((length) => `${stem} (${file.minute} ${file.id.slice(0, length)})${extension}`),
    ];
    expect(allowed).toContain(file.relative_path.split('/')[1]);
    await page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), file.id);
    expect(realpathSync((await finderPaths(app)).at(-1)!)).toBe(realpathSync(path));
  }
}
