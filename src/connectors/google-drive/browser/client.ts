/**
 * Google Drive through the account's signed-in Drive page (add-browser-session-sources D5, D5a, D7, D8, D14, D15). It
 * satisfies `GoogleDriveSourceClient`, so the connector, the mapper and the repository do not change. Main's Drive
 * calls outside acquisition use the same operations (`liveClient.ts`).
 *
 * The real web app (seen 2026-12-06) calls its own service on `drivefrontend-pa.clients6.google.com` with a session
 * header that the page computes. The Drive API v3 on `clients6.google.com` answers a GET with the same session headers
 * and the app's key: the file list, the shared drives, 1 file, and the change list with its start token. So the
 * client loads the app for the account, observes 1 call of the app to its service, and reads the Drive API v3 in the
 * page with those headers. The header values never leave the page.
 *
 * - Changes: the change list of the REST path, with its tokens and its removals. A change token of the earlier
 *   browser form (`browser:<time>`) answers `page-expired`, and the connector walks the corpus again.
 * - Doc export and file download: the API refuses a media read with the page's session ("unsafe for trusted domain"),
 *   and the download addresses redirect to another origin that the page cannot read. So these are browser downloads:
 *   the page goes to Google's own export address (`docs.google.com/<type>/d/<id>/export`) or download address
 *   (`drive.usercontent.google.com/download`) with the account's `authuser`, and `navigationBody.ts` reads the body of
 *   the attachment in memory and cancels the navigation. Chrome writes no file, and the page keeps the Drive app.
 *   A page instead of an attachment (a file whose owner turned off downloads answers 403, a file too large for
 *   Google's virus scan answers a warning page) is not read.
 * - Thumbnails: the file's `thumbnailLink` on `googleusercontent.com`, read in the page.
 * - Read only: every request is checked against `GOOGLE_DRIVE_READ_CALLS` or `GOOGLE_DRIVE_MEDIA_CALLS` before it
 *   starts. Each is a GET.
 * - A lost session throws `BrowserSignInNeededError`. A response of another form throws `BrowserNeedsUpdateError`.
 *   In a file list or a change list, 1 entry of another form is returned in the page's `bad` list, and the connector
 *   sets it aside (make-source-imports-resilient 7.3).
 */
import { z } from 'zod';
import type { Page } from '../../../shared/node/browser-session/attach';
import { noteAuthenticatedRead } from '../../../shared/node/authenticatedRead.js';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { readNavigationBody, type NavigationBody } from '../../../shared/node/browser-session/navigationBody';
import {
  fetchBytesInPage,
  InPageCallTimeoutError,
  type InPageBytes,
  type InPageResponse,
} from '../../../shared/node/browser-session/observe';
import { pacedRequest, type Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseItems, parseShape } from '../../../shared/node/browser-session/shape';
import { entryDigest } from '../../shared/itemGuard';
import {
  createWebAppSession,
  GOOGLE_ACCOUNT_CHIP,
  type WebAppBytes,
  type WebAppErrors,
} from '../../../shared/node/browser-session/webApp';
import {
  DRIVE_FILE_FIELDS,
  GoogleDriveError,
  parseDriveFile,
  type DriveChangePage,
  type DriveDrivePage,
  type DriveFile,
  type DriveFilePage,
  type DriveListFault,
  type GoogleDriveSourceClient,
  type GoogleDriveTextReads,
} from '../source-client';

export interface GoogleDriveReadCall {
  name: string;
  method: 'GET' | 'POST';
  /** `app`: the Drive web app's origin. `api`: the APIs origin that takes the app's session header. */
  origin: 'app' | 'api';
  path: RegExp;
  /** The query keys the call may carry. */
  query: readonly string[];
}

const LIST_QUERY = [
  'corpora',
  'driveId',
  'pageSize',
  'pageToken',
  'q',
  'fields',
  'supportsAllDrives',
  'includeItemsFromAllDrives',
] as const;

