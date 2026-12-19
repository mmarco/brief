import { expect, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';

/** An existing copy needs no second fetch. Exclude the mail body's own file jobs. */
export async function requestAppleMediaFixture(page: Page, profile: string) {
  const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    const query = db.prepare(`SELECT a.id,d.state,d.error_code,d.requested_at
 FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id
 WHERE a.body_format IS NULL AND a.filename='fixture.txt' LIMIT 1`);
    await expect.poll(() => !!query.get(), { timeout: 60000 }).toBe(true);
    const file = query.get() as { id: string; state: string; error_code: string | null; requested_at: number | null };
    if (file.requested_at === null && (file.state === 'pending' || file.error_code === 'attachment-auto-size-limit')) {
      await page.evaluate((id) => window.brief.attachmentAction(id, 'fetch'), file.id);
    }
  } finally {
    db.close();
  }
}
