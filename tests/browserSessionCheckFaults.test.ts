/**
 * The item rules in the check runner (make-source-imports-resilient task 18.4): a fault of 1 item is counted by kind
 * and reason code and the walk goes on, and a changed page or an outage is recorded as a stop of the account.
 */
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { Tally, createSourceRun, walkPages, type ItemFault } from '../scripts/lib/browserSessionCheck/sources';
import { readEach } from '../src/connectors/shared/itemGuard';
import type { Pacer } from '../src/shared/node/browser-session/pacing';
import { SourceItemError, SourceOutageError } from '../src/source/itemErrors';

const UNREADABLE = 'gmail-message-unreadable';
const NO_WAIT_PACER: Pacer = {
  beforeRequest: async () => undefined,
  throttled: () => undefined,
  succeeded: () => undefined,
};

function runFor(source = 'gmail') {
  const tally = new Tally();
  const run = createSourceRun({
    page: {} as Page,
    origins: { signIn: '', app: {}, siteDataDomains: [] } as never,
    signal: new AbortController().signal,
    tally,
    source,
  });
  return { tally, run };
}

const bad = (n: number): ItemFault[] => Array.from({ length: n }, () => ({ kind: 'message', code: UNREADABLE }));

describe('the item rules of the check runner', () => {
  it('counts a list entry of another form and walks the next page', async () => {
    const { tally, run } = runFor();
    const pages = [
      { items: ['a', 'b', 'c', 'd', 'e'], next: 'p2', faults: bad(1) },
      { items: ['f', 'g'], next: null, faults: [{ kind: 'thread' as const, code: UNREADABLE }] },
    ];
    const items = await walkPages(run, 'list', async (token) => pages[token ? 1 : 0]!, 'message');
    expect(items).toHaveLength(7);
    expect(tally.counts).toMatchObject({
      list_pages: 2,
      list_complete: true,
      list_ok: true,
      items_read_message: 9,
      'set_aside_message_gmail-message-unreadable': 1,
      'set_aside_thread_gmail-message-unreadable': 1,
    });
    expect(Object.keys(tally.counts).some((key) => key.includes('stopped'))).toBe(false);
  });

  it('tries a fault of 1 item once more, then sets it aside and goes on', async () => {
    const { tally, run } = runFor();
    let calls = 0;
    const value = await run.op(
      'message',
      async () => {
        calls += 1;
        throw new SourceItemError(UNREADABLE, 'message', 'm1');
      },
      { item: 'message' },
    );
    expect(value).toBeUndefined();
    expect(calls).toBe(2);
    let second = 0;
    const passed = await run.op(
      'message',
      async () => {
        second += 1;
        if (second === 1) throw new SourceItemError(UNREADABLE, 'message', 'm2');
        return 'ok';
      },
      { item: 'message' },
    );
    expect(passed).toBe('ok');
    expect(tally.counts).toMatchObject({
      items_read_message: 2,
      'set_aside_message_gmail-message-unreadable': 1,
      'failed_code_gmail-message-unreadable': 1,
      failed_operations: 1,
    });
  });

  it('sets aside an item code of a 1-item read that is not a SourceItemError', async () => {
    const { tally, run } = runFor('google-calendar');
    const error = Object.assign(new Error('series'), { code: 'google-calendar-series-unreadable' });
    await run.op(
      'series_master',
      async () => {
        throw error;
      },
      { item: 'series' },
    );
    expect(tally.counts).toMatchObject({
      items_read_series: 1,
      'set_aside_series_google-calendar-series-unreadable': 1,
    });
  });

  it('records a changed page as a stop, keeps nothing of that page and ends the walk', async () => {
    const { tally, run } = runFor();
    let reads = 0;
    const items = await walkPages(
      run,
      'list',
      async () => {
        reads += 1;
        return { items: ['a'], next: `p${reads}`, faults: bad(4) };
      },
      'message',
    );
    expect(items).toEqual([]);
    expect(reads).toBe(1);
    expect(tally.counts).toMatchObject({
      'gmail_stopped_needs-update': true,
      'gmail_stopped_where_items.message': true,
      'set_aside_message_gmail-message-unreadable': 4,
      items_read_message: 5,
      list_complete: false,
    });
  });

  it('records an outage of a product read that uses the run tally', async () => {
    const { tally, run } = runFor('slack');
    const files = Array.from({ length: 6 }, (_, i) => `f${i}`);
    run.faults.read('file', files.length);
    await run.op('files', () =>
      readEach(
        files,
        async (id) => {
          throw new SourceItemError('slack-file-read-failed', 'file', id);
        },
        { tally: run.faults, pacer: NO_WAIT_PACER },
      ),
    );
    expect(tally.counts).toMatchObject({
      slack_stopped_transient: true,
      items_read_file: 6,
      'set_aside_file_slack-file-read-failed': 5,
      files_ok: false,
    });
  });

  it('records a stop of an outage error', async () => {
    const { tally, run } = runFor('slack');
    await run.op('walk', async () => {
      throw new SourceOutageError('slack-offline');
    });
    expect(tally.counts).toMatchObject({ slack_stopped_transient: true, 'failed_code_slack-offline': 1 });
  });
});
