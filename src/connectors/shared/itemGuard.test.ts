import { describe, expect, it } from 'vitest';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../shared/node/browser-session/errors';
import type { Pacer } from '../../shared/node/browser-session/pacing';
import { SourceItemError, SourceOutageError, type SetAsideKind } from '../../source/itemErrors';
import { safeSyncError } from '../../main/sourceSyncErrors';
import { entryDigest, ItemFaultTally, readEach } from './itemGuard';

/** A form fault and a transport fault of the code table. */
const FORM = 'gmail-message-id-mismatch';
const TRANSPORT = 'outlook-mail-conversation-unavailable';

function fakePacer(log: string[]): Pacer {
  return {
    beforeRequest: async () => {
      log.push('pace');
    },
    throttled: () => undefined,
    succeeded: () => undefined,
  };
}

/** A read that fails `fails[item]` times with a SourceItemError of `code`, then gives the item in capitals. */
function scripted(fails: Record<string, number>, log: string[], code = FORM, kind: SetAsideKind = 'message') {
  const left = { ...fails };
  return async (item: string): Promise<string> => {
    log.push(`read ${item}`);
    if ((left[item] ?? 0) > 0) {
      left[item]! -= 1;
      throw new SourceItemError(code, kind, item, 'box');
    }
    return item.toUpperCase();
  };
}

