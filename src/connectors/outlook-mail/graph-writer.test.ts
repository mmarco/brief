import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOutlookGraphWriter, isAllowedGraphWrite, isAllowedOutlookUploadUrl } from './graph-writer';

const message = (overrides: Record<string, unknown> = {}) => ({
  id: 'AAMk123',
  changeKey: 'ck1',
  isDraft: true,
  sentDateTime: null,
  subject: 'Subject',
  body: { contentType: 'html', content: '<p>Hello</p>' },
  toRecipients: [],
  ccRecipients: [],
  bccRecipients: [],
  ...overrides,
});
const json = (status: number, value: unknown): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const fields = { to: [], cc: [], bcc: [], subject: 'Subject', html: '<p>Hello</p>' };

describe('Outlook Graph write boundary', () => {
  it('allows only exact /me draft operations', () => {
    expect(isAllowedGraphWrite('POST', 'https://graph.microsoft.com/v1.0/me/messages')).toBe(true);
    expect(
      isAllowedGraphWrite(
        'GET',
        'https://graph.microsoft.com/v1.0/me?$select=id,userPrincipalName,mail,proxyAddresses',
      ),
    ).toBe(true);
    expect(isAllowedGraphWrite('GET', 'https://graph.microsoft.com/v1.0/me?$select=mail')).toBe(false);
    expect(isAllowedGraphWrite('PATCH', 'https://graph.microsoft.com/v1.0/me/messages/AAMk123')).toBe(true);
    expect(isAllowedGraphWrite('POST', 'https://graph.microsoft.com/v1.0/me/messages/AAMk123/createReply')).toBe(true);
    expect(isAllowedGraphWrite('POST', 'https://graph.microsoft.com/v1.0/me/messages/AAMk123/createReplyAll')).toBe(
      true,
    );
    expect(isAllowedGraphWrite('POST', 'https://graph.microsoft.com/v1.0/me/messages/AAMk123/createForward')).toBe(
      true,
    );
    expect(isAllowedGraphWrite('POST', 'https://graph.microsoft.com/v1.0/me/messages/AAMk123/send')).toBe(true);
    for (const url of [
      'https://evil.example/v1.0/me/messages',
      'https://graph.microsoft.com/v1.0/users/bob/messages',
      'https://graph.microsoft.com/v1.0/me/sendMail',
      'https://graph.microsoft.com/v1.0/me/messages/AAMk123/../sendMail',
      'https://graph.microsoft.com/v1.0/me/messages/AAMk123%2fsend',
    ])
      expect(isAllowedGraphWrite('POST', url)).toBe(false);
    expect(isAllowedGraphWrite('DELETE', 'https://graph.microsoft.com/v1.0/me/messages/AAMk123/send')).toBe(false);
  });

  it('sends one PATCH with immutable preference and does not retry a 503', async () => {
    const calls: Array<{ method: string; path: string; auth: string | null; prefer: string | null }> = [];
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      calls.push({
        method: init?.method ?? 'GET',
        path: url.pathname,
        auth: headers.get('authorization'),
        prefer: headers.get('prefer'),
      });
      if (url.pathname === '/v1.0/me')
        return json(200, {
          id: 'user',
          mail: 'me@example.test',
          userPrincipalName: 'me@example.test',
          proxyAddresses: [],
        });
      if (init?.method === 'GET') return json(200, message());
      return json(503, { error: { code: 'ServiceUnavailable' } });
    }) as typeof fetch;
    const writer = createOutlookGraphWriter({
      accessToken: 'test-token',
      expiresAtMs: Date.now() + 3600_000,
      accountAddress: 'me@example.test',
      fetchImpl,
    });
    await expect(writer.update('AAMk123', fields)).rejects.toMatchObject({ code: 'outlook-mail-unavailable' });
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    expect(calls.every((call) => call.auth === 'Bearer test-token')).toBe(true);
    expect(calls.every((call) => call.prefer?.includes('ImmutableId'))).toBe(true);
  });

  it('rejects a different /me account before any mutation', async () => {
    const methods: string[] = [];
    const fetchImpl = vi.fn(async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      methods.push(init?.method ?? 'GET');
      return json(200, {
        id: 'other',
        mail: 'other@example.test',
        userPrincipalName: 'other@example.test',
        proxyAddresses: [],
      });
    }) as typeof fetch;
    const writer = createOutlookGraphWriter({
      accessToken: 'test-token',
      expiresAtMs: Date.now() + 3600_000,
      accountAddress: 'me@example.test',
      fetchImpl,
    });
    await expect(writer.create(fields, null)).rejects.toMatchObject({ code: 'outlook-mail-account-mismatch' });
    expect(methods).toEqual(['GET']);
  });

  it('allows only the documented preauthorized upload endpoint for the exact draft', () => {
    const good =
      "https://outlook.office.com/api/v1.0/Users('tenant-user')/Messages('AAMk123')/AttachmentSessions('session')?token=secret";
    expect(isAllowedOutlookUploadUrl(good, 'AAMk123')).toBe(true);
    expect(isAllowedOutlookUploadUrl(good, 'AAMkother')).toBe(false);
    expect(isAllowedOutlookUploadUrl(good.replace('outlook.office.com', 'evil.example'), 'AAMk123')).toBe(false);
    expect(isAllowedOutlookUploadUrl(good.replace('/AttachmentSessions', '/send/AttachmentSessions'), 'AAMk123')).toBe(
      false,
    );
  });

  it('uses an upload session at 3 MiB and never sends its bearer token to the capability URL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'brief-outlook-writer-'));
    const path = join(dir, 'attachment.bin');
    const bytes = Buffer.alloc(3 * 1024 * 1024, 0x31);
    await writeFile(path, bytes);
    const uploadUrl =
      "https://outlook.office.com/api/v1.0/Users('tenant-user')/Messages('AAMk123')/AttachmentSessions('session')?token=secret";
    const graphCalls: string[] = [];
    const uploadCalls: RequestInit[] = [];
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input));
      graphCalls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
      if (url.pathname === '/v1.0/me')
        return json(200, {
          id: 'user',
          mail: 'me@example.test',
          userPrincipalName: 'me@example.test',
          proxyAddresses: [],
        });
      if (init?.method === 'GET') return json(200, message());
      if (url.pathname.endsWith('/createUploadSession')) return json(201, { uploadUrl });
      throw new Error('unexpected Graph operation');
    }) as typeof fetch;
    const uploadFetchImpl = vi.fn(async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      uploadCalls.push(init ?? {});
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    try {
      const writer = createOutlookGraphWriter({
        accessToken: 'test-token',
        expiresAtMs: Date.now() + 3600_000,
        accountAddress: 'me@example.test',
        fetchImpl,
        uploadFetchImpl,
      });
      await writer.addFile('AAMk123', {
        id: 'private-file',
        name: 'attachment.bin',
        mimeType: 'application/octet-stream',
        path,
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
      expect(graphCalls.filter((call) => call.includes('createUploadSession'))).toHaveLength(1);
      expect(graphCalls.some((call) => call.endsWith('/attachments'))).toBe(false);
      expect(uploadCalls).toHaveLength(1);
      expect(new Headers(uploadCalls[0]?.headers).has('Authorization')).toBe(false);
      expect(new Headers(uploadCalls[0]?.headers).get('Content-Range')).toBe(
        `bytes 0-${bytes.length - 1}/${bytes.length}`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
