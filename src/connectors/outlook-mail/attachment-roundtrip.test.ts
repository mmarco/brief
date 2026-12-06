import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { createOutlookFixture } from './test-fixtures';

it('returns every exact uploaded attachment byte through the existing Graph fixture readback', async () => {
  const fixture = createOutlookFixture();
  const call = (path: string, method = 'GET', body?: unknown) =>
    fixture.fetchImpl('https://graph.microsoft.com/v1.0' + path, {
      method,
      headers: { authorization: 'Bearer fixture-at:fixture-user@outlook.com', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const created = await call('/me/messages', 'POST', {
    subject: 'Owned byte identity',
    body: { contentType: 'html', content: '<p>Exact bytes</p>' },
    toRecipients: [{ emailAddress: { address: 'owned@example.test' } }],
  });
  expect(created.status).toBe(201);
  const message = (await created.json()) as { id: string };
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const added = await call('/me/messages/' + message.id + '/attachments', 'POST', {
    '@odata.type': '#microsoft.graph.fileAttachment',
    name: 'Ω & bytes.bin',
    contentType: 'application/octet-stream',
    contentBytes: bytes.toString('base64'),
  });
  expect(added.status).toBe(201);
  const attachment = (await added.json()) as { id: string; size: number };
  expect(attachment.size).toBe(bytes.length);
  const readback = await call('/me/messages/' + message.id + '/attachments/' + attachment.id + '/$value');
  expect(readback.status).toBe(200);
  expect(Buffer.from(await readback.arrayBuffer())).toEqual(bytes);
});

it('returns exact binary bytes after a multi-chunk fixture upload', async () => {
  const fixture = createOutlookFixture();
  const headers = { authorization: 'Bearer fixture-at:fixture-user@outlook.com', 'content-type': 'application/json' };
  const created = await fixture.fetchImpl('https://graph.microsoft.com/v1.0/me/messages', {
    method: 'POST',
    headers,
    body: JSON.stringify({ subject: 'Owned chunks', body: { contentType: 'html', content: '<p>Chunks</p>' } }),
  });
  const message = (await created.json()) as { id: string };
  const bytes = Uint8Array.from({ length: 1024 * 1024 + 17 }, (_, i) => i % 256);
  const session = await fixture.fetchImpl(
    'https://graph.microsoft.com/v1.0/me/messages/' + message.id + '/attachments/createUploadSession',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        AttachmentItem: { name: 'Ω & chunks.bin', contentType: 'application/octet-stream', size: bytes.length },
      }),
    },
  );
  const { uploadUrl } = (await session.json()) as { uploadUrl: string };
  let attachment: { id: string } | undefined;
  for (let offset = 0; offset < bytes.length; offset += 320 * 1024) {
    const chunk = bytes.slice(offset, Math.min(offset + 320 * 1024, bytes.length));
    const response = await fixture.fetchImpl(uploadUrl, {
      method: 'PUT',
      headers: { 'content-range': 'bytes ' + offset + '-' + (offset + chunk.length - 1) + '/' + bytes.length },
      body: chunk,
    });
    if (offset + chunk.length === bytes.length) {
      expect(response.status).toBe(201);
      attachment = (await response.json()) as { id: string };
    } else expect(response.status).toBe(202);
  }
  const readback = await fixture.fetchImpl(
    'https://graph.microsoft.com/v1.0/me/messages/' + message.id + '/attachments/' + attachment!.id + '/$value',
    { headers },
  );
  expect(
    createHash('sha256')
      .update(new Uint8Array(await readback.arrayBuffer()))
      .digest('hex'),
  ).toBe(createHash('sha256').update(bytes).digest('hex'));
});