/** The only calls the Google Drive browser client makes. None of them changes a file. */
export const GOOGLE_DRIVE_READ_CALLS: readonly GoogleDriveReadCall[] = Object.freeze([
  // The web app page `/drive/u/<n>/my-drive`, and the account entry `/drive/my-drive?authuser=<address>`
  // (`/drive/u/?authuser=` answers 404).
  { name: 'gdrive.app', method: 'GET', origin: 'app', path: /^\/drive\/(u\/\d{1,2}\/)?my-drive$/, query: ['authuser'] },
  { name: 'gdrive.files', method: 'GET', origin: 'api', path: /^\/drive\/v3\/files$/, query: LIST_QUERY },
  {
    name: 'gdrive.drives',
    method: 'GET',
    origin: 'api',
    path: /^\/drive\/v3\/drives$/,
    query: ['pageSize', 'pageToken', 'fields'],
  },
  {
    name: 'gdrive.file',
    method: 'GET',
    origin: 'api',
    path: /^\/drive\/v3\/files\/[^/]+$/,
    query: ['fields', 'supportsAllDrives'],
  },
  {
    name: 'gdrive.startToken',
    method: 'GET',
    origin: 'api',
    path: /^\/drive\/v3\/changes\/startPageToken$/,
    query: ['supportsAllDrives', 'driveId'],
  },
  { name: 'gdrive.changes', method: 'GET', origin: 'api', path: /^\/drive\/v3\/changes$/, query: LIST_QUERY },
]);

/** `origin` is the APIs origin of a call that does not go to the app, as `webApp.ts` passes it. */
export function isGoogleDriveReadCall(method: string, pathWithQuery: string, origin?: string): boolean {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'http://drive.invalid');
  } catch {
    return false;
  }
  const target = origin === undefined ? 'app' : 'api';
  return GOOGLE_DRIVE_READ_CALLS.some(
    (call) =>
      call.method === method.toUpperCase() &&
      call.origin === target &&
      call.path.test(url.pathname) &&
      [...url.searchParams.keys()].every((key) => call.query.includes(key)),
  );
}

export function assertGoogleDriveReadCall(method: string, pathWithQuery: string, origin?: string): void {
  if (!isGoogleDriveReadCall(method, pathWithQuery, origin)) throw new Error('google-drive-call-not-allowed');
}

/** A browser download of a file's content: an export address of the Docs host, or the download host's address. */
export interface GoogleDriveMediaCall {
  name: string;
  /** `docs`: the Docs host (`docs.google.com`). `driveDownload`: the download host (`drive.usercontent.google.com`). */
  origin: 'docs' | 'driveDownload';
  path: RegExp;
  /** The query keys the address may carry, and the values that a key allows. */
  query: Readonly<Record<string, RegExp>>;
}

const AUTHUSER = /^[^\s/?#]{1,320}$/;

/** The only content reads of the Google Drive browser client: GETs by navigation. None of them changes a file. */
export const GOOGLE_DRIVE_MEDIA_CALLS: readonly GoogleDriveMediaCall[] = Object.freeze([
  {
    name: 'gdrive.exportDoc',
    origin: 'docs',
    path: /^\/document\/d\/[\w-]{1,200}\/export$/,
    query: { format: /^txt$/, authuser: AUTHUSER },
  },
  {
    name: 'gdrive.exportSheet',
    origin: 'docs',
    path: /^\/spreadsheets\/d\/[\w-]{1,200}\/export$/,
    query: { format: /^csv$/, authuser: AUTHUSER },
  },
  {
    name: 'gdrive.exportSlides',
    origin: 'docs',
    path: /^\/presentation\/d\/[\w-]{1,200}\/export\/txt$/,
    query: { authuser: AUTHUSER },
  },
  {
    name: 'gdrive.download',
    origin: 'driveDownload',
    path: /^\/download$/,
    query: { id: /^[\w-]{1,200}$/, export: /^download$/, authuser: AUTHUSER },
  },
]);

export function isGoogleDriveMediaCall(origin: GoogleDriveMediaCall['origin'], pathWithQuery: string): boolean {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'http://drive.invalid');
  } catch {
    return false;
  }
  return GOOGLE_DRIVE_MEDIA_CALLS.some(
    (call) =>
      call.origin === origin &&
      call.path.test(url.pathname) &&
      [...url.searchParams.entries()].every(([key, value]) => call.query[key]?.test(value) === true),
  );
}

