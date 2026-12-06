/**
 * Read-only Microsoft Graph client. The sole SDK importer is graph-transport.ts;
 * this factory retains its independent GET-only route guard and response interpretation.
 */
import { createWriteStream } from 'node:fs';
import { limitSourceFileStream } from '../../shared/node/limitSourceFileStream';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { createGraphReadTransport, networkFailure, OutlookGraphError } from './graph-transport';
export { GRAPH_ROOT, OutlookGraphError, OutlookTokenExpiredError } from './graph-transport';
import { OUTLOOK_FOLDER_ROLES, type OutlookFolderRole } from '../../source/payloads/outlook-mail';

/**
 * A folder's key in a link Microsoft returns: the path segment `/{id}` Brief writes, or OData's key syntax
 * `('{id}')` (quoted, percent-encoded quotes, or bare) that Microsoft's own nextLink and deltaLink use. One key, no
 * slash or parenthesis inside it; the id may be percent-encoded.
 */
export const GRAPH_FOLDER_KEY = String.raw`(?:/[^/()']+|\('[^/()']+'\)|\([^/()']+\))`;

/**
 * The read operations Brief performs, as paths below `/v1.0` (any query). Graph matches segment names without
 * regard to case, and its returned links write `mailfolders`, so names match case-insensitively; the operation
 * set is unchanged.
 */
const OPERATIONS: readonly RegExp[] = [
  /^\/me$/i,
  /^\/me\/mailFolders$/i,
  // The roles are plain lowercase words, so they need no escaping.
  new RegExp(`^/me/mailFolders/(${OUTLOOK_FOLDER_ROLES.join('|')})$`, 'i'),
  new RegExp(`^/me/mailFolders${GRAPH_FOLDER_KEY}/childFolders$`, 'i'),
  new RegExp(`^/me/mailFolders${GRAPH_FOLDER_KEY}/messages/delta$`, 'i'),
  /^\/me\/messages\/[^/]+$/i,
  /^\/me\/messages\/[^/]+\/attachments$/i,
  /^\/me\/messages\/[^/]+\/attachments\/[^/]+$/i,
  /^\/me\/messages\/[^/]+\/attachments\/[^/]+\/\$value$/i,
];

/** GET only, and the URL passes `isAllowedGraphUrl`: the whole guard, before any network. */
export function isAllowedGraphRequest(method: string | undefined, raw: string): boolean {
  return (method ?? 'GET').toUpperCase() === 'GET' && isAllowedGraphUrl(raw);
}

/** Exactly graph.microsoft.com over https, v1.0, one of the read operations above (any query). */
export function isAllowedGraphUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'graph.microsoft.com' || url.port || url.username || url.password)
    return false;
  if (!url.pathname.startsWith('/v1.0/')) return false;
  const path = url.pathname.slice('/v1.0'.length);
  return OPERATIONS.some((op) => op.test(path));
}

/** The signed-in user's profile, as `GET /me?$select=id,userPrincipalName,mail,proxyAddresses` returns it. */
export interface GraphMe {
  id: string;
  userPrincipalName: string;
  mail: string | null;
  proxyAddresses: string[];
}
export interface GraphFolder {
  id: string;
  parentFolderId: string | null;
  displayName: string;
}
export interface GraphDeltaItem {
  id: string;
  removed: boolean;
}
export interface GraphDeltaPage {
  items: GraphDeltaItem[];
  nextLink: string | null;
  deltaLink: string | null;
}
export interface GraphRecipient {
  emailAddress?: { name?: string; address?: string };
}
export interface GraphMessage {
  id: string;
  changeKey: string | null;
  conversationId: string | null;
  internetMessageId: string | null;
  parentFolderId: string;
  subject: string | null;
  bodyPreview: string;
  body: { contentType: 'html' | 'text'; content: string };
  receivedDateTime: string | null;
  sentDateTime: string | null;
  isRead: boolean;
  isDraft: boolean;
  flag: { flagStatus: 'notFlagged' | 'flagged' | 'complete' };
  categories: string[];
  webLink: string | null;
  from: GraphRecipient | null;
  sender: GraphRecipient | null;
  toRecipients: GraphRecipient[];
  ccRecipients: GraphRecipient[];
  bccRecipients: GraphRecipient[];
  replyTo: GraphRecipient[];
  internetMessageHeaders: Array<{ name: string; value: string }> | null;
  hasAttachments: boolean;
}
export interface GraphAttachmentMeta {
  id: string;
  '@odata.type': string;
  name: string | null;
  contentType: string | null;
  size: number | null;
  isInline: boolean;
  contentId?: string | null;
  sourceUrl?: string | null;
}
export interface OutlookMailGraph {
  me(): Promise<GraphMe>;
  wellKnownFolderIds(): Promise<Partial<Record<OutlookFolderRole, string>>>;
  folders(): Promise<GraphFolder[]>;
  messageDelta(folderId: string, link: string | null, lowerMs: number): Promise<GraphDeltaPage>;
  /** null only on a 404 `ErrorItemNotFound` (D137). */
  message(id: string): Promise<GraphMessage | null>;
  /** The message's parentFolderId; null only on a 404 `ErrorItemNotFound` (D137). */
  messageFolder(id: string): Promise<string | null>;
  attachments(messageId: string): Promise<GraphAttachmentMeta[]>;
  downloadAttachment(
    messageId: string,
    attachmentId: string,
    kind: 'file' | 'item',
    path: string,
    signal: AbortSignal,
    maxBytes?: number,
  ): Promise<number>;
}
export interface OutlookGraphOptions {
  accessToken: string;
  expiresAtMs: number;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  maxInFlight?: number;
}

