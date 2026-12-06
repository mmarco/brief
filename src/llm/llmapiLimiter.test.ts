import { describe, expect, it } from 'vitest';
import { createLlmapiLimiter, LLMAPI_MATCH_CEILING, LLMAPI_REQUESTS_PER_MINUTE } from './llmapiLimiter';

function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('llmapi limiter (add-inbox-priorities D3)', () => {
  it('names the account limit and the matching ceiling', () => {
    expect(LLMAPI_REQUESTS_PER_MINUTE).toBe(30);
    expect(LLMAPI_MATCH_CEILING).toBe(24);
  });

  it('refuses the 25th matching start in a minute and waits until the oldest start leaves the window', () => {
    const c = clock();
    const limiter = createLlmapiLimiter(c);
    for (let i = 0; i < 24; i++) {
      expect(limiter.tryStartMatch()).toEqual({ ok: true });
      c.advance(1000);
    }
    // The first start was 24 s ago; it leaves the 60 s window in 36 s.
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 36_000 });
    c.advance(35_999);
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 1 });
    c.advance(1);
    expect(limiter.tryStartMatch()).toEqual({ ok: true });
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 1000 });
  });

  it('records nothing for a refused start', () => {
    const c = clock();
    const limiter = createLlmapiLimiter(c);
    for (let i = 0; i < 24; i++) limiter.tryStartMatch();
    for (let i = 0; i < 10; i++) limiter.tryStartMatch();
    c.advance(60_000);
    for (let i = 0; i < 24; i++) expect(limiter.tryStartMatch()).toEqual({ ok: true });
  });

  it('always records an Ask request, also above the limit, and counts it toward the ceiling', () => {
    const c = clock();
    const limiter = createLlmapiLimiter(c);
    for (let i = 0; i < 23; i++) limiter.recordAsk();
    expect(limiter.tryStartMatch()).toEqual({ ok: true });
    expect(limiter.tryStartMatch()).toMatchObject({ ok: false });
    // Ask never waits: it goes on past 30 a minute.
    for (let i = 0; i < 20; i++) expect(limiter.recordAsk()).toBeUndefined();
    c.advance(60_000);
    expect(limiter.tryStartMatch()).toEqual({ ok: true });
  });

  it('waits until enough requests leave the window when Ask has pushed the count above the ceiling', () => {
    const c = clock();
    const limiter = createLlmapiLimiter(c);
    for (let i = 0; i < 30; i++) {
      limiter.recordAsk();
      c.advance(1000);
    }
    // 30 requests at 0..29 s, now at 30 s: a start fits once 7 have left, at 66 s.
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 36_000 });
  });

  it('holds matching while an Ask answer is in progress, and releases it when the last one ends', () => {
    const limiter = createLlmapiLimiter(clock());
    const endFirst = limiter.askStarted();
    const endSecond = limiter.askStarted();
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 1000 });
    endFirst();
    endFirst();
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 1000 });
    endSecond();
    expect(limiter.tryStartMatch()).toEqual({ ok: true });
  });

  it('holds matching for the time the provider gives, and a shorter wait never shortens it', () => {
    const c = clock();
    const limiter = createLlmapiLimiter(c);
    limiter.providerWait(27_000);
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 27_000 });
    c.advance(10_000);
    limiter.providerWait(2000);
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 17_000 });
    c.advance(16_999);
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 1 });
    c.advance(1);
    expect(limiter.tryStartMatch()).toEqual({ ok: true });
  });

  it('does not hold Ask during a provider wait', () => {
    const c = clock();
    const limiter = createLlmapiLimiter(c);
    limiter.providerWait(27_000);
    limiter.recordAsk();
    expect(limiter.askStarted()).toBeTypeOf('function');
  });

  it('reports the largest wait when several apply', () => {
    const c = clock();
    const limiter = createLlmapiLimiter(c);
    for (let i = 0; i < 24; i++) limiter.recordAsk();
    limiter.askStarted();
    limiter.providerWait(5000);
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 60_000 });
    c.advance(59_500);
    // The window frees in 500 ms and the provider wait is over, so the open answer's 1000 ms is the largest.
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 1000 });
  });
});
