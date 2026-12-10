/**
 * The fixture Google Drive web app (add-browser-session-sources D10, tasks 6.3 and 6.5), on the fixture page server's
 * `drive.google.localhost` host. The frame (account selection, app page, session header) is `createGoogleAppFixture`
 * in its `session` form, which reproduces the real app as seen on 2026-12-06:
 *
 * - `GET /drive/my-drive?authuser=<address>` opens the account's app page `/drive/u/<n>/my-drive`.
 * - The app page calls its own Drive service (`driveApi`, the real `drivefrontend-pa.clients6.google.com`) with a
 *   session header that only the page knows, `x-goog-authuser: <n>` and the app's `key`.
 * - The APIs host (`api`, the real `clients6.google.com`) answers the Drive API v3 reads under `/drive/v3/` only with
 *   that session header: the file list (`corpora`, `driveId`, `q`, `pageSize`, `pageToken`), the shared drives, 1 file,
 *   and the change list with its start token. The query understands `trashed = false`, `modifiedTime > '<time>'` and
 *   `fullText contains '<word>'`, joined by `and`.
 * - A file's `thumbnailLink` is `GET /drive/u/<n>/thumbnail?id=<id>` on the app host.
 *
 * The real API refuses a media read (export, download) with the page's session, so the fixture's API has none. The
 * content comes from browser downloads, as on the real site (seen 2026-12-06):
 *
 * - The Docs host (`docs`, the real `docs.google.com`): `GET /document/d/<id>/export?format=txt&authuser=<address>`
 *   (Sheets `/spreadsheets/d/<id>/export?format=csv`, Slides `/presentation/d/<id>/export/txt`) redirects to the
 *   account's `/<type>/u/<n>/d/<id>/export…`, which answers the text with `content-disposition: attachment`. The real
 *   site redirects once more to a `googleusercontent.com` host. A file whose owner turned off downloads answers 403
 *   with a page.
 * - The download host (`driveDownload`, the real `drive.usercontent.google.com`):
 *   `GET /download?id=<id>&export=download&authuser=<address>` answers the bytes as an attachment, or, for a file too
 *   large for Google's virus scan, a warning page with status 200 and no attachment.
 * - An `authuser` that is not signed in redirects to the sign-in host.
 *
 * No call changes a file.
 *
 * The fault hooks of the item resilience suite (make-source-imports-resilient 7.1): a file with an empty name (`put`
 * with `name: ''`), a file entry of another form and a file whose read answers 503 for ever (`setFileFault`), a change
 * with no file id (`addChangeWithoutFileId`), a shared drive whose lists answer 403 (`setDriveFault`), a file list of
 * another form (`setMalformed`), and the heal switch (`heal`). `setStartPosition` lets the first walk's change list
 * give the changes that were logged before it.
 */
import type { FixtureReply, FixtureRoute } from '../../../../shared/node/browser-session/testing/fixturePageServer';
import {
  createGoogleAppFixture,
  fixtureJson,
  type GoogleAppFixture,
  type GoogleFixtureAccount,
} from '../../../../shared/node/browser-session/testing/googleAppFixture';

export interface DriveWebFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  driveId?: string;
  trashed?: boolean;
  ownedByMe?: boolean;
  owners?: Array<{ displayName?: string; emailAddress?: string }>;
  parents?: string[];
  version?: string;
  size?: string;
  webViewLink?: string;
  /** The text of a Google Doc (export) or of a stored text file (download). */
  text?: string;
  /** The CSV export of a Google Sheet's first tab. */
  csv?: string;
  /** A thumbnail image. */
  thumbnail?: { type: string; bytes: Buffer };
  /** The stored bytes of a file that is not text (download). */
  bytes?: Buffer;
  /** The owner turned off downloads: export and download answer 403. */
  downloadRestricted?: boolean;
  /** The file is too large for Google's virus scan: the download answers a warning page. */
  scanWarning?: boolean;
}

/**
 * `files`: a file list of another form (its `files` field is not a list). `file`: a file read of another form.
 * `file-quota`: a file read answers 403 with a quota reason, as Drive does under its per-user rate limit.
 */
export type DriveWebMalformed = 'files' | 'file' | 'file-quota' | null;