/** The export address of a Google Workspace file in the format of the REST path, or null for another pair. */
function exportPath(fileMimeType: string, as: 'text/plain' | 'text/csv', fileId: string, account: string) {
  const id = encodeURIComponent(fileId);
  const authuser = new URLSearchParams({ authuser: account }).toString();
  if (fileMimeType === 'application/vnd.google-apps.document' && as === 'text/plain')
    return `/document/d/${id}/export?format=txt&${authuser}`;
  if (fileMimeType === 'application/vnd.google-apps.spreadsheet' && as === 'text/csv')
    return `/spreadsheets/d/${id}/export?format=csv&${authuser}`;
  if (fileMimeType === 'application/vnd.google-apps.presentation' && as === 'text/plain')
    return `/presentation/d/${id}/export/txt?${authuser}`;
  return null;
}

/** Up to the bound of a read, decoded as UTF-8 as the REST path decodes it (`api-client.ts`, `boundedText`). */
function decoded(answer: { bytes: Buffer; truncated: boolean }): { text: string; truncated: boolean } {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(answer.bytes);
  return { text: answer.truncated ? text.replace(/\uFFFD$/u, '') : text, truncated: answer.truncated };
}

/** The bytes of a file's content, up to a bound. */
export interface DriveMediaBytes {
  bytes: Buffer;
  /** The media type of the answer, lower case, without parameters. */
  type: string;
  truncated: boolean;
}

export interface GoogleDriveBrowserClientOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The account's address. The client opens that account's Drive through Google's `authuser`. */
  account: string;
  /** Kept for callers of the earlier time-based change tokens; the change list now has its own tokens. */
  now?: () => number;
  /** How long to wait for the web app's first data call. Default 30 s. */
  observeTimeoutMs?: number;
  /** The time limit of 1 call or thumbnail read in the page. Default `IN_PAGE_CALL_TIMEOUT_MS` (60 s). */
  callTimeoutMs?: number;
}

/** The Drive reads of the page: acquisition, and the file reads of Ask and the preview. */
export type GoogleDriveBrowserClient = GoogleDriveSourceClient &
  GoogleDriveTextReads & {
    /** The bytes of the file's thumbnail, or null when the file has none. */
    thumbnailBytes(fileId: string): Promise<WebAppBytes | null>;
    /** The stored file's bytes, up to `maxBytes`, by a browser download. */
    downloadBytes(fileId: string, maxBytes: number): Promise<DriveMediaBytes>;
  };

/** The session headers that an API read sends. The observed request's other headers are its own call's. */
const SESSION_HEADERS = new Set(['authorization', 'x-goog-authuser', 'x-server-token', 'x-goog-api-key']);
/** The query of the observed request that an API read does not send. Its `key` stays. */
const DROPPED_QUERY = Object.freeze({ alt: null, fields: null, $fields: null });

const filesShape = z.object({
  files: z.array(z.unknown()).max(1_000).optional(),
  nextPageToken: z.string().min(1).max(4_096).optional(),
  incompleteSearch: z.boolean().optional(),
});
/** 1 file entry of a list in its checked form; an entry that `parseDriveFile` refuses fails the check. */
const fileItem = z.unknown().transform((raw, ctx): DriveFile => {
  try {
    return parseDriveFile(raw);
  } catch (error) {
    if (!(error instanceof GoogleDriveError)) throw error;
    ctx.addIssue({ code: 'custom', message: 'file of another form' });
    return z.NEVER;
  }
});
/** The file id of a raw file entry or change, or null. */
function rawFileId(raw: unknown, field: 'id' | 'fileId'): string | null {
  const value = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>)[field] : undefined;
  return typeof value === 'string' && value.length > 0 && value.length <= 512 ? value : null;
}

