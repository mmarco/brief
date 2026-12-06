import { describe, expect, it, vi } from 'vitest';
import { runSourceVersionUpgrade } from './sourceVersionUpgrade';
import type { SourceVersionBackfillPage } from './workers/backfill-protocol';

const page = (done: boolean, converted: number): SourceVersionBackfillPage => ({
  processed: done ? 0 : 50,
  done,
  status: { complete: done, phase: done ? null : 'records', examined: converted, skipped: 0 },
});

describe('runSourceVersionUpgrade', () => {
  it('asks for one page at a time, pausing between pages, until the upgrade reports done', async () => {
    const pages = [page(false, 50), page(false, 100), page(true, 100)];
    const runPage = vi.fn(async () => pages.shift()!);
    const pause = vi.fn(async () => {});
    await expect(runSourceVersionUpgrade({ runPage, pause })).resolves.toEqual({
      complete: true,
      phase: null,
      examined: 100,
      skipped: 0,
    });
    expect(runPage).toHaveBeenCalledTimes(3);
    // A pause after every page that was not the last: imports and other requests run in between.
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it('stops between pages once aborted (quit), leaving the durable progress to the next launch', async () => {
    const abort = new AbortController();
    const runPage = vi.fn(async () => {
      abort.abort();
      return page(false, 50);
    });
    await expect(runSourceVersionUpgrade({ runPage, pause: async () => {} }, abort.signal)).resolves.toBeNull();
    expect(runPage).toHaveBeenCalledTimes(1);
  });

  it('rejects with a page failure, so the caller logs it and the next launch resumes', async () => {
    await expect(
      runSourceVersionUpgrade({ runPage: async () => Promise.reject(new Error('boom')), pause: async () => {} }),
    ).rejects.toThrow('boom');
  });
});