/**
 * A fault of 1 file (make-source-imports-resilient 7.1). `list-form`: the file's entry in a file list or a change, and
 * its read by id, have another form (its `mimeType` is a number). `read-503`: a read of the file answers 503 for ever.
 * `no-id`: the file's entry in a file list has no id.
 */
export type DriveWebFileFault = 'list-form' | 'read-503' | 'no-id';

/**
 * A fault of 1 shared drive. `denied`: its file list, change list and start token answer 403 with a reason that is not
 * a quota. `quota`: they answer 403 with a quota reason. `unavailable`: they answer 503 for ever.
 */
export type DriveWebDriveFault = 'denied' | 'quota' | 'unavailable';

export interface DriveWebFixture extends GoogleAppFixture {
  put(account: string, file: DriveWebFile): void;
  /** The file disappears from every list and read; the change list reports it removed. */
  drop(account: string, id: string): void;
  setDrives(account: string, drives: ReadonlyArray<{ id: string; name: string }>): void;
  /** The answers of `kind` have another form; for `files`, from the list page `fromPage` (0 first) on. */
  setMalformed(kind: DriveWebMalformed, o?: { fromPage?: number }): void;
  setPageSize(size: number): void;
  /** Gives the file `id` a fault, or removes its fault (null). */
  setFileFault(id: string, fault: DriveWebFileFault | null): void;
  /** Gives the shared drive `driveId` a fault, or removes its fault (null). */
  setDriveFault(driveId: string, fault: DriveWebDriveFault | null): void;
  /** Adds a change with no file id to the change log of `account`. */
  addChangeWithoutFileId(account: string): void;
  /**
   * The start token answers `position` (1: the start of the change log), so that the change list gives the changes
   * that were logged before the first walk; null answers the end of the log, as Drive does.
   */
  setStartPosition(position: number | null): void;
  /** Removes every file and drive fault: Drive gives each file and shared drive in its normal form again. */
  heal(): void;
}

/** The default files of an account: 1 Google Doc and 1 PDF that name the account. */
function defaultFiles(account: string): DriveWebFile[] {
  const local = account.split('@')[0] ?? 'user';
  return [
    {
      id: `doc-${local}`,
      name: `Plan of ${local}`,
      mimeType: 'application/vnd.google-apps.document',
      modifiedTime: '2026-11-30T10:00:00.000Z',
      ownedByMe: true,
      owners: [{ displayName: local, emailAddress: account }],
      version: '3',
      webViewLink: `https://docs.google.com/document/d/doc-${local}/edit`,
      text: `The plan of ${local}: ship the browser session.`,
    },
    {
      id: `pdf-${local}`,
      name: `Report of ${local}.pdf`,
      mimeType: 'application/pdf',
      modifiedTime: '2026-11-29T10:00:00.000Z',
      ownedByMe: true,
      size: '2048',
      version: '1',
      webViewLink: `https://drive.google.com/file/d/pdf-${local}/view`,
    },
  ];
}

/** The file's API form: the stored contents stay out of it. */
function view(file: DriveWebFile): Record<string, unknown> {
  const {
    text: _text,
    csv: _csv,
    thumbnail: _thumbnail,
    driveId: _driveId,
    bytes: _bytes,
    downloadRestricted: _restricted,
    scanWarning: _scanWarning,
    ...rest
  } = file;
  return rest;
}

const GOOGLE_TYPE = 'application/vnd.google-apps.';
const htmlPage = (status: number, title: string): FixtureReply => ({
  status,
  type: 'text/html; charset=utf-8',
  body: `<!doctype html><title>${title}</title><p>${title}</p>`,
});
const attachment = (type: string, body: string | Buffer): FixtureReply => ({
  type,
  headers: { 'content-disposition': 'attachment; filename="file"' },
  body,
});

/** The export of each Google type: the path's type segment, the format and the stored content. */
const EXPORTS: Readonly<Record<string, { mimeType: string; format: string | null; type: string }>> = {
  document: { mimeType: `${GOOGLE_TYPE}document`, format: 'txt', type: 'text/plain' },
  spreadsheets: { mimeType: `${GOOGLE_TYPE}spreadsheet`, format: 'csv', type: 'text/csv' },
  presentation: { mimeType: `${GOOGLE_TYPE}presentation`, format: null, type: 'text/plain' },
};

