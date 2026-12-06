import { describe, expect, it } from 'vitest';
import { createSingleFlight } from './singleFlight.js';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function harness() {
  const sent: string[] = [];
  const pending = new Map<string, { resolve: (value: string) => void; reject: (err: unknown) => void }>();
  const delivered: Array<[string, string]> = [];
  const failed: string[] = [];
  const flight = createSingleFlight<string>(
    (query) => {
      sent.push(query);
      return new Promise<string>((resolve, reject) => pending.set(query, { resolve, reject }));
    },
    (query, result) => delivered.push([query, result]),
    (query) => failed.push(query),
  );
  const answer = async (query: string): Promise<void> => {
    pending.get(query)!.resolve(`result for ${query}`);
    await flush();
  };
  return { flight, sent, pending, delivered, failed, answer };
}

describe('createSingleFlight', () => {
  it('sends the first query at once and delivers its reply', async () => {
    const h = harness();
    h.flight.request('anna');
    expect(h.sent).toEqual(['anna']);
    await h.answer('anna');
    expect(h.delivered).toEqual([['anna', 'result for anna']]);
  });

  it('holds queries while one is outstanding, then sends only the newest and drops the stale reply', async () => {
    const h = harness();
    h.flight.request('an');
    h.flight.request('ann');
    h.flight.request('anna');
    expect(h.sent).toEqual(['an']);

    await h.answer('an');
    expect(h.delivered).toEqual([]);
    expect(h.sent).toEqual(['an', 'anna']);

    await h.answer('anna');
    expect(h.delivered).toEqual([['anna', 'result for anna']]);
  });

  it('asking again for the outstanding query sends it once and delivers it once', async () => {
    const h = harness();
    h.flight.request('anna');
    h.flight.request('annab');
    h.flight.request('anna');
    await h.answer('anna');
    expect(h.sent).toEqual(['anna']);
    expect(h.delivered).toEqual([['anna', 'result for anna']]);
  });

  it('refresh re-sends an outstanding identical query and delivers only the fresh reply', async () => {
    const h = harness();
    h.flight.request('anna');
    h.flight.refresh('anna');
    await h.answer('anna');
    expect(h.sent).toEqual(['anna', 'anna']);
    expect(h.delivered).toEqual([]);
    await h.answer('anna');
    expect(h.delivered).toEqual([['anna', 'result for anna']]);
    h.flight.refresh('bob');
    expect(h.sent).toEqual(['anna', 'anna', 'bob']);
  });

  it('cancel drops the outstanding reply and sends nothing more', async () => {
    const h = harness();
    h.flight.request('anna');
    h.flight.request('anna b');
    h.flight.cancel();
    await h.answer('anna');
    expect(h.delivered).toEqual([]);
    expect(h.sent).toEqual(['anna']);
  });

  it('a query asked after cancel is sent once the outstanding one settles', async () => {
    const h = harness();
    h.flight.request('anna');
    h.flight.cancel();
    h.flight.request('bob');
    expect(h.sent).toEqual(['anna']);

    await h.answer('anna');
    expect(h.sent).toEqual(['anna', 'bob']);
    await h.answer('bob');
    expect(h.delivered).toEqual([['bob', 'result for bob']]);
  });

  it('a stale failure moves on to the newest query; a failure of the newest is reported', async () => {
    const h = harness();
    h.flight.request('an');
    h.flight.request('anna');
    h.pending.get('an')!.reject(new Error('ipc'));
    await flush();
    expect(h.failed).toEqual([]);
    expect(h.sent).toEqual(['an', 'anna']);

    h.pending.get('anna')!.reject(new Error('worker gone'));
    await flush();
    expect(h.failed).toEqual(['anna']);

    // Nothing is left outstanding: the next query goes out at once.
    h.flight.request('anna b');
    expect(h.sent).toEqual(['an', 'anna', 'anna b']);
  });

  it('a run that throws synchronously is reported, never thrown at the caller', async () => {
    const failed: string[] = [];
    const flight = createSingleFlight<string>(
      () => {
        throw new Error('no bridge');
      },
      () => undefined,
      (query) => failed.push(query),
    );
    expect(() => flight.request('anna')).not.toThrow();
    await flush();
    expect(failed).toEqual(['anna']);
  });
});
