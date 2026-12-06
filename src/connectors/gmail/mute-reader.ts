/** IDs-only mute acquisition; transport/OAuth stays with the existing Gmail run. */
export interface MutedThreadPage {
  threadIds: string[];
  nextPageToken: string | null;
  complete: boolean;
}

export interface MutedThreadRequest {
  userId: 'me';
  q: 'is:muted';
  maxResults: 500;
  fields: 'threads(id),nextPageToken,resultSizeEstimate';
  pageToken?: string;
}

type ReadMutedThreads = (params: MutedThreadRequest, signal?: AbortSignal) => Promise<unknown>;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
function invalid(): never {
  throw new Error('invalid-gmail-muted-threads');
}
const token = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 4096;

export function createMutedThreadReader(read: ReadMutedThreads): {
  readMutedThreadPage(after: string | null, signal?: AbortSignal): Promise<MutedThreadPage>;
} {
  return {
    async readMutedThreadPage(after, signal) {
      signal?.throwIfAborted();
      if (after !== null && !token(after)) invalid();
      const body = await read(
        {
          userId: 'me',
          q: 'is:muted',
          maxResults: 500,
          fields: 'threads(id),nextPageToken,resultSizeEstimate',
          ...(after === null ? {} : { pageToken: after }),
        },
        signal,
      );
      signal?.throwIfAborted();
      if (!record(body) || 'error' in body) invalid();
      const estimate = body.resultSizeEstimate;
      if (estimate !== undefined && (typeof estimate !== 'number' || !Number.isSafeInteger(estimate) || estimate < 0))
        invalid();
      if (!Array.isArray(body.threads) && !(body.threads === undefined && estimate === 0)) invalid();
      const rows: unknown[] = Array.isArray(body.threads) ? body.threads : [];
      if (rows.length > 500) invalid();
      const threadIds = rows.map((row) => {
        if (!record(row) || typeof row.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(row.id)) invalid();
        return row.id;
      });
      if (new Set(threadIds).size !== threadIds.length) invalid();
      if (body.nextPageToken !== undefined && !token(body.nextPageToken)) invalid();
      const nextPageToken = typeof body.nextPageToken === 'string' ? body.nextPageToken : null;
      return { threadIds, nextPageToken, complete: nextPageToken === null };
    },
  };
}