/** Whether the file matches one clause of a query, or null for a clause the fixture does not know. */
function clause(file: DriveWebFile, term: string): boolean | null {
  if (term === 'trashed = false') return file.trashed !== true;
  const modified = /^modifiedTime > '([^']+)'$/.exec(term);
  if (modified) return Date.parse(file.modifiedTime) > Date.parse(modified[1]!);
  const contains = /^fullText contains '(.+)'$/.exec(term);
  if (contains) {
    const word = contains[1]!.replace(/\\(.)/g, '$1').replace(/^"|"$/g, '').toLowerCase();
    return `${file.name} ${file.text ?? ''}`.toLowerCase().includes(word);
  }
  return null;
}

export function createDriveWebFixture(o: {
  accounts: () => readonly GoogleFixtureAccount[];
  files?: (account: string) => DriveWebFile[];
}): DriveWebFixture {
  const stores = new Map<
    string,
    { files: Map<string, DriveWebFile>; drives: ReadonlyArray<{ id: string; name: string }> }
  >();
  let malformed: DriveWebMalformed = null;
  let malformedFrom = 0;
  let pageSize = 100;
  const fileFaults = new Map<string, DriveWebFileFault>();
  const driveFaults = new Map<string, DriveWebDriveFault>();
  let startPosition: number | null = null;

  /** A file's API form in a list or a change, with its fault. */
  const listed = (file: DriveWebFile): Record<string, unknown> => {
    const fault = fileFaults.get(file.id);
    if (fault === 'list-form') return { ...view(file), mimeType: 7 };
    if (fault !== 'no-id') return view(file);
    const { id: _id, ...rest } = view(file);
    return rest;
  };

  /** The answer of a read of the shared drive `driveId` that has a fault, or undefined. */
  const driveFault = (driveId: string | null): FixtureReply | undefined => {
    const fault = driveId === null ? undefined : driveFaults.get(driveId);
    if (fault === 'denied')
      return fixtureJson({ error: { code: 403, errors: [{ domain: 'global', reason: 'forbidden' }] } }, 403);
    if (fault === 'quota')
      return fixtureJson(
        { error: { code: 403, errors: [{ domain: 'usageLimits', reason: 'userRateLimitExceeded' }] } },
        403,
      );
    if (fault === 'unavailable') return { status: 503, body: 'unavailable' };
    return undefined;
  };

  const store = (account: string) => {
    const key = account.toLowerCase();
    let found = stores.get(key);
    if (!found) {
      found = { files: new Map((o.files ?? defaultFiles)(key).map((f) => [f.id, f])), drives: [] };
      stores.set(key, found);
    }
    return found;
  };

  /** The change log of each account: a put adds the file, a drop a removal. A token is a position in it. */
  const logs = new Map<string, Array<{ fileId: string | null; removed: boolean }>>();
  const log = (account: string) => {
    const key = account.toLowerCase();
    let found = logs.get(key);
    if (!found) logs.set(key, (found = []));
    return found;
  };

  function files(account: string, request: URLSearchParams): FixtureReply {
    const q = request.get('q') ?? '';
    const terms = q ? q.split(/ and (?=(?:[^']*'[^']*')*[^']*$)/) : [];
    const driveId = request.get('corpora') === 'drive' ? (request.get('driveId') ?? undefined) : undefined;
    const faulted = driveFault(driveId ?? null);
    if (faulted) return faulted;
    const matching: DriveWebFile[] = [];
    for (const file of store(account).files.values()) {
      if (file.driveId !== driveId) continue;
      let ok = true;
      for (const term of terms) {
        const result = clause(file, term.trim());
        if (result === null) return fixtureJson({ error: { code: 400, message: 'Invalid query' } }, 400);
        if (!result) ok = false;
      }
      if (ok) matching.push(file);
    }
    matching.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const size = Math.min(Number(request.get('pageSize') ?? pageSize) || pageSize, pageSize);
    const start = request.has('pageToken') ? Number(request.get('pageToken')) : 0;
    if (!Number.isSafeInteger(start) || start < 0 || start > matching.length)
      return fixtureJson({ error: { code: 400 } }, 400);
    if (malformed === 'files' && Math.floor(start / size) >= malformedFrom) return fixtureJson({ files: { id: 7 } });
    const next = start + size < matching.length ? String(start + size) : undefined;
    return fixtureJson({
      files: matching.slice(start, start + size).map(listed),
      ...(next ? { nextPageToken: next } : {}),
      incompleteSearch: false,
    });
  }

  /** The thumbnail address of a file that has a thumbnail: the app host's thumbnail read for the account. */
  const withThumbnail = (file: DriveWebFile, context: { index: number; host: string }) =>
    file.thumbnail
      ? {
          ...view(file),
          thumbnailLink: `http://${context.host.replace(/^[^.]+\./, 'drive.')}/drive/u/${context.index}/thumbnail?id=${encodeURIComponent(file.id)}`,
        }
      : view(file);

  const frame = createGoogleAppFixture({
    app: 'drive',
    title: 'Google Drive',
    base: '/drive',
    landing: 'my-drive',
    entryPaths: ['/drive/my-drive'],
    accounts: o.accounts,
    first: { kind: 'files', body: {} },
    data: () => fixtureJson({ error: 'not found' }, 404),
    session: {
      observedApp: 'driveApi',
      observedPath: '/v1/items:list?key=fixture-key',
      apiPrefix: '/drive/v3/',
      api(account, path, query, context) {
        const email = account.email;
        if (path === '/drive/v3/files') return files(email, query);
        if (path === '/drive/v3/drives') return fixtureJson({ drives: store(email).drives });
        if (path === '/drive/v3/changes/startPageToken')
          return (
            driveFault(query.get('driveId')) ??
            fixtureJson({ startPageToken: String(startPosition ?? log(email).length + 1) })
          );
        if (path === '/drive/v3/changes') {
          const faulted = driveFault(query.get('driveId'));
          if (faulted) return faulted;
          const at = Number(query.get('pageToken'));
          if (!Number.isSafeInteger(at) || at < 1 || at > log(email).length + 1)
            return fixtureJson({ error: { code: 400 } }, 400);
          const changes = log(email)
            .slice(at - 1)
            .map((change) => {
              // A change with no file id (make-source-imports-resilient 7.1).
              if (change.fileId === null) return { changeType: 'file', removed: false };
              const file = store(email).files.get(change.fileId);
              return change.removed || !file
                ? { fileId: change.fileId, removed: true }
                : { fileId: change.fileId, removed: false, file: listed(file) };
            });
          return fixtureJson({ changes, newStartPageToken: String(log(email).length + 1) });
        }
        const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
        if (one) {
          if (malformed === 'file') return fixtureJson({ id: 'x' });
          if (malformed === 'file-quota')
            return fixtureJson(
              { error: { code: 403, errors: [{ domain: 'usageLimits', reason: 'userRateLimitExceeded' }] } },
              403,
            );
          const fault = fileFaults.get(decodeURIComponent(one[1]!));
          if (fault === 'read-503') return { status: 503, body: 'unavailable' };
          const found = store(email).files.get(decodeURIComponent(one[1]!));
          if (!found) return fixtureJson({ error: { code: 404 } }, 404);
          // A file of another form has that form in its read by id too.
          const answer = withThumbnail(found, context);
          return fixtureJson(fault === 'list-form' ? { ...answer, mimeType: 7 } : answer);
        }
        return fixtureJson({ error: { code: 404 } }, 404);
      },
    },
    get: (account, path, query) => {
      const found = store(account.email).files.get(query.get('id') ?? '');
      if (!found) return { status: 404, body: '' };
      if (path === 'thumbnail')
        return found.thumbnail
          ? { type: found.thumbnail.type, body: found.thumbnail.bytes }
          : { status: 404, body: '' };
      return undefined;
    },
  });

  const mediaCalls: string[] = [];
  /** The signed-in account of an `authuser` value (an address or a number), or null. */
  const accountOf = (value: string | null) => {
    const list = o.accounts();
    const wanted = value?.trim().toLowerCase();
    const index =
      wanted === undefined
        ? 0
        : /^\d{1,2}$/.test(wanted)
          ? Number(wanted)
          : list.findIndex((a) => a.email.toLowerCase() === wanted);
    const account = index >= 0 ? list[index] : undefined;
    return account ? { index, account } : null;
  };

  /** The browser downloads of the Docs host and the download host. */
  const mediaRoute = ({
    provider,
    app,
    method,
    path,
    headers,
  }: Parameters<FixtureRoute>[0]): FixtureReply | undefined => {
    if (provider !== 'google' || (app !== 'docs' && app !== 'driveDownload')) return undefined;
    const url = new URL(path, 'http://fixture.invalid');
    mediaCalls.push(`${method} ${url.pathname}`);
    if (method !== 'GET') return htmlPage(405, 'Method not allowed');
    const host = String(headers.host ?? '');
    const toSignIn: FixtureReply = {
      status: 302,
      headers: { location: `http://${host.replace(/^[^.]+\./, 'signin.')}/signin` },
      body: '',
    };
    if (app === 'driveDownload') {
      if (url.pathname !== '/download' || url.searchParams.get('export') !== 'download')
        return htmlPage(404, 'Not found');
      const who = accountOf(url.searchParams.get('authuser'));
      if (!who) return toSignIn;
      const file = store(who.account.email).files.get(url.searchParams.get('id') ?? '');
      if (!file || file.trashed) return htmlPage(404, 'Not found');
      if (file.downloadRestricted || file.mimeType.startsWith(GOOGLE_TYPE)) return htmlPage(403, 'Access denied');
      if (file.scanWarning) return htmlPage(200, 'Google Drive can not scan this file for viruses');
      return attachment(file.mimeType, file.bytes ?? file.text ?? '');
    }
    // The Docs host: the export address redirects to the account's own address, which answers the attachment.
    const entry = /^\/(document|spreadsheets|presentation)\/d\/([^/]+)\/export(\/txt)?$/.exec(url.pathname);
    if (entry) {
      const who = accountOf(url.searchParams.get('authuser'));
      if (!who) return toSignIn;
      const rest = new URLSearchParams(url.searchParams);
      rest.delete('authuser');
      const query = rest.toString();
      const location = `/${entry[1]}/u/${who.index}/d/${entry[2]}/export${entry[3] ?? ''}${query ? `?${query}` : ''}`;
      return { status: 302, headers: { location }, body: '' };
    }
    const at = /^\/(document|spreadsheets|presentation)\/u\/(\d{1,2})\/d\/([^/]+)\/export(\/txt)?$/.exec(url.pathname);
    if (!at) return htmlPage(404, 'Not found');
    const account = o.accounts()[Number(at[2])];
    if (!account) return toSignIn;
    const kind = EXPORTS[at[1]!]!;
    const valid =
      kind.format === null ? at[4] === '/txt' : at[4] === undefined && url.searchParams.get('format') === kind.format;
    if (!valid) return htmlPage(400, 'Bad request');
    const file = store(account.email).files.get(decodeURIComponent(at[3]!));
    if (!file || file.trashed || file.mimeType !== kind.mimeType) return htmlPage(404, 'Not found');
    if (file.downloadRestricted) return htmlPage(403, 'Access denied');
    // The real text export starts with a byte order mark.
    const content = kind.format === 'csv' ? (file.csv ?? '') : `\uFEFF${file.text ?? ''}`;
    return attachment(`${kind.type}; charset=utf-8`, content);
  };

  return {
    ...frame,
    route: async (request) => mediaRoute(request) ?? frame.route(request),
    calls: () => [...frame.calls(), ...mediaCalls],
    put: (account, file) => {
      store(account).files.set(file.id, structuredClone(file));
      log(account).push({ fileId: file.id, removed: false });
    },
    drop: (account, id) => {
      store(account).files.delete(id);
      log(account).push({ fileId: id, removed: true });
    },
    setDrives: (account, drives) => void (store(account).drives = [...drives]),
    setMalformed: (kind, opts = {}) => {
      malformed = kind;
      malformedFrom = opts.fromPage ?? 0;
    },
    setPageSize: (size) => void (pageSize = size),
    setFileFault: (id, fault) => void (fault === null ? fileFaults.delete(id) : fileFaults.set(id, fault)),
    setDriveFault: (driveId, fault) =>
      void (fault === null ? driveFaults.delete(driveId) : driveFaults.set(driveId, fault)),
    addChangeWithoutFileId: (account) => void log(account).push({ fileId: null, removed: false }),
    setStartPosition: (position) => void (startPosition = position),
    heal: () => {
      fileFaults.clear();
      driveFaults.clear();
    },
  };
}
