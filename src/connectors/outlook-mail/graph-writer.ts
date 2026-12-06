import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { VerifiedComposeFile } from '../../shared/node/emailComposeProvider';
import type { GraphMessage, GraphMe } from './graph-client';
import { createGraphWriteTransport, OutlookGraphError, type GraphTransportOptions } from './graph-transport';

const MAX_COMPOSE_BYTES = 25 * 1024 * 1024;
const SMALL_ATTACHMENT_LIMIT = 3 * 1024 * 1024;
const UPLOAD_CHUNK = 320 * 1024 * 10;
const ID = '[A-Za-z0-9_+=-]+';

/** A distinct, closed write surface. Queries, non-/me users and traversal are never mutations. */
export function isAllowedGraphWrite(method: string | undefined, raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (
    url.origin !== 'https://graph.microsoft.com' ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.pathname.includes('%') ||
    url.pathname.includes('//')
  )
    return false;
  const meProfile = url.pathname === '/v1.0/me' && url.search === '?$select=id,userPrincipalName,mail,proxyAddresses';
  if (url.search && !meProfile) return false;
  const path = url.pathname;
  const base = `/v1.0/me/messages/${ID}`;
  switch (method?.toUpperCase()) {
    case 'GET':
      return meProfile || new RegExp(`^${base}(?:/attachments(?:/${ID})?)?$`, 'i').test(path);
    case 'POST':
      return (
        path === '/v1.0/me/messages' ||
        new RegExp(
          `^${base}/(?:createReply|createReplyAll|createForward|send|attachments(?:/createUploadSession)?)$`,
          'i',
        ).test(path)
      );
    case 'PATCH':
      return new RegExp(`^${base}$`, 'i').test(path);
    case 'DELETE':
      return new RegExp(`^${base}(?:/attachments/${ID})?$`, 'i').test(path);
    default:
      return false;
  }
}

export interface OutlookGraphWriterOptions extends GraphTransportOptions {
  /** Main-resolved selected account; aliases must be returned by /me. */
  accountAddress: string;
  graphUserId?: string;
  /** Kept injectable for fixture tests; the real value is global fetch. */
  uploadFetchImpl?: typeof fetch;
}

export interface OutlookDraftFields {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  /** Full safe HTML including a quote, when applicable. */
  readonly html: string;
}

export interface OutlookDraftWriter {
  verifyAccount(): Promise<GraphMe>;
  message(id: string): Promise<GraphMessage | null>;
  attachments(id: string): Promise<readonly GraphAttachment[]>;
  create(
    fields: OutlookDraftFields,
    parent: { id: string; kind: 'reply' | 'reply-all' | 'forward' } | null,
  ): Promise<GraphMessage>;
  update(id: string, fields: OutlookDraftFields): Promise<GraphMessage>;
  addFile(id: string, file: VerifiedComposeFile): Promise<void>;
  removeAttachment(id: string, attachmentId: string): Promise<void>;
  discard(id: string): Promise<void>;
  send(id: string): Promise<'accepted'>;
}

export interface GraphAttachment {
  id: string;
  name: string;
  size: number;
  contentType: string;
}

/** Native reply/forward creation succeeded, but its follow-up body replacement did not settle. */
export class OutlookCreatedDraftError extends Error {
  constructor(
    readonly messageId: string,
    cause: unknown,
  ) {
    super('outlook-mail-created-draft-uncertain', { cause });
    this.name = 'OutlookCreatedDraftError';
  }
}

const safeId = (value: string): string => {
  if (!new RegExp(`^${ID}$`).test(value)) throw new OutlookGraphError('outlook-mail-request-refused', null, null);
  return value;
};
const recipient = (address: string) => ({ emailAddress: { address } });
const graphFields = (fields: OutlookDraftFields) => ({
  toRecipients: fields.to.map(recipient),
  ccRecipients: fields.cc.map(recipient),
  bccRecipients: fields.bcc.map(recipient),
  subject: fields.subject,
  body: { contentType: 'HTML', content: fields.html },
});

