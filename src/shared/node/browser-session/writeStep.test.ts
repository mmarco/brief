import { describe, expect, it } from 'vitest';
import type { BrowserAccountState } from '../../web/browserSession';
import { systemClock, type Clock } from './clock';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from './errors';
import {
  runWriteStep,
  toProviderOutcome,
  type WriteReadBack,
  type WriteStep,
  type WriteStepOutcome,
  type WriteTarget,
} from './writeStep';

/** A clock whose waits end at once and move the time forward by their length. */
function instantClock(): Clock {
  let time = 0;
  return {
    now: () => time,
    setTimeout: (fn, ms) => {
      time += ms;
      setImmediate(fn);
      return 0;
    },
    clearTimeout: () => undefined,
  };
}

const RECIPIENTS: WriteTarget = { kind: 'recipients', to: ['ann@example.test'], cc: ['bo@example.test'], bcc: [] };

/** A write step whose page shows `form`, and whose provider confirms after `confirmAfter` checks (never: null). */
function fakeStep(
  o: {
    state?: BrowserAccountState;
    expected?: WriteTarget;
    form?: Partial<WriteReadBack>;
    readBack?: () => Promise<WriteReadBack>;
    confirmAfter?: number | null;
    dispatchThrows?: boolean;
  } = {},
) {
  const calls = { dispatch: 0, confirm: 0, readBack: 0 };
  const expected = o.expected ?? RECIPIENTS;
  const step: WriteStep = {
    sessionState: () => o.state ?? 'connected',
    expected,
    readBack: async () => {
      calls.readBack += 1;
      if (o.readBack) return o.readBack();
      return { target: expected, sendEnabled: true, uncommitted: [], ...o.form };
    },
    dispatch: async () => {
      calls.dispatch += 1;
      if (o.dispatchThrows) throw new Error('the send control went away');
    },
    confirm: async () => {
      calls.confirm += 1;
      const after = o.confirmAfter === undefined ? 1 : o.confirmAfter;
      return after !== null && calls.confirm >= after;
    },
  };
  return { step, calls };
}

const run = (step: WriteStep, signal = new AbortController().signal): Promise<WriteStepOutcome> =>
  runWriteStep(step, { confirmTimeoutMs: 30_000, clock: instantClock(), signal });

