import { describe, expect, it } from 'vitest';
import { createMutedThreadReader } from './mute-reader';

describe('bounded read-only Gmail mute pages', () => {
  it('requests only native thread IDs for the mute query and keeps continuation', async () => {
    const calls: unknown[] = [];
    const reader = createMutedThreadReader(async (params) => {
      calls.push(params);
      return { threads: [{ id: 't1' }, { id: 't2' }], resultSizeEstimate: 3, nextPageToken: 'next' };
    });
    expect(await reader.readMutedThreadPage('prior')).toEqual({
      threadIds: ['t1', 't2'],
      nextPageToken: 'next',
      complete: false,
    });
    expect(calls).toEqual([
      {
        userId: 'me',
        q: 'is:muted',
        maxResults: 500,
        fields: 'threads(id),nextPageToken,resultSizeEstimate',
        pageToken: 'prior',
      },
    ]);
  });

  it('accepts a verified empty terminal page without treating archived mail as muted', async () => {
    const reader = createMutedThreadReader(async () => ({ resultSizeEstimate: 0 }));
    expect(await reader.readMutedThreadPage(null)).toEqual({ threadIds: [], nextPageToken: null, complete: true });
  });

  it.each([
    {},
    { error: { message: 'denied' } },
    { threads: [{ threadId: 'wrong' }] },
    { threads: [{ id: 'duplicate' }, { id: 'duplicate' }] },
    { threads: [{ id: 'bad\nidentity' }] },
    { threads: [], nextPageToken: '' },
    { threads: [], resultSizeEstimate: -1 },
    { threads: Array.from({ length: 501 }, (_, i) => ({ id: `t${i}` })) },
  ])('rejects malformed or oversized pages without claiming a complete snapshot', async (body) => {
    const reader = createMutedThreadReader(async () => body);
    await expect(reader.readMutedThreadPage(null)).rejects.toThrow('invalid-gmail-muted-threads');
  });

  it('propagates cancellation and read failures without producing an empty success', async () => {
    const abort = new AbortController();
    abort.abort();
    const reader = createMutedThreadReader(async () => {
      throw new Error('network-denied');
    });
    await expect(reader.readMutedThreadPage(null, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(reader.readMutedThreadPage(null)).rejects.toThrow('network-denied');
  });
});