/** The fields of a file entry that change between reads of the same file: an edit, a signed thumbnail address. */
const CHANGING_FILE_FIELDS: ReadonlySet<string> = new Set(['modifiedTime', 'version', 'size', 'thumbnailLink']);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const stableFile = (file: unknown): unknown =>
  isRecord(file) ? Object.fromEntries(Object.entries(file).filter(([k]) => !CHANGING_FILE_FIELDS.has(k))) : file;

/**
 * A digest of the stable fields of a file entry or a change with no id (review S5): the entry without the fields of its
 * file that change between reads. The same entry gives the same digest at each read, wherever its page and its place
 * are.
 */
export function driveEntryDigest(raw: unknown): string {
  return entryDigest(isRecord(raw) && isRecord(raw.file) ? { ...raw, file: stableFile(raw.file) } : stableFile(raw));
}

/** The entries of another form of a list: each by its id, or by the digest of its stable fields when it has none. */
function listFaults(bad: ReadonlyArray<{ index: number; key: string | null }>, raws: unknown): DriveListFault[] {
  const list = Array.isArray(raws) ? (raws as unknown[]) : [];
  return bad.map(({ index, key }) => key ?? { digest: driveEntryDigest(list[index]) });
}
const drivesShape = z.object({
  drives: z
    .array(z.object({ id: z.string().min(1), name: z.string().min(1) }))
    .max(1_000)
    .optional(),
  nextPageToken: z.string().min(1).max(4_096).optional(),
});
const startShape = z.object({ startPageToken: z.string().min(1).max(4_096) });
const changesShape = z.object({
  changes: z.array(z.unknown()).max(1_000).optional(),
  nextPageToken: z.string().min(1).max(4_096).optional(),
  newStartPageToken: z.string().min(1).max(4_096).optional(),
});
/**
 * 1 change of the change list in its checked form, or null for a shared drive's own change, which names no file. A
 * change with no file id, or whose file has another form, fails the check.
 */
const changeItem = z
  .object({
    changeType: z.string().optional(),
    fileId: z.string().min(1).optional(),
    removed: z.boolean().optional(),
    file: z.unknown().optional(),
  })
  .transform((change, ctx): DriveChangePage['changes'][number] | null => {
    if (change.changeType === 'drive') return null;
    if (!change.fileId) {
      ctx.addIssue({ code: 'custom', message: 'change with no file id' });
      return z.NEVER;
    }
    let file: DriveFile | undefined;
    if (change.file !== undefined) {
      const parsed = fileItem.safeParse(change.file);
      if (!parsed.success) {
        ctx.addIssue({ code: 'custom', message: 'file of another form' });
        return z.NEVER;
      }
      file = parsed.data;
    }
    return { fileId: change.fileId, removed: change.removed === true, ...(file ? { file } : {}) };
  });

const ERRORS: WebAppErrors = {
  throttled: (status) => new GoogleDriveError('rate-limited', status),
  unavailable: (status) => new GoogleDriveError('unavailable', status),
};

function validatedFiles(items: readonly unknown[], where: string): DriveFile[] {
  try {
    return items.map(parseDriveFile);
  } catch (error) {
    if (error instanceof GoogleDriveError) throw new BrowserNeedsUpdateError(where);
    throw error;
  }
}

