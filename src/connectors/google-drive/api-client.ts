/** Fixed, read-only Google Drive v3 request surface. Tokens stay in memory. */
import {
  GmailAuthRevokedError,
  refreshIfNeeded,
  type FetchImpl,
  type GmailCredentials,
  type GmailTokens,
} from '../gmail/auth';
import { parseRetryAfter } from '../gmail/gog-client';

export const DRIVE_API = 'https://www.googleapis.com/drive/v3';
export const DRIVE_FILE_FIELDS =
  'id,name,mimeType,description,owners(displayName,emailAddress),ownedByMe,parents,createdTime,modifiedTime,size,webViewLink,version,trashed,thumbnailLink';
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_ATTEMPTS = 4;
const TIMEOUT_MS = 30_000;

export class GoogleDriveError extends Error {
  constructor(
    readonly code:
      | 'unavailable'
      | 'rate-limited'
      | 'permission-denied'
      | 'api-disabled'
      | 'invalid-response'
      | 'page-expired'
      | 'not-found'
      | 'too-large',
    readonly status: number | null = null,
  ) {
    super(`Google Drive ${code}`);
    this.name = 'GoogleDriveError';
  }
}
export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  description?: string;
  owners?: Array<{ displayName?: string; emailAddress?: string }>;
  /** Whether the account owns the file; absent for shared-drive files (complete-uat-ws05-search-drive D4). */
  ownedByMe?: boolean;
  parents?: string[];
  createdTime?: string;
  modifiedTime?: string;
  size?: string;
  webViewLink?: string;
  version?: string;
  trashed?: boolean;
  thumbnailLink?: string;
}
export interface DriveFilePage {
  files: DriveFile[];
  nextPageToken: string | null;
  incompleteSearch: boolean;
}
export interface DriveDrivePage {
  drives: Array<{ id: string; name: string }>;
  nextPageToken: string | null;
}
export interface DriveChangePage {
  changes: Array<{ fileId: string; removed: boolean; file?: DriveFile }>;
  nextPageToken: string | null;
  newStartPageToken: string | null;
}
export interface GoogleDriveClientOptions {
  credentials: GmailCredentials;
  tokens: GmailTokens;
  fetchImpl: FetchImpl;
  signal?: AbortSignal;
  onTokens?: (tokens: GmailTokens) => void;
  baseUrl?: string;
  tokenUrl?: string;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}
const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const token = (v: unknown): string | null =>
  v === undefined
    ? null
    : typeof v === 'string' && v.length > 0
      ? v
      : (() => {
          throw new GoogleDriveError('invalid-response');
        })();
const fixedText = (v: unknown): string => {
  if (typeof v !== 'string' || !v) throw new GoogleDriveError('invalid-response');
  return v;
};
const delay = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
async function boundedJson(res: Response, signal?: AbortSignal): Promise<unknown> {
  if (!res.body) throw new GoogleDriveError('invalid-response');
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const abort = () => {
    void reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > MAX_RESPONSE_BYTES) throw new GoogleDriveError('too-large');
      chunks.push(part.value);
    }
    signal?.throwIfAborted();
  } finally {
    signal?.removeEventListener('abort', abort);
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks, length).toString('utf8')) as unknown;
  } catch {
    throw new GoogleDriveError('invalid-response');
  }
}
/**
 * Up to `maxBytes` of a successful text response, decoded as UTF-8 (invalid bytes become U+FFFD; a character cut at
 * the bound is dropped), and whether the response held more (complete-uat-ws05-search-drive D6).
 */
