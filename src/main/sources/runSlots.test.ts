import { describe, expect, it } from 'vitest';
import { RunSlots } from './runSlots';

const deferred = <T = void>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((a) => {
    resolve = a;
  });
  return { promise, resolve };
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('RunSlots', () => {
  it('is single flight per key and frees the key when the run settles', async () => {
    const slots = new RunSlots();
    const gate = deferred();
    let starts = 0;
    const work = async () => {
      starts++;
      await gate.promise;
      return 'done';
    };
    const a = slots.run('gmail', work);
    expect(slots.run('gmail', work)).toBe(a);
    expect(starts).toBe(1);
    gate.resolve();
    await expect(a).resolves.toBe('done');
    await flush();
    expect(slots.running('gmail')).toBeNull();
    await slots.run('gmail', async () => 'again');
    expect(starts).toBe(1);
  });

  it('keeps keys isolated: aborting one leaves another held', () => {
    const slots = new RunSlots();
    const mail = new AbortController();
    const messages = new AbortController();
    slots.hold('gmail', mail);
    slots.hold('imessage', messages);
    slots.abort('gmail');
    expect(mail.signal.aborted).toBe(true);
    expect(messages.signal.aborted).toBe(false);
    slots.abortAll();
    expect(messages.signal.aborted).toBe(true);
  });

  it('drops a controller only for the operation that holds it', () => {
    const slots = new RunSlots();
    const first = new AbortController();
    const second = new AbortController();
    slots.hold('google-calendar', first);
    slots.hold('google-calendar', second);
    slots.drop('google-calendar', first);
    expect(slots.controller('google-calendar')).toBe(second);
    slots.drop('google-calendar', second);
    expect(slots.controller('google-calendar')).toBeNull();
  });

  it('abortPrefix and settleAll reach every run; a failed run neither throws nor blocks quit', async () => {
    const slots = new RunSlots();
    const a1 = new AbortController();
    const a2 = new AbortController();
    slots.hold('apple-calendar:a1', a1);
    slots.hold('apple-calendar:a2', a2);
    slots.hold('gmail', new AbortController());
    const failing = slots.track('apple-calendar:a1', Promise.reject(new Error('boom')));
    const waiting = slots.track(
      'apple-calendar:a2',
      new Promise<void>((resolve) => a2.signal.addEventListener('abort', () => resolve())),
    );
    slots.abortPrefix('apple-calendar:');
    expect(slots.controller('gmail')!.signal.aborted).toBe(false);
    await expect(slots.settleAll()).resolves.toBeUndefined();
    await expect(failing).rejects.toThrow('boom');
    await expect(waiting).resolves.toBeUndefined();
    expect(slots.keys('apple-calendar:').sort()).toEqual(['apple-calendar:a1', 'apple-calendar:a2']);
  });

  it('a newer run is not freed by an older one settling', async () => {
    const slots = new RunSlots();
    const first = deferred();
    const second = deferred();
    void slots.track('gmail', first.promise);
    void slots.track('gmail', second.promise);
    first.resolve();
    await flush();
    expect(slots.running('gmail')).toBe(second.promise);
    second.resolve();
    await flush();
    expect(slots.running('gmail')).toBeNull();
  });
});
