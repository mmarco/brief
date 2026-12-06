/** The stored email HTML read (native-email-rendering D2) through the real ingestion owners. */
import { afterEach, expect, it } from 'vitest';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import type { SourcePayload } from '../../source/contract';
import { getCurrentSourceVersion } from '../source/sourceVersions';
import { emailOriginalSource } from './emailOriginalReads';

let h: RetentionFixture | undefined;
afterEach(() => {
  h?.close();
  h = undefined;
});

function deliverHtml(fixture: RetentionFixture, key: string, body: string): string {
  fixture.deliver(key, 'seed');
  fixture.send([{ type: 'upsert', payload: { ...fixture.payload(key), body, bodyFormat: 'html' } as SourcePayload }]);
  return fixture.recordId(key);
}

it.each(['gmail', 'apple-mail', 'outlook-mail'] as const)('reads the stored %s HTML body', (source) => {
  h = createRetentionFixture(source);
  const id = deliverHtml(h, 'a', '<p>Hello <b>world</b></p>');
  expect(emailOriginalSource(h.db, id)).toMatchObject({
    source,
    body: '<p>Hello <b>world</b></p>',
    bodyFormat: 'html',
    bodyStatus: 'ok',
    inline: [],
  });
});

it('returns the held state of an inline part', () => {
  h = createRetentionFixture('gmail');
  const id = deliverHtml(h, 'a', '<img src="cid:logo@x">');
  h.db
    .prepare(
      `INSERT INTO gmail_attachments(id,record_id,part_key,filename,mime_type,disposition,content_id,fingerprint)
       VALUES('att-1',?,'1.2','logo.png','image/png','inline','<logo@x>','f'),('att-2',?,'1.3','b.png','image/png','inline','<b@x>','g')`,
    )
    .run(id, id);
  h.db
    .prepare(
      `INSERT INTO gmail_attachment_downloads(attachment_id,account_id,fingerprint,generation,state,phase,relative_path,updated_at)
       VALUES('att-1',?,'f',0,'downloaded','ready','acct/logo.png',0),('att-2',?,'g',0,'pending','queued',NULL,0)`,
    )
    .run(h.accountId, h.accountId);
  expect(emailOriginalSource(h.db, id)!.inline).toEqual([
    { contentId: 'logo@x', attachmentId: 'att-1', mimeType: 'image/png', relativePath: 'acct/logo.png' },
    { contentId: 'b@x', attachmentId: 'att-2', mimeType: 'image/png', relativePath: null },
  ]);
});

it('returns null for a record deleted from Brief, a non-mail record and an unknown id', async () => {
  h = createRetentionFixture('gmail');
  const id = deliverHtml(h, 'a', '<p>bye</p>');
  await h.purge(getCurrentSourceVersion(h.db, id)!);
  expect(emailOriginalSource(h.db, id)).toBeNull();
  expect(emailOriginalSource(h.db, 'missing')).toBeNull();
  h.close();
  h = createRetentionFixture('imessage');
  h.deliver('m', 'text');
  expect(emailOriginalSource(h.db, h.recordId('m'))).toBeNull();
});