async function boundedText(
  res: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: '', truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0,
    truncated = false;
  const abort = () => {
    void reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      const room = maxBytes - length;
      if (part.value.byteLength > room) {
        chunks.push(part.value.subarray(0, room));
        length += room;
        truncated = true;
        void reader.cancel().catch(() => {});
        break;
      }
      chunks.push(part.value);
      length += part.value.byteLength;
    }
    signal?.throwIfAborted();
  } finally {
    signal?.removeEventListener('abort', abort);
    reader.releaseLock();
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks, length));
  return { text: truncated ? text.replace(/\uFFFD$/u, '') : text, truncated };
}
function file(value: unknown): DriveFile {
  if (!obj(value)) throw new GoogleDriveError('invalid-response');
  const id = fixedText(value.id),
    name = fixedText(value.name),
    mimeType = fixedText(value.mimeType);
  if (value.owners !== undefined && (!Array.isArray(value.owners) || value.owners.some((x) => !obj(x))))
    throw new GoogleDriveError('invalid-response');
  if (
    value.parents !== undefined &&
    (!Array.isArray(value.parents) || value.parents.some((x) => typeof x !== 'string'))
  )
    throw new GoogleDriveError('invalid-response');
  return {
    id,
    name,
    mimeType,
    ...(typeof value.description === 'string' ? { description: value.description } : {}),
    ...(Array.isArray(value.owners)
      ? {
          owners: value.owners.map((x) => ({
            ...(typeof x.displayName === 'string' ? { displayName: x.displayName } : {}),
            ...(typeof x.emailAddress === 'string' ? { emailAddress: x.emailAddress } : {}),
          })),
        }
      : {}),
    ...(typeof value.ownedByMe === 'boolean' ? { ownedByMe: value.ownedByMe } : {}),
    ...(Array.isArray(value.parents) ? { parents: value.parents as string[] } : {}),
    ...(typeof value.createdTime === 'string' ? { createdTime: value.createdTime } : {}),
    ...(typeof value.modifiedTime === 'string' ? { modifiedTime: value.modifiedTime } : {}),
    ...(typeof value.size === 'string' ? { size: value.size } : {}),
    ...(typeof value.webViewLink === 'string' ? { webViewLink: value.webViewLink } : {}),
    ...(typeof value.version === 'string' ? { version: value.version } : {}),
    ...(typeof value.trashed === 'boolean' ? { trashed: value.trashed } : {}),
    ...(typeof value.thumbnailLink === 'string' ? { thumbnailLink: value.thumbnailLink } : {}),
  };
}