export function createGoogleDriveBrowserClient(
  page: Page,
  o: GoogleDriveBrowserClientOptions,
): GoogleDriveBrowserClient {
  const api = o.origins.app.api;
  const service = o.origins.app.driveApi;
  const app = createWebAppSession(page, {
    origin: o.origins.app.drive,
    signInOrigin: o.origins.signIn,
    entry: `/drive/my-drive?authuser=${encodeURIComponent(o.account)}`,
    // A call of the app to its own Drive service (`drivefrontend-pa`), with the session header that the page computed.
    observe: {
      method: 'POST',
      urlIncludes: service ? `${new URL(service).host}/` : 'drivefrontend-pa.clients6.google.com/',
      withHeader: 'authorization',
    },
    account: { address: o.account, ...GOOGLE_ACCOUNT_CHIP },
    pacer: o.pacer,
    signal: o.signal,
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    ...(o.callTimeoutMs ? { callTimeoutMs: o.callTimeoutMs } : {}),
    assertCall(method, pathWithQuery, origin) {
      if (origin !== undefined && origin !== api) throw new Error('google-drive-call-not-allowed');
      assertGoogleDriveReadCall(method, pathWithQuery, origin);
    },
    where: 'gdrive.app',
  });

  /** A GET of the Drive API with the session headers of the app's own request. */
  async function read(path: string, query: Record<string, string>): Promise<InPageResponse> {
    if (!api) throw new BrowserNeedsUpdateError('gdrive.app');
    // The first account's page is `/drive/my-drive`, another's `/drive/u/<n>/my-drive`. The observed request carries
    // the account's own session headers; the account chip was checked when the page loaded.
    const opened = await app.open();
    const headers = Object.fromEntries(
      opened.observed.headerNames.filter((name) => !SESSION_HEADERS.has(name)).map((name) => [name, null]),
    );
    const response = await app.call(
      { origin: api, path, method: 'GET', query: { ...DROPPED_QUERY, ...query }, headers, dropBody: true },
      ERRORS,
    );
    if (response.status === 200) noteAuthenticatedRead();
    return response;
  }

  /** The reasons and the status word of a Drive API error answer, as the REST path reads them. */
  function errorFacts(response: InPageResponse): { reasons: string[]; status: string | null } {
    const error = (response.json as { error?: { errors?: unknown; status?: unknown } } | null | undefined)?.error;
    const reasons = Array.isArray(error?.errors)
      ? error.errors.flatMap((e) => {
          const reason = (e as { reason?: unknown } | null)?.reason;
          return typeof reason === 'string' ? [reason] : [];
        })
      : [];
    return { reasons, status: typeof error?.status === 'string' ? error.status : null };
  }

  /** A 4xx answer of a read. */
  function refused(response: InPageResponse, where: string, pageToken?: string): never {
    if (response.status === 404) throw new GoogleDriveError('not-found', 404);
    if (response.status === 403) {
      // A quota refusal is a rate limit, never lost access: the connector treats permission-denied on a removal change
      // as access lost (second review pass 2026-12-07, as api-client.ts does on the REST path).
      const { reasons, status } = errorFacts(response);
      if (
        reasons.includes('rateLimitExceeded') ||
        reasons.includes('userRateLimitExceeded') ||
        status === 'RESOURCE_EXHAUSTED'
      ) {
        o.pacer.throttled();
        throw new GoogleDriveError('rate-limited', 403);
      }
      throw new GoogleDriveError('permission-denied', 403);
    }
    if (response.status === 410) throw new GoogleDriveError('page-expired', 410);
    if (response.status === 400 && pageToken !== undefined) throw new GoogleDriveError('page-expired', 400);
    throw new BrowserNeedsUpdateError(where);
  }

  /** Where an export or a download may redirect: Google's Drive and Docs hosts and its content host. */
  function allowRedirect(url: URL): boolean {
    const own = [o.origins.app.docs, o.origins.app.driveDownload, o.origins.app.drive];
    if (own.some((origin) => origin === url.origin)) return true;
    return url.protocol === 'https:' && /(^|\.)googleusercontent\.com$/.test(url.hostname) && url.port === '';
  }

  /**
   * A browser download of `pathWithQuery` on the media origin, in the account's page: the body of the attachment, read
   * in memory up to `maxBytes`. The account's app page is loaded and checked first.
   */
  async function media(
    origin: GoogleDriveMediaCall['origin'],
    pathWithQuery: string,
    maxBytes: number,
  ): Promise<DriveMediaBytes> {
    const base = o.origins.app[origin];
    if (!base) throw new BrowserNeedsUpdateError('gdrive.media');
    if (!isGoogleDriveMediaCall(origin, pathWithQuery)) throw new Error('google-drive-call-not-allowed');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error('invalid-drive-read-bound');
    await app.open();
    o.signal.throwIfAborted();
    using _request = await pacedRequest(o.pacer, o.signal);
    let answer: NavigationBody;
    try {
      answer = await readNavigationBody(page, `${base}${pathWithQuery}`, { maxBytes, signal: o.signal, allowRedirect });
    } catch (error) {
      if (o.signal.aborted) throw error;
      throw new GoogleDriveError('unavailable');
    }
    if (answer.kind === 'redirect') {
      // Google sends a signed-out visitor to its sign-in page.
      if (answer.to.origin === new URL(o.origins.signIn).origin) throw new BrowserSignInNeededError();
      throw new GoogleDriveError('unavailable');
    }
    if (answer.status === 200 && answer.attachment) {
      o.pacer.succeeded();
      return { bytes: answer.bytes, type: answer.type, truncated: answer.truncated };
    }
    if (answer.status === 401) throw new BrowserSignInNeededError();
    if (answer.status === 403) throw new GoogleDriveError('permission-denied', 403);
    if (answer.status === 404) throw new GoogleDriveError('not-found', 404);
    if (answer.status === 429) {
      o.pacer.throttled();
      throw new GoogleDriveError('rate-limited', 429);
    }
    // A page instead of the file, such as Google's warning that it cannot scan a large file, or a server failure.
    throw new GoogleDriveError('unavailable', answer.status);
  }

  function downloadBytes(fileId: string, maxBytes: number): Promise<DriveMediaBytes> {
    const query = new URLSearchParams({ id: fileId, export: 'download', authuser: o.account });
    return media('driveDownload', `/download?${query.toString()}`, maxBytes);
  }

  async function getFile(fileId: string, fields = DRIVE_FILE_FIELDS): Promise<DriveFile> {
    const response = await read(`/drive/v3/files/${encodeURIComponent(fileId)}`, { supportsAllDrives: 'true', fields });
    if (response.status !== 200) refused(response, 'gdrive.file');
    const [parsed] = validatedFiles([response.json], 'gdrive.file');
    if (!parsed || parsed.id !== fileId) throw new BrowserNeedsUpdateError('gdrive.file');
    return parsed;
  }

  return {
    async listFiles(options): Promise<DriveFilePage> {
      const pageSize = options.pageSize ?? 100;
      if (
        !Number.isSafeInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 1000 ||
        (options.corpus === 'drive' && !options.driveId)
      )
        throw new Error('invalid-drive-list-request');
      const response = await read('/drive/v3/files', {
        corpora: options.corpus,
        pageSize: String(pageSize),
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        fields: `nextPageToken,incompleteSearch,files(${DRIVE_FILE_FIELDS})`,
        ...(options.driveId ? { driveId: options.driveId } : {}),
        ...(options.pageToken ? { pageToken: options.pageToken } : {}),
        ...(options.q ? { q: options.q } : {}),
      });
      if (response.status !== 200) refused(response, 'gdrive.files', options.pageToken);
      // The frame of the list first, then each file on its own: 1 file of another form is returned in `bad` with its
      // id, and the connector sets it aside (make-source-imports-resilient 7.3).
      const {
        frame: list,
        items: files,
        bad,
      } = parseItems(
        { frame: filesShape, items: (frame) => frame.files ?? [], item: fileItem, key: (raw) => rawFileId(raw, 'id') },
        response.json,
        'gdrive.files',
      );
      return {
        files,
        nextPageToken: list.nextPageToken ?? null,
        incompleteSearch: list.incompleteSearch === true,
        ...(bad.length > 0 ? { bad: listFaults(bad, list.files) } : {}),
      };
    },
    async listDrives(pageToken?: string): Promise<DriveDrivePage> {
      const response = await read('/drive/v3/drives', {
        pageSize: '100',
        fields: 'nextPageToken,drives(id,name)',
        ...(pageToken ? { pageToken } : {}),
      });
      if (response.status !== 200) refused(response, 'gdrive.drives', pageToken);
      const list = parseShape(drivesShape, response.json, 'gdrive.drives');
      return { drives: list.drives ?? [], nextPageToken: list.nextPageToken ?? null };
    },
    async startPageToken(driveId?: string): Promise<string> {
      const response = await read('/drive/v3/changes/startPageToken', {
        supportsAllDrives: 'true',
        ...(driveId ? { driveId } : {}),
      });
      if (response.status !== 200) refused(response, 'gdrive.startToken');
      return parseShape(startShape, response.json, 'gdrive.startToken').startPageToken;
    },
    async listChanges(pageToken: string, driveId?: string): Promise<DriveChangePage> {
      // A change token of the earlier browser form is a time, not a change point: the connector walks again.
      if (!/^\d{1,20}$/.test(pageToken)) throw new GoogleDriveError('page-expired', 410);
      const response = await read('/drive/v3/changes', {
        pageToken,
        pageSize: '100',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        fields: `nextPageToken,newStartPageToken,changes(changeType,fileId,removed,file(${DRIVE_FILE_FIELDS}))`,
        ...(driveId ? { driveId } : {}),
      });
      if (response.status !== 200) refused(response, 'gdrive.changes', pageToken);
      // Each change on its own (make-source-imports-resilient 7.3): a change with no file id, or whose file has another
      // form, is returned in `bad`, and the connector sets it aside.
      const {
        frame: list,
        items,
        bad,
      } = parseItems(
        {
          frame: changesShape,
          items: (frame) => frame.changes ?? [],
          item: changeItem,
          key: (raw) => rawFileId(raw, 'fileId'),
        },
        response.json,
        'gdrive.changes',
      );
      return {
        // A shared drive's own change names no file: nothing to read, and it must not stop the page.
        changes: items.filter((change) => change !== null),
        nextPageToken: list.nextPageToken ?? null,
        newStartPageToken: list.newStartPageToken ?? null,
        ...(bad.length > 0 ? { bad: listFaults(bad, list.changes) } : {}),
      };
    },
    getFile: (fileId: string) => getFile(fileId),
    async exportText(fileId, mimeType, maxBytes) {
      // The export address depends on the file's type, which the REST export does not need.
      const file = await getFile(fileId, 'id,name,mimeType');
      const path = exportPath(file.mimeType, mimeType, fileId, o.account);
      if (path === null) throw new GoogleDriveError('unavailable');
      return decoded(await media('docs', path, maxBytes));
    },
    downloadText: async (fileId, maxBytes) => decoded(await downloadBytes(fileId, maxBytes)),
    downloadBytes,
    async thumbnailBytes(fileId) {
      const file = await getFile(fileId, 'id,name,mimeType,thumbnailLink');
      const link = file.thumbnailLink;
      if (!link) return null;
      let url: URL;
      try {
        url = new URL(link);
      } catch {
        throw new BrowserNeedsUpdateError('gdrive.thumbnail');
      }
      // Only Google's image host or the provider's own app hosts, and only a GET.
      const own = Object.values(o.origins.app).some((origin) => origin === url.origin);
      if (!own && (url.protocol !== 'https:' || !/(^|\.)googleusercontent\.com$/.test(url.hostname)))
        throw new BrowserNeedsUpdateError('gdrive.thumbnail');
      o.signal.throwIfAborted();
      using _request = await pacedRequest(o.pacer, o.signal);
      let answer: InPageBytes | null;
      try {
        answer = await fetchBytesInPage(page, url.href, {
          signal: o.signal,
          ...(o.callTimeoutMs ? { timeoutMs: o.callTimeoutMs } : {}),
        });
      } catch (error) {
        // A read with no answer in time is a passing failure, as a failed read.
        if (error instanceof InPageCallTimeoutError) throw new GoogleDriveError('unavailable');
        throw error;
      }
      if (answer === null) throw new GoogleDriveError('unavailable');
      if (answer.status === 404) return null;
      if (answer.status === 429) {
        o.pacer.throttled();
        throw new GoogleDriveError('rate-limited', answer.status);
      }
      if (answer.status === 403) throw new GoogleDriveError('permission-denied', answer.status);
      if (answer.status !== 200) throw new GoogleDriveError('unavailable', answer.status);
      o.pacer.succeeded();
      return { status: 200, type: answer.type, bytes: answer.bytes };
    },
  };
}