describe('runWriteStep before dispatch', () => {
  it.each<[BrowserAccountState, string]>([
    ['sign-in-needed', 'sign-in-needed'],
    ['sign-in-again', 'sign-in-needed'],
    ['needs-update', 'needs-update'],
  ])('a session state of %s gives not-sent with 0 dispatches', async (state, reason) => {
    const { step, calls } = fakeStep({ state });
    expect(await run(step)).toEqual({ kind: 'not-sent', reason });
    expect(calls.dispatch).toBe(0);
    expect(calls.readBack).toBe(0);
  });

  it('a form that shows another recipient in place of an expected one gives extra-recipient', async () => {
    const { step, calls } = fakeStep({
      form: { target: { kind: 'recipients', to: ['ann@example.test'], cc: ['carl@example.test'], bcc: [] } },
    });
    expect(await run(step)).toEqual({ kind: 'not-sent', reason: 'extra-recipient' });
    expect(calls.dispatch).toBe(0);
  });

  it('a form that lacks a recipient, or has it in another field, gives mismatch', async () => {
    const missing = fakeStep({ form: { target: { kind: 'recipients', to: ['ann@example.test'], cc: [], bcc: [] } } });
    expect(await run(missing.step)).toEqual({ kind: 'not-sent', reason: 'mismatch' });
    const moved = fakeStep({
      form: { target: { kind: 'recipients', to: ['ann@example.test', 'bo@example.test'], cc: [], bcc: [] } },
    });
    expect(await run(moved.step)).toEqual({ kind: 'not-sent', reason: 'mismatch' });
    expect(missing.calls.dispatch + moved.calls.dispatch).toBe(0);
  });

  it('an extra recipient gives extra-recipient', async () => {
    const { step, calls } = fakeStep({
      form: {
        target: { kind: 'recipients', to: ['ann@example.test'], cc: ['bo@example.test'], bcc: ['eve@example.test'] },
      },
    });
    expect(await run(step)).toEqual({ kind: 'not-sent', reason: 'extra-recipient' });
    expect(calls.dispatch).toBe(0);
  });

  it('an address that the form did not commit gives uncommitted', async () => {
    const { step, calls } = fakeStep({ form: { uncommitted: ['dan@exam'] } });
    expect(await run(step)).toEqual({ kind: 'not-sent', reason: 'uncommitted' });
    expect(calls.dispatch).toBe(0);
  });

  it('a disabled send control gives send-disabled', async () => {
    const { step, calls } = fakeStep({ form: { sendEnabled: false } });
    expect(await run(step)).toEqual({ kind: 'not-sent', reason: 'send-disabled' });
    expect(calls.dispatch).toBe(0);
  });

  it('another conversation gives mismatch', async () => {
    const { step, calls } = fakeStep({
      expected: { kind: 'conversation', id: 'C1' },
      form: { target: { kind: 'conversation', id: 'C2' } },
    });
    expect(await run(step)).toEqual({ kind: 'not-sent', reason: 'mismatch' });
    expect(calls.dispatch).toBe(0);
  });

  it('an absent page control or a lost session during the read-back stops before dispatch', async () => {
    const changed = fakeStep({ readBack: () => Promise.reject(new BrowserNeedsUpdateError('gmail.compose')) });
    expect(await run(changed.step)).toEqual({ kind: 'not-sent', reason: 'needs-update' });
    const lost = fakeStep({ readBack: () => Promise.reject(new BrowserSignInNeededError()) });
    expect(await run(lost.step)).toEqual({ kind: 'not-sent', reason: 'sign-in-needed' });
    expect(changed.calls.dispatch + lost.calls.dispatch).toBe(0);
  });

  it('compares addresses without case and surrounding space', async () => {
    const { step, calls } = fakeStep({
      form: { target: { kind: 'recipients', to: [' Ann@Example.test '], cc: ['BO@example.test'], bcc: [] } },
    });
    expect(await run(step)).toEqual({ kind: 'sent-confirmed' });
    expect(calls.dispatch).toBe(1);
  });

  it('an abort before dispatch dispatches nothing', async () => {
    const { step, calls } = fakeStep();
    const controller = new AbortController();
    controller.abort();
    await expect(run(step, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.dispatch).toBe(0);
  });
});

describe('runWriteStep after dispatch', () => {
  it('a match with confirmation gives sent-confirmed with 1 dispatch', async () => {
    const { step, calls } = fakeStep({ confirmAfter: 3 });
    expect(await run(step)).toEqual({ kind: 'sent-confirmed' });
    expect(calls.dispatch).toBe(1);
    expect(calls.confirm).toBe(3);
  });

  it('a match without confirmation before the timeout gives unknown with 1 dispatch, never 2', async () => {
    const { step, calls } = fakeStep({ confirmAfter: null });
    expect(await run(step)).toEqual({ kind: 'unknown' });
    expect(calls.dispatch).toBe(1);
    expect(calls.confirm).toBeGreaterThan(1);
  });

  it('a throw after dispatch gives unknown with 1 dispatch', async () => {
    const { step, calls } = fakeStep({ dispatchThrows: true });
    expect(await run(step)).toEqual({ kind: 'unknown' });
    expect(calls.dispatch).toBe(1);
  });

  it('a confirmation check that throws counts as not confirmed yet', async () => {
    const calls = { dispatch: 0, confirm: 0 };
    const step: WriteStep = {
      sessionState: () => 'connected',
      expected: RECIPIENTS,
      readBack: async () => ({ target: RECIPIENTS, sendEnabled: true, uncommitted: [] }),
      dispatch: async () => {
        calls.dispatch += 1;
      },
      confirm: async () => {
        calls.confirm += 1;
        if (calls.confirm < 3) throw new Error('the sent folder did not load');
        return true;
      },
    };
    expect(await run(step)).toEqual({ kind: 'sent-confirmed' });
    expect(calls.dispatch).toBe(1);
  });

  it('an abort after dispatch gives unknown, never not-sent', async () => {
    const controller = new AbortController();
    const step: WriteStep = {
      sessionState: () => 'connected',
      expected: RECIPIENTS,
      readBack: async () => ({ target: RECIPIENTS, sendEnabled: true, uncommitted: [] }),
      dispatch: async () => controller.abort(),
      confirm: async () => false,
    };
    expect(await run(step, controller.signal)).toEqual({ kind: 'unknown' });
  });
});

describe('runWriteStep with a call that never completes', () => {
  /** A step whose dispatch or confirmation check never settles. */
  function stuckStep(o: { dispatch?: 'never'; confirm?: 'never' }) {
    const calls = { dispatch: 0, confirm: 0 };
    const step: WriteStep = {
      sessionState: () => 'connected',
      expected: RECIPIENTS,
      readBack: async () => ({ target: RECIPIENTS, sendEnabled: true, uncommitted: [] }),
      dispatch: () => {
        calls.dispatch += 1;
        return o.dispatch === 'never' ? new Promise<void>(() => undefined) : Promise.resolve();
      },
      confirm: () => {
        calls.confirm += 1;
        return o.confirm === 'never' ? new Promise<boolean>(() => undefined) : Promise.resolve(true);
      },
    };
    return { step, calls };
  }

  // Value: protects=a write whose dispatch never completes ends uncertain at its time limit, dispatched once and never again, so the account's page lease is released; fails_when=runWriteStep waits for ever, reports not-sent, or dispatches again; why_new=second review pass 2026-12-07 (in-page calls have no timeout); seam=none
  it('a dispatch that never completes gives unknown at its time limit, with 1 dispatch and no confirmation', async () => {
    const { step, calls } = stuckStep({ dispatch: 'never' });
    const started = Date.now();
    const outcome = await runWriteStep(step, {
      confirmTimeoutMs: 30_000,
      clock: instantClock(),
      signal: new AbortController().signal,
      dispatchTimeoutMs: 100,
    });
    expect(outcome).toEqual({ kind: 'unknown' });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(calls).toEqual({ dispatch: 1, confirm: 0 });
  });

  // Value: protects=an abort of the write while its dispatch is in flight ends it at once as uncertain, never not-sent; fails_when=the abort waits for the dispatch; why_new=second review pass 2026-12-07; seam=none
  it('an abort while a dispatch is in flight gives unknown promptly', async () => {
    const { step, calls } = stuckStep({ dispatch: 'never' });
    const controller = new AbortController();
    const outcome = runWriteStep(step, { confirmTimeoutMs: 30_000, clock: instantClock(), signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    expect(await outcome).toEqual({ kind: 'unknown' });
    expect(calls.dispatch).toBe(1);
  });

  // Value: protects=a confirmation check that never completes does not hold the write past its confirmation time; fails_when=runWriteStep waits for ever on 1 check; why_new=second review pass 2026-12-07; seam=none
  it('a confirmation check that never completes gives unknown at the confirmation time, with 1 dispatch', async () => {
    const { step, calls } = stuckStep({ confirm: 'never' });
    const started = Date.now();
    const outcome = await runWriteStep(step, {
      confirmTimeoutMs: 200,
      clock: systemClock,
      signal: new AbortController().signal,
    });
    expect(outcome).toEqual({ kind: 'unknown' });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(calls.dispatch).toBe(1);
  });
});

describe('toProviderOutcome', () => {
  it('maps each outcome to the compose provider outcome', () => {
    expect(toProviderOutcome({ kind: 'not-sent', reason: 'sign-in-needed' })).toEqual({
      kind: 'not-sent',
      code: 'reconnect-needed',
    });
    expect(toProviderOutcome({ kind: 'not-sent', reason: 'extra-recipient' })).toEqual({
      kind: 'not-sent',
      code: 'browser-extra-recipient',
    });
    expect(toProviderOutcome({ kind: 'unknown' })).toEqual({ kind: 'unknown' });
    expect(toProviderOutcome({ kind: 'sent-confirmed' })).toEqual({ kind: 'accepted', evidence: null });
    const evidence = { nativeMessageId: '<m1@example.test>', observedAt: 5 };
    expect(toProviderOutcome({ kind: 'sent-confirmed' }, evidence)).toEqual({ kind: 'sent-confirmed', evidence });
  });
});