const MESSAGE_SELECT = [
  'id',
  'changeKey',
  'conversationId',
  'internetMessageId',
  'parentFolderId',
  'subject',
  'bodyPreview',
  'body',
  'receivedDateTime',
  'sentDateTime',
  'isRead',
  'isDraft',
  'flag',
  'categories',
  'webLink',
  'from',
  'sender',
  'toRecipients',
  'ccRecipients',
  'bccRecipients',
  'replyTo',
  'internetMessageHeaders',
  'hasAttachments',
].join(',');

export function createOutlookGraph(opts: OutlookGraphOptions): OutlookMailGraph {
  const transport = createGraphReadTransport(opts, isAllowedGraphRequest);
  const raw = (target: string, prefer?: string): Promise<Response> =>
    transport.request('GET', target, undefined, prefer ? { Prefer: prefer } : {});
  /** The coded error for a failed response; its unread body is cancelled, which frees the request's slot. */
  async function failure(res: Response): Promise<OutlookGraphError> {
    await res.body?.cancel();
    if (res.status === 410) return new OutlookGraphError('outlook-mail-delta-expired', 410, null);
    if (res.status === 401 || res.status === 403)
      return new OutlookGraphError('outlook-mail-credential-rejected', res.status, null);
    if (res.status >= 500) return new OutlookGraphError('outlook-mail-unavailable', res.status, null);
    return new OutlookGraphError('outlook-mail-invalid-response', res.status, null);
  }
  /** Unparseable JSON is an invalid response; an abort stays an abort; a broken connection is unavailable. */
  async function body<T>(res: Response): Promise<T> {
    try {
      return (await res.json()) as T;
    } catch (error) {
      if (error instanceof SyntaxError) throw new OutlookGraphError('outlook-mail-invalid-response', res.status, null);
      throw networkFailure(error, opts.signal);
    }
  }
  async function json<T>(path: string, prefer?: string): Promise<T | null> {
    const res = await raw(path, prefer);
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await failure(res);
    return body<T>(res);
  }
  /**
   * One message read: null only when Microsoft answers `ErrorItemNotFound`, the one proof a message is gone
   * (D137). Any other 404 (a malformed id, an unreadable error body) is an invalid response, never a deletion.
   */
  async function item<T>(path: string, prefer?: string): Promise<T | null> {
    const res = await raw(path, prefer);
    if (res.status !== 404) {
      if (!res.ok) throw await failure(res);
      return body<T>(res);
    }
    let code: unknown = null;
    try {
      code = (await body<{ error?: { code?: unknown } } | null>(res))?.error?.code;
    } catch (error) {
      if (!(error instanceof OutlookGraphError)) throw error;
    }
    if (code === 'ErrorItemNotFound') return null;
    throw new OutlookGraphError('outlook-mail-invalid-response', 404, null);
  }
  const required = async <T>(path: string, prefer?: string): Promise<T> => {
    const b = await json<T>(path, prefer);
    if (b === null) throw new OutlookGraphError('outlook-mail-invalid-response', 404, null);
    return b;
  };
  const id = encodeURIComponent;

  return {
    async me() {
      const b = await required<{
        id: string;
        userPrincipalName: string;
        mail?: string | null;
        proxyAddresses?: string[];
      }>('/me?$select=id,userPrincipalName,mail,proxyAddresses');
      return {
        id: b.id,
        userPrincipalName: b.userPrincipalName,
        mail: b.mail ?? null,
        proxyAddresses: b.proxyAddresses ?? [],
      };
    },
    async wellKnownFolderIds() {
      const out: Partial<Record<OutlookFolderRole, string>> = {};
      for (const role of OUTLOOK_FOLDER_ROLES) {
        const b = await json<{ id: string }>(`/me/mailFolders/${role}?$select=id`);
        if (b) out[role] = b.id;
      }
      return out;
    },
    async folders() {
      const all: GraphFolder[] = [];
      const walk = async (path: string | null): Promise<void> => {
        let next = path;
        while (next && all.length < 2000) {
          const page = await required<{
            value: Array<Partial<GraphFolder> & { id: string; childFolderCount?: number }>;
            '@odata.nextLink'?: string;
          }>(next);
          for (const f of page.value) {
            all.push({ id: f.id, parentFolderId: f.parentFolderId ?? null, displayName: f.displayName ?? '' });
            if ((f.childFolderCount ?? 0) > 0)
              await walk(
                `/me/mailFolders/${id(f.id)}/childFolders?$top=100&$select=id,parentFolderId,displayName,childFolderCount`,
              );
          }
          next = page['@odata.nextLink'] ?? null;
        }
      };
      await walk('/me/mailFolders?$top=100&$select=id,parentFolderId,displayName,childFolderCount');
      return all;
    },
    async messageDelta(folderId, link, lowerMs) {
      const path =
        link ??
        `/me/mailFolders/${id(folderId)}/messages/delta?$select=id,parentFolderId&$filter=${id(`receivedDateTime ge ${new Date(lowerMs).toISOString()}`)}`;
      const res = await raw(path, 'odata.maxpagesize=50');
      if (!res.ok) throw await failure(res);
      const b = await body<{
        value: Array<{ id: string; '@removed'?: unknown }>;
        '@odata.nextLink'?: string;
        '@odata.deltaLink'?: string;
      }>(res);
      return {
        items: b.value.map((v) => ({ id: v.id, removed: v['@removed'] !== undefined })),
        nextLink: b['@odata.nextLink'] ?? null,
        deltaLink: b['@odata.deltaLink'] ?? null,
      };
    },
    message: (messageId) =>
      item<GraphMessage>(`/me/messages/${id(messageId)}?$select=${MESSAGE_SELECT}`, 'outlook.body-content-type="html"'),
    async messageFolder(messageId) {
      const b = await item<{ parentFolderId?: unknown }>(`/me/messages/${id(messageId)}?$select=id,parentFolderId`);
      if (b === null) return null;
      // A found message without its folder is not an answer, and never reads as "gone".
      if (typeof b.parentFolderId !== 'string' || !b.parentFolderId)
        throw new OutlookGraphError('outlook-mail-invalid-response', 200, null);
      return b.parentFolderId;
    },
    async attachments(messageId) {
      const b = await required<{ value: GraphAttachmentMeta[] }>(
        `/me/messages/${id(messageId)}/attachments?$select=id,name,contentType,size,isInline`,
      );
      // A cloud link's address comes only from the attachment itself.
      return Promise.all(
        b.value.map(async (a) =>
          a['@odata.type'] === '#microsoft.graph.referenceAttachment'
            ? { ...a, ...(await json<{ sourceUrl?: string }>(`/me/messages/${id(messageId)}/attachments/${id(a.id)}`)) }
            : a,
        ),
      );
    },
    async downloadAttachment(messageId, attachmentId, _kind, path, signal, maxBytes) {
      const res = await raw(`/me/messages/${id(messageId)}/attachments/${id(attachmentId)}/$value`);
      if (!res.ok || !res.body) throw await failure(res);
      let bytes = 0;
      const stream = Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>);
      stream.on('data', (chunk: Buffer) => (bytes += chunk.length));
      try {
        await pipeline(stream, limitSourceFileStream(maxBytes), createWriteStream(path, { flags: 'wx', mode: 0o600 }), {
          signal,
        });
      } catch (error) {
        throw networkFailure(error, signal, opts.signal);
      }
      return bytes;
    },
  };
}
