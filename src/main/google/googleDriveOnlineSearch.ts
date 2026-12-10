/** Bounded online full-text lookup. No file body, snippet or token crosses IPC. */
import type { Db } from '../../db/index';
import { googleDriveAccounts } from '../../db/google/googleDriveAccounts';
import { ownAddressSet } from '../../db/searchPlace';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { onlineGoogleDriveRecordId } from '../../db/source/sourceRecords';
import type { DriveFile } from '../../connectors/google-drive/source-client';
import type { GoogleDriveLiveClientFactory } from './googleDriveLiveClient';
import { mapDriveFile } from '../../connectors/google-drive/source-mapper';
import type { DriveOnlineSearchResult, DriveOnlineHit } from '../../shared/web/googleDriveSearch';

export function driveQuery(input: string): string {
  const term = input.trim();
  if ([...term].length < 2 || term.length > 256 || /[\u0000-\u001f\u007f]/.test(term))
    throw new Error('invalid-drive-query');
  // A balanced pair of double quotes (straight or typographic) is one exact phrase for Google (REV-31), paired left to
  // right like the local query (src/db/rag/query.ts parseQuery); an odd last quote stays part of its word.
  const parts = term.split(/["“”]/u);
  const unpaired = parts.length % 2 === 0;
  const phrases: string[] = [],
    outside: string[] = [];
  parts.forEach((part, i) => {
    if (i % 2 === 1 && !(unpaired && i === parts.length - 1)) {
      const phrase = part.split(/\s+/).filter(Boolean).join(' ');
      if (phrase) phrases.push(phrase);
    } else if (unpaired && i === parts.length - 1) outside[outside.length - 1] += `"${part}`;
    else outside.push(part);
  });
  const words = outside.join(' ').split(/\s+/).filter(Boolean);
  const clauses = [...phrases.map((phrase) => `"${phrase}"`), ...words];
  if (!clauses.length || clauses.length > 8) throw new Error('invalid-drive-query');
  return `${clauses.map((clause) => `fullText contains '${clause.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`).join(' and ')} and trashed = false`;
}

export async function searchGoogleDriveOnline(
  db: Db,
  query: string,
  makeClient: GoogleDriveLiveClientFactory,
  signal: AbortSignal,
): Promise<DriveOnlineSearchResult> {
  const q = driveQuery(query);
  const accounts = googleDriveAccounts(db).filter((a) => getSourceConnection(db, a.id).enabled === 1);
  if (!accounts.length) return { status: 'not-connected', hits: [] };
  const hits: DriveOnlineHit[] = [],
    seen = new Set<string>();
  // The user is never listed among a file's owners (search-ask-together).
  const own = new Set([...ownAddressSet(db), ...accounts.map((a) => a.account_key.toLowerCase())]);
  let failures = 0,
    partial = false,
    totalRequests = 0;
  // The provider can expose hundreds of shared drives. Bound both the number of
  // sequential requests and elapsed time; the returned status tells the UI when
  // some corpora were not checked.
  const MAX_REQUESTS_PER_ACCOUNT = 24,
    MAX_REQUESTS_TOTAL = 64,
    MAX_DRIVES_PER_ACCOUNT = 20;
  const deadline = new AbortController();
  const onAbort = () => deadline.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => deadline.abort(), 12_000);
  try {
    for (const account of accounts) {
      signal.throwIfAborted();
      if (deadline.signal.aborted || totalRequests >= MAX_REQUESTS_TOTAL) {
        partial = true;
        break;
      }
      let accountRequests = 0;
      const takeRequest = () => {
        if (
          deadline.signal.aborted ||
          accountRequests >= MAX_REQUESTS_PER_ACCOUNT ||
          totalRequests >= MAX_REQUESTS_TOTAL
        ) {
          partial = true;
          return false;
        }
        accountRequests++;
        totalRequests++;
        return true;
      };
      const generation = getSourceConnection(db, account.id).generation;
      const current = () => {
        const c = getSourceConnection(db, account.id);
        return c.enabled === 1 && c.generation === generation && c.phase === 'idle';
      };
      const firstHit = hits.length;
      try {
        const client = makeClient(account.account_key, deadline.signal);
        let corpusSucceeded = false;
        const scan = async (driveId?: string): Promise<void> => {
          let pageToken: string | undefined;
          try {
            for (let pageNumber = 0; pageNumber < 2; pageNumber++) {
              if (!takeRequest()) break;
              const page = await client.listFiles({
                corpus: driveId ? 'drive' : 'user',
                ...(driveId ? { driveId } : {}),
                q,
                pageSize: 100,
                ...(pageToken ? { pageToken } : {}),
              });
              if (!current()) throw new Error('drive-account-changed');
              if (page.incompleteSearch) partial = true;
              for (const file of page.files) {
                if (file.trashed || file.mimeType === 'application/vnd.google-apps.folder') continue;
                const key = `${account.id}\u0000${file.id}`;
                if (seen.has(key)) continue;
                seen.add(key);
                hits.push(hit(db, account.id, file, own));
                if (hits.length >= 50) {
                  partial = true;
                  return;
                }
              }
              pageToken = page.nextPageToken ?? undefined;
              corpusSucceeded = true;
              if (!pageToken) break;
              if (pageNumber === 1) partial = true;
            }
          } catch {
            signal.throwIfAborted();
            if (!current()) throw new Error('drive-account-changed');
            partial = true;
          }
        };
        // My Drive is checked first so shared-drive discovery cannot starve it.
        await scan();
        if (hits.length >= 50) return { status: 'partial', hits };
        const driveIds: string[] = [];
        let drivePage: string | undefined;
        try {
          for (let d = 0; d < 2; d++) {
            if (!takeRequest()) break;
            const page = await client.listDrives(drivePage);
            if (page.drives.length > MAX_DRIVES_PER_ACCOUNT - driveIds.length) partial = true;
            driveIds.push(...page.drives.map((x) => x.id).slice(0, MAX_DRIVES_PER_ACCOUNT - driveIds.length));
            drivePage = page.nextPageToken ?? undefined;
            if (!drivePage) break;
            if (d === 1) partial = true;
          }
        } catch {
          signal.throwIfAborted();
          partial = true;
        }
        for (const driveId of driveIds) {
          signal.throwIfAborted();
          if (deadline.signal.aborted) {
            partial = true;
            break;
          }
          await scan(driveId);
          if (hits.length >= 50) return { status: 'partial', hits };
        }
        if (!corpusSucceeded) throw new Error('drive-all-corpora-failed');
        if (!current()) throw new Error('drive-account-changed');
      } catch {
        signal.throwIfAborted();
        hits.splice(firstHit);
        failures++;
      }
    }
    return { status: failures === accounts.length ? 'unavailable' : failures || partial ? 'partial' : 'ok', hits };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', onAbort);
  }
}

function hit(db: Db, accountId: string, file: DriveFile, own: ReadonlySet<string>): DriveOnlineHit {
  const p = mapDriveFile(file);
  const owners = (file.owners ?? [])
    .filter((o) => !own.has((o.emailAddress ?? '').toLowerCase()))
    .map((o) => (o.displayName || o.emailAddress || '').trim())
    .filter(Boolean);
  const recordId = onlineGoogleDriveRecordId(db, accountId, file.id);
  return {
    accountId,
    fileId: file.id,
    recordId: recordId ?? null,
    title: p.title ?? 'Untitled file',
    mimeType: p.mimeType,
    webViewLink: p.webViewLink ?? '',
    ownerNames: owners,
    modifiedAt: p.modifiedAt,
  };
}