/** A preauthorized Microsoft URL, bound to the exact draft that created the session. */
export function isAllowedOutlookUploadUrl(raw: string, messageId: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.origin !== 'https://outlook.office.com' || url.username || url.password || url.hash || !url.search)
    return false;
  // The response path is OData-shaped. Decode only the captured message ID; reject alternate endpoints.
  const match =
    /^\/api\/(?:v1\.0|gv1\.0)\/users\('[^']+'\)\/messages\('([^']+)'\)\/AttachmentSessions\('[^']+'\)$/i.exec(
      url.pathname,
    );
  if (!match) return false;
  try {
    return decodeURIComponent(match[1]!) === messageId;
  } catch {
    return false;
  }
}

export function createOutlookGraphWriter(options: OutlookGraphWriterOptions): OutlookDraftWriter {
  const transport = createGraphWriteTransport(options, isAllowedGraphWrite);
  const uploadFetch = options.uploadFetchImpl ?? fetch;
  const path = (id: string): string => `/me/messages/${safeId(id)}`;
  const fail = async (response: Response): Promise<never> => {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403)
      throw new OutlookGraphError('outlook-mail-credential-rejected', response.status, null);
    if (response.status === 409 || response.status === 412)
      throw new OutlookGraphError('outlook-mail-conflict', response.status, null);
    if (response.status >= 500 || response.status === 429)
      throw new OutlookGraphError('outlook-mail-unavailable', response.status, null);
    throw new OutlookGraphError('outlook-mail-invalid-response', response.status, null);
  };
  const parse = async <T>(response: Response): Promise<T> => {
    if (!response.ok) return fail(response);
    try {
      return (await response.json()) as T;
    } catch {
      throw new OutlookGraphError('outlook-mail-invalid-response', response.status, null);
    }
  };
  const request = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', target: string, body?: unknown) =>
    transport.request(method, target, body, body === undefined ? {} : { 'Content-Type': 'application/json' });
  const exact = async (id: string): Promise<GraphMessage> => {
    const response = await request('GET', path(id));
    if (response.status === 404) return fail(response);
    const message = await parse<GraphMessage>(response);
    if (message.id !== id) throw new OutlookGraphError('outlook-mail-invalid-response', 200, null);
    return message;
  };
  const draft = async (id: string): Promise<GraphMessage> => {
    const message = await exact(id);
    if (message.isDraft !== true) throw new OutlookGraphError('outlook-mail-not-draft', null, null);
    return message;
  };
  const account = async (): Promise<GraphMe> => {
    const me = await parse<GraphMe>(await request('GET', '/me?$select=id,userPrincipalName,mail,proxyAddresses'));
    const normalized = options.accountAddress.trim().toLowerCase();
    const aliases = [me.mail, me.userPrincipalName, ...(me.proxyAddresses ?? [])]
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.replace(/^(?:smtp|SMTP):/, '').toLowerCase());
    if (
      !me.id ||
      !normalized ||
      !aliases.includes(normalized) ||
      (options.graphUserId && me.id !== options.graphUserId)
    )
      throw new OutlookGraphError('outlook-mail-account-mismatch', null, null);
    return me;
  };
  const mutation = async (method: 'POST' | 'PATCH' | 'DELETE', target: string, body?: unknown): Promise<Response> => {
    await account();
    return request(method, target, body);
  };
  return {
    verifyAccount: account,
    async message(id) {
      await account();
      const response = await request('GET', path(id));
      if (response.status === 404) {
        const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
        if (body?.error?.code === 'ErrorItemNotFound') return null;
        throw new OutlookGraphError('outlook-mail-invalid-response', 404, null);
      }
      const message = await parse<GraphMessage>(response);
      if (message.id !== id) throw new OutlookGraphError('outlook-mail-invalid-response', 200, null);
      return message;
    },
    async attachments(id) {
      await account();
      await draft(id);
      const response = await request('GET', `${path(id)}/attachments`);
      const list = await parse<{ value: GraphAttachment[] }>(response);
      if (!Array.isArray(list.value)) throw new OutlookGraphError('outlook-mail-invalid-response', 200, null);
      if (
        list.value.some(
          (item) =>
            !item ||
            typeof item.id !== 'string' ||
            !item.id ||
            typeof item.name !== 'string' ||
            typeof item.size !== 'number' ||
            item.size < 0 ||
            !Number.isSafeInteger(item.size) ||
            typeof item.contentType !== 'string',
        )
      )
        throw new OutlookGraphError('outlook-mail-invalid-response', 200, null);
      return list.value;
    },
    async create(fields, parent) {
      await account();
      let target = '/me/messages';
      if (parent) {
        const held = await exact(parent.id);
        if (held.isDraft) throw new OutlookGraphError('outlook-mail-invalid-parent', null, null);
        target = `${path(parent.id)}/${parent.kind === 'reply' ? 'createReply' : parent.kind === 'reply-all' ? 'createReplyAll' : 'createForward'}`;
      }
      // Native actions create the thread-bound draft; replacing its whole body later avoids a duplicate quote.
      const initial = await parse<GraphMessage>(await mutation('POST', target, parent ? {} : graphFields(fields)));
      if (!initial.id || initial.isDraft !== true)
        throw new OutlookGraphError('outlook-mail-invalid-response', 200, null);
      try {
        return parent ? await this.update(initial.id, fields) : await draft(initial.id);
      } catch (error) {
        throw new OutlookCreatedDraftError(initial.id, error);
      }
    },
    async update(id, fields) {
      await account();
      await draft(id);
      const updated = await parse<GraphMessage>(await mutation('PATCH', path(id), graphFields(fields)));
      if (updated.id !== id || updated.isDraft !== true)
        throw new OutlookGraphError('outlook-mail-invalid-response', 200, null);
      return draft(id);
    },
    async addFile(id, file) {
      await account();
      await draft(id);
      if (file.size < 0 || file.size > MAX_COMPOSE_BYTES || !Number.isSafeInteger(file.size))
        throw new OutlookGraphError('outlook-mail-file-too-large', null, null);
      const bytes = await readFile(file.path);
      if (bytes.length !== file.size || createHash('sha256').update(bytes).digest('hex') !== file.sha256)
        throw new OutlookGraphError('outlook-mail-file-changed', null, null);
      if (file.size < SMALL_ATTACHMENT_LIMIT) {
        const response = await mutation('POST', `${path(id)}/attachments`, {
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: file.name,
          contentType: file.mimeType,
          contentBytes: bytes.toString('base64'),
        });
        await parse<unknown>(response);
        return;
      }
      const session = await parse<{ uploadUrl?: string }>(
        await mutation('POST', `${path(id)}/attachments/createUploadSession`, {
          AttachmentItem: { attachmentType: 'file', name: file.name, size: file.size, contentType: file.mimeType },
        }),
      );
      if (!session.uploadUrl || !isAllowedOutlookUploadUrl(session.uploadUrl, id))
        throw new OutlookGraphError('outlook-mail-upload-url-refused', null, null);
      for (let start = 0; start < bytes.length; start += UPLOAD_CHUNK) {
        const end = Math.min(start + UPLOAD_CHUNK, bytes.length);
        const chunk = bytes.subarray(start, end);
        const response = await uploadFetch(session.uploadUrl, {
          method: 'PUT',
          redirect: 'manual',
          ...(options.signal ? { signal: options.signal } : {}),
          headers: {
            'Content-Length': String(chunk.length),
            'Content-Range': `bytes ${start}-${end - 1}/${bytes.length}`,
          },
          body: chunk,
        });
        if (response.status !== 202 && response.status !== 200 && response.status !== 201) return fail(response);
        await response.body?.cancel();
      }
    },
    async removeAttachment(id, attachmentId) {
      await account();
      await draft(id);
      const response = await mutation('DELETE', `${path(id)}/attachments/${safeId(attachmentId)}`);
      if (response.status !== 204) return fail(response);
      await response.body?.cancel();
    },
    async discard(id) {
      await account();
      await draft(id);
      const response = await mutation('DELETE', path(id));
      if (response.status !== 204) return fail(response);
      await response.body?.cancel();
    },
    async send(id) {
      await account();
      await draft(id);
      const response = await mutation('POST', `${path(id)}/send`);
      if (response.status !== 202) return fail(response);
      await response.body?.cancel();
      return 'accepted';
    },
  };
}