// Value: protects=1 failed item is tried once, then set aside, and the run goes on; a bug, a lost sign-in, an abort,
// a slow-down, a changed page and an outage still end the run; fails_when=a non-item error is swallowed, an item is
// set aside after 1 failure, the pacer is skipped, or many failures do not stop the run;
// why_new=make-source-imports-resilient 1.8 (D2, D3, Review Focus 1, 2 and 5); seam=none
describe('readEach', () => {
  it('gives the result of an item that fails once and passes, and sets nothing aside', async () => {
    const log: string[] = [];
    const tally = new ItemFaultTally();
    const out = await readEach(['a', 'b'], scripted({ a: 1 }, log), { tally, pacer: fakePacer(log) });
    expect(out.results).toEqual([
      { item: 'a', value: 'A' },
      { item: 'b', value: 'B' },
    ]);
    expect(out.setAside).toEqual([]);
  });

  it('awaits the pacer before the second read of an item', async () => {
    const log: string[] = [];
    await readEach(['a'], scripted({ a: 1 }, log), { tally: new ItemFaultTally(), pacer: fakePacer(log) });
    expect(log).toEqual(['read a', 'pace', 'read a']);
  });

  it('sets aside an item that fails twice and gives the other results', async () => {
    const log: string[] = [];
    const tally = new ItemFaultTally();
    tally.read('message', 3);
    const out = await readEach(['a', 'b', 'c'], scripted({ b: 2 }, log), { tally, pacer: fakePacer(log) });
    expect(out.results.map((r) => r.value)).toEqual(['A', 'C']);
    expect(out.setAside).toEqual([{ kind: 'message', key: 'b', containerKey: 'box', code: FORM }]);
  });

  it('keeps the order of the items with parallel reads', async () => {
    const log: string[] = [];
    const items = Array.from({ length: 9 }, (_, i) => `i${i}`);
    const out = await readEach(items, scripted({ i3: 2 }, log), {
      tally: new ItemFaultTally(),
      pacer: fakePacer(log),
      parallel: 3,
    });
    expect(out.results.map((r) => r.item)).toEqual(items.filter((i) => i !== 'i3'));
    expect(out.setAside.map((s) => s.key)).toEqual(['i3']);
  });

  it('gives an item with no id a page: key', async () => {
    const tally = new ItemFaultTally();
    const read = async (): Promise<string> => {
      throw new SourceItemError(FORM, 'message', null);
    };
    const out = await readEach(['x', 'y'], read, { tally, pacer: fakePacer([]), pageKey: 'd1' });
    expect(out.setAside.map((s) => s.key)).toEqual(['page:d1:0', 'page:d1:1']);
  });

  it.each([
    ['a TypeError', new TypeError('bug')],
    ['an AbortError', new DOMException('stop', 'AbortError')],
    ['a rate-limit error', Object.assign(new Error('slow'), { name: 'GmailRateLimitError' })],
    ['an error of scope account', new BrowserSignInNeededError()],
    [
      'an error of scope source',
      Object.assign(new Error('outlook-mail-unavailable'), { code: 'outlook-mail-unavailable' }),
    ],
  ])('ends the call at once with %s', async (_label, error) => {
    const log: string[] = [];
    const read = async (item: string): Promise<string> => {
      log.push(`read ${item}`);
      if (item === 'b') throw error;
      return item;
    };
    await expect(readEach(['a', 'b', 'c'], read, { tally: new ItemFaultTally(), pacer: fakePacer(log) })).rejects.toBe(
      error,
    );
    expect(log).toEqual(['read a', 'read b']);
  });

  it('stops before the first read when the signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const log: string[] = [];
    await expect(
      readEach(['a'], scripted({}, log), {
        tally: new ItemFaultTally(),
        pacer: fakePacer(log),
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(log).toEqual([]);
  });

  it('ends the run with the source error after 5 transport failures in a row and gives the caller no set-aside items (Review Focus 1)', async () => {
    const log: string[] = [];
    const tally = new ItemFaultTally();
    const items = ['a', 'b', 'c', 'd', 'e', 'f'];
    tally.read('thread', items.length);
    const fails = Object.fromEntries(items.map((i) => [i, 2]));
    const error = await readEach(items, scripted(fails, log, TRANSPORT, 'thread'), {
      tally,
      pacer: fakePacer(log),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SourceOutageError);
    expect(safeSyncError(error)).toMatchObject({ code: 'outlook-mail-unavailable', scope: 'source' });
    expect(log).not.toContain('read f');
  });
});

describe('ItemFaultTally', () => {
  it('counts a repeated form fault for one item only once toward the widespread boundary', () => {
    const tally = new ItemFaultTally();
    tally.read('message', 10);
    for (let i = 0; i < 4; i++) tally.failed('message', FORM, 'same-message');
    expect(() => tally.check()).not.toThrow();
    for (const key of ['b', 'c', 'd']) tally.failed('message', FORM, key);
    expect(() => tally.check()).toThrow(BrowserNeedsUpdateError);
  });

  it('throws BrowserNeedsUpdateError for 4 form failures of 12 reads of 1 kind', () => {
    const tally = new ItemFaultTally();
    tally.read('message', 12);
    for (let i = 0; i < 3; i++) tally.failed('message', FORM, String(i));
    expect(() => tally.check()).not.toThrow();
    tally.failed('message', FORM, '3');
    expect(() => tally.check()).toThrow(BrowserNeedsUpdateError);
  });

  it('does not throw for 3 form failures of 4 reads', () => {
    const tally = new ItemFaultTally();
    tally.read('message', 4);
    for (let i = 0; i < 3; i++) tally.failed('message', FORM, String(i));
    expect(() => tally.check()).not.toThrow();
  });

  it('counts for the whole run, so pages of 2 items still find a changed page (Review Focus 5)', () => {
    const tally = new ItemFaultTally();
    let thrown: unknown;
    for (let page = 0; page < 6 && thrown === undefined; page++) {
      tally.read('message', 2);
      if (page < 4) tally.failed('message', FORM, String(page));
      try {
        tally.check();
      } catch (error) {
        thrown = error;
      }
    }
    expect(thrown).toBeInstanceOf(BrowserNeedsUpdateError);
  });

  it('does not throw when the form failures are a quarter or less of the reads of that kind', () => {
    const tally = new ItemFaultTally();
    tally.read('message', 40);
    tally.read('thread', 4);
    for (let i = 0; i < 10; i++) tally.failed('message', FORM, String(i));
    expect(() => tally.check()).not.toThrow();
  });

  it('does not count transport or definitive failures as a changed page', () => {
    const tally = new ItemFaultTally();
    tally.read('file', 8);
    for (let i = 0; i < 4; i++) tally.failed('file', 'google-drive-not-found', String(i));
    for (let i = 0; i < 4; i++) {
      tally.failed('file', TRANSPORT, String(i));
      tally.passed();
    }
    expect(() => tally.check()).not.toThrow();
  });

  it('throws the source error for 5 transport failures in a row', () => {
    const tally = new ItemFaultTally();
    tally.read('thread', 100);
    for (let i = 0; i < 4; i++) tally.failed('thread', TRANSPORT, String(i));
    expect(() => tally.check()).not.toThrow();
    tally.failed('thread', TRANSPORT, '4');
    expect(() => tally.check()).toThrow(SourceOutageError);
  });

  it('resets the run of transport failures on a pass', () => {
    const tally = new ItemFaultTally();
    tally.read('thread', 100);
    for (let i = 0; i < 4; i++) tally.failed('thread', TRANSPORT, String(i));
    tally.passed();
    for (let i = 0; i < 4; i++) tally.failed('thread', TRANSPORT, String(i));
    expect(() => tally.check()).not.toThrow();
  });
});

describe('entryDigest', () => {
  it('gives the same digest for the same entry, whatever the order of its keys, and another for another entry', () => {
    expect(entryDigest({ a: 1, b: [1, 2] })).toBe(entryDigest({ b: [1, 2], a: 1 }));
    expect(entryDigest({ a: 1, b: [1, 2] })).toMatch(/^[0-9a-f]{16}$/);
    expect(entryDigest({ a: 1, b: [2, 1] })).not.toBe(entryDigest({ a: 1, b: [1, 2] }));
  });
});