export class GoogleDriveClient {
  private tokens: GmailTokens;
  private refreshing: Promise<void> | undefined;
  constructor(private readonly opts: GoogleDriveClientOptions) {
    this.tokens = opts.tokens;
  }
  get currentTokens(): GmailTokens {
    return this.tokens;
  }
  private async fresh(force: boolean): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      const before = this.tokens;
      const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? TIMEOUT_MS);
      const refreshSignal = this.opts.signal ? AbortSignal.any([this.opts.signal, timeout]) : timeout;
      const next = await refreshIfNeeded(
        force ? { ...before, expiresAtMs: 0 } : before,
        this.opts.credentials,
        this.opts.fetchImpl,
        (this.opts.now ?? Date.now)(),
        this.opts.tokenUrl,
        refreshSignal,
      );
      if (next !== before) {
        this.tokens = next;
        this.opts.onTokens?.(next);
      }
    })();
    try {
      await this.refreshing;
    } finally {
      this.refreshing = undefined;
    }
  }
  private async get(
    path: string,
    params: Record<string, string>,
    base = this.opts.baseUrl ?? DRIVE_API,
  ): Promise<Record<string, unknown>> {
    return this.request(path, params, base, 'application/json', async (response, signal) => {
      const body = await boundedJson(response, signal);
      if (!obj(body)) throw new GoogleDriveError('invalid-response');
      return body;
    });
  }
  /** One read-only GET with the client's retry, refresh and error mapping; `onOk` reads a successful response. */
  private async request<T>(
    path: string,
    params: Record<string, string>,
    base: string,
    accept: string,
    onOk: (response: Response, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    let refreshed = false;
    let last = new GoogleDriveError('unavailable');
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      this.opts.signal?.throwIfAborted();
      await this.fresh(false);
      let response: Response;
      const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? TIMEOUT_MS);
      const requestSignal = this.opts.signal ? AbortSignal.any([this.opts.signal, timeout]) : timeout;
      try {
        response = await this.opts.fetchImpl(url.toString(), {
          method: 'GET',
          redirect: 'error',
          headers: { authorization: `Bearer ${this.tokens.accessToken}`, accept },
          signal: requestSignal,
        });
      } catch {
        this.opts.signal?.throwIfAborted();
        if (attempt < MAX_ATTEMPTS) await (this.opts.sleep ?? delay)(1000 * 2 ** (attempt - 1), this.opts.signal);
        continue;
      }
      if (response.redirected || new URL(response.url || url.toString()).origin !== url.origin)
        throw new GoogleDriveError('invalid-response');
      if (response.ok) return onOk(response, requestSignal);
      const body = await boundedJson(response, requestSignal);
      const error = obj(body) && obj(body.error) ? body.error : {};
      const reasons = Array.isArray(error.errors)
        ? error.errors.flatMap((x) => (obj(x) && typeof x.reason === 'string' ? [x.reason] : []))
        : [];
      const status = typeof error.status === 'string' ? error.status : '';
      if (response.status === 401) {
        if (refreshed) throw new GmailAuthRevokedError('Drive access rejected after refresh');
        refreshed = true;
        await this.fresh(true);
        attempt--;
        continue;
      }
      if (response.status === 410) throw new GoogleDriveError('page-expired', 410);
      if (response.status === 404) throw new GoogleDriveError('not-found', 404);
      if (response.status === 403 && reasons.includes('exportSizeLimitExceeded'))
        throw new GoogleDriveError('too-large', 403);
      if (response.status === 403 && (reasons.includes('accessNotConfigured') || status === 'SERVICE_DISABLED'))
        throw new GoogleDriveError('api-disabled', 403);
      // A quota refusal is retried before any 403 is read as a permission problem (complete-uat-ws05-search-drive).
      const quota =
        response.status === 429 || reasons.includes('rateLimitExceeded') || reasons.includes('userRateLimitExceeded');
      if (
        !quota &&
        response.status === 403 &&
        (reasons.includes('insufficientPermissions') || status === 'PERMISSION_DENIED')
      )
        throw new GoogleDriveError('permission-denied', 403);
      if (quota || response.status >= 500) {
        last = new GoogleDriveError(quota ? 'rate-limited' : 'unavailable', response.status);
        if (attempt < MAX_ATTEMPTS) {
          const wait = Math.min(
            parseRetryAfter(response.headers.get('retry-after'), (this.opts.now ?? Date.now)()),
            30_000,
          );
          await (this.opts.sleep ?? delay)(wait || 1000 * 2 ** (attempt - 1), this.opts.signal);
        }
        continue;
      }
      if (response.status === 400 && params.pageToken) throw new GoogleDriveError('page-expired', 400);
      throw new GoogleDriveError('invalid-response', response.status);
    }
    throw last;
  }
  async listFiles(options: {
    corpus: 'user' | 'drive';
    driveId?: string;
    pageToken?: string;
    q?: string;
    pageSize?: number;
  }): Promise<DriveFilePage> {
    const pageSize = options.pageSize ?? 100;
    if (
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 1000 ||
      (options.corpus === 'drive' && !options.driveId)
    )
      throw new Error('invalid-drive-list-request');
    const body = await this.get('/files', {
      corpora: options.corpus,
      pageSize: String(pageSize),
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      fields: `nextPageToken,incompleteSearch,files(${DRIVE_FILE_FIELDS})`,
      ...(options.driveId ? { driveId: options.driveId } : {}),
      ...(options.pageToken ? { pageToken: options.pageToken } : {}),
      ...(options.q ? { q: options.q } : {}),
    });
    if (body.files !== undefined && !Array.isArray(body.files)) throw new GoogleDriveError('invalid-response');
    return {
      files: ((body.files as unknown[] | undefined) ?? []).map(file),
      nextPageToken: token(body.nextPageToken),
      incompleteSearch: body.incompleteSearch === true,
    };
  }
  async listDrives(pageToken?: string): Promise<DriveDrivePage> {
    const body = await this.get('/drives', {
      pageSize: '100',
      fields: 'nextPageToken,drives(id,name)',
      ...(pageToken ? { pageToken } : {}),
    });
    if (body.drives !== undefined && !Array.isArray(body.drives)) throw new GoogleDriveError('invalid-response');
    return {
      drives: ((body.drives as unknown[] | undefined) ?? []).map((x) => {
        if (!obj(x)) throw new GoogleDriveError('invalid-response');
        return { id: fixedText(x.id), name: fixedText(x.name) };
      }),
      nextPageToken: token(body.nextPageToken),
    };
  }
  async startPageToken(driveId?: string): Promise<string> {
    const body = await this.get('/changes/startPageToken', {
      supportsAllDrives: 'true',
      ...(driveId ? { driveId } : {}),
    });
    return fixedText(body.startPageToken);
  }
  async listChanges(pageToken: string, driveId?: string): Promise<DriveChangePage> {
    const body = await this.get('/changes', {
      pageToken,
      pageSize: '100',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      fields: `nextPageToken,newStartPageToken,changes(changeType,fileId,removed,file(${DRIVE_FILE_FIELDS}))`,
      ...(driveId ? { driveId } : {}),
    });
    if (body.changes !== undefined && !Array.isArray(body.changes)) throw new GoogleDriveError('invalid-response');
    return {
      changes: ((body.changes as unknown[] | undefined) ?? []).flatMap((x) => {
        if (!obj(x)) throw new GoogleDriveError('invalid-response');
        // A shared drive's own change (renamed, membership) names no file: nothing to read, and it must not stop the page.
        if (x.changeType === 'drive') return [];
        return [
          {
            fileId: fixedText(x.fileId),
            removed: x.removed === true,
            ...(x.file === undefined ? {} : { file: file(x.file) }),
          },
        ];
      }),
      nextPageToken: token(body.nextPageToken),
      newStartPageToken: token(body.newStartPageToken),
    };
  }
  async getFile(fileId: string): Promise<DriveFile> {
    const body = await this.get(`/files/${encodeURIComponent(fileId)}`, {
      supportsAllDrives: 'true',
      fields: DRIVE_FILE_FIELDS,
    });
    return file(body);
  }
  /**
   * A Google Workspace file's current text, exported (complete-uat-ws05-search-drive D6): Docs and Slides as
   * `text/plain`, Sheets as `text/csv` (Google exports the first tab). Bounded to `maxBytes`; GET only.
   */
  async exportText(
    fileId: string,
    mimeType: 'text/plain' | 'text/csv',
    maxBytes: number,
  ): Promise<{ text: string; truncated: boolean }> {
    return this.request(
      `/files/${encodeURIComponent(fileId)}/export`,
      { mimeType },
      this.opts.baseUrl ?? DRIVE_API,
      mimeType,
      (response, signal) => boundedText(response, maxBytes, signal),
    );
  }
  /** A stored text file's current bytes as text (complete-uat-ws05-search-drive D6). Bounded to `maxBytes`; GET only. */
  async downloadText(fileId: string, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
    return this.request(
      `/files/${encodeURIComponent(fileId)}`,
      { alt: 'media', supportsAllDrives: 'true' },
      this.opts.baseUrl ?? DRIVE_API,
      'text/plain, */*;q=0.1',
      (response, signal) => boundedText(response, maxBytes, signal),
    );
  }
  /** A provider thumbnail is transient and bounded; its URL is never returned to renderer. */
  async thumbnail(
    fileId: string,
  ): Promise<{ bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } | null> {
    const metadata = await this.getFile(fileId);
    if (!metadata.thumbnailLink) return null;
    return this.imageFromUrl(metadata.thumbnailLink);
  }
  async firstSlideImage(
    fileId: string,
  ): Promise<{ bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } | null> {
    const base = 'https://slides.googleapis.com/v1';
    const deck = await this.get(`/presentations/${encodeURIComponent(fileId)}`, { fields: 'slides(objectId)' }, base);
    const slides = Array.isArray(deck.slides) ? deck.slides : [];
    const first = slides[0];
    if (!obj(first) || typeof first.objectId !== 'string') return null;
    const response = await this.get(
      `/presentations/${encodeURIComponent(fileId)}/pages/${encodeURIComponent(first.objectId)}/thumbnail`,
      {
        'thumbnailProperties.mimeType': 'PNG',
        'thumbnailProperties.thumbnailSize': 'MEDIUM',
      },
      base,
    );
    return typeof response.contentUrl === 'string' ? this.imageFromUrl(response.contentUrl) : null;
  }
  async firstSheetCells(fileId: string): Promise<{ tab: string; rows: string[][] } | null> {
    const base = 'https://sheets.googleapis.com/v4';
    const sheet = await this.get(
      `/spreadsheets/${encodeURIComponent(fileId)}`,
      { fields: 'sheets(properties(title,index))' },
      base,
    );
    const tabs = Array.isArray(sheet.sheets) ? sheet.sheets : [];
    const names = tabs.flatMap((x) =>
      obj(x) && obj(x.properties) && typeof x.properties.title === 'string'
        ? [{ title: x.properties.title, index: typeof x.properties.index === 'number' ? x.properties.index : 0 }]
        : [],
    );
    if (!names.length) return null;
    names.sort((a, b) => a.index - b.index);
    const tab = names[0]!.title.slice(0, 200);
    const range = `'${tab.replaceAll("'", "''")}'!A1:H12`;
    const values = await this.get(
      `/spreadsheets/${encodeURIComponent(fileId)}/values/${encodeURIComponent(range)}`,
      {
        valueRenderOption: 'FORMATTED_VALUE',
        majorDimension: 'ROWS',
      },
      base,
    );
    const input = Array.isArray(values.values) ? values.values : [];
    let total = 0;
    const rows = input.slice(0, 12).map((row) =>
      Array.isArray(row)
        ? row.slice(0, 8).map((cell) => {
            const value = String(cell ?? '')
              .replace(/[\u0000-\u001f\u007f]/g, ' ')
              .slice(0, 200);
            total += value.length;
            return value;
          })
        : [],
    );
    if (total > 5_000) throw new GoogleDriveError('too-large');
    return { tab, rows };
  }
  private async imageFromUrl(
    value: string,
  ): Promise<{ bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } | null> {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !(
        url.hostname === 'drive.google.com' ||
        url.hostname === 'docs.google.com' ||
        url.hostname === 'googleusercontent.com' ||
        url.hostname.endsWith('.googleusercontent.com')
      )
    )
      return null;
    const timeout = AbortSignal.timeout(10_000);
    const signal = this.opts.signal ? AbortSignal.any([this.opts.signal, timeout]) : timeout;
    const response = await this.opts.fetchImpl(url.toString(), {
      method: 'GET',
      redirect: 'error',
      headers: { authorization: `Bearer ${this.tokens.accessToken}` },
      signal,
    });
    if (!response.ok || response.redirected || !response.body) return null;
    const mime = response.headers.get('content-type')?.split(';')[0]?.toLowerCase();
    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') return null;
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const part = await reader.read();
        if (part.done) break;
        length += part.value.byteLength;
        if (length > 2 * 1024 * 1024) throw new GoogleDriveError('too-large');
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
    return { bytes: Buffer.concat(chunks, length), mimeType: mime };
  }
}
