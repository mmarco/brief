/** unify-ai-provider task 6.2 (D6): the gate priority matching asks before each request, per provider. */
import { describe, expect, it } from 'vitest';
import { createLlmapiLimiter } from './llmapiLimiter';
import { createProviderGate, type MatchingGate } from './matchingGate';

describe('createProviderGate', () => {
  it('lets matching start at once with no request window', () => {
    const gate = createProviderGate({ now: () => 0 });
    for (let i = 0; i < 100; i++) expect(gate.tryStartMatch()).toEqual({ ok: true });
  });

  it('holds matching while an Ask answer on the provider is in progress, and releases it when the last one ends', () => {
    const gate = createProviderGate({ now: () => 0 });
    const endFirst = gate.askStarted();
    const endSecond = gate.askStarted();
    expect(gate.tryStartMatch()).toEqual({ ok: false, waitMs: 1000 });
    endFirst();
    endFirst();
    expect(gate.tryStartMatch()).toEqual({ ok: false, waitMs: 1000 });
    endSecond();
    expect(gate.tryStartMatch()).toEqual({ ok: true });
  });

  it('holds matching for the time the provider gives, and a shorter wait never shortens it', () => {
    let t = 1_000;
    const gate = createProviderGate({ now: () => t });
    gate.providerWait(60_000);
    gate.providerWait(2_000);
    gate.providerWait(0);
    expect(gate.tryStartMatch()).toEqual({ ok: false, waitMs: 60_000 });
    t += 59_999;
    expect(gate.tryStartMatch()).toEqual({ ok: false, waitMs: 1 });
    t += 1;
    expect(gate.tryStartMatch()).toEqual({ ok: true });
  });

  it('reports the larger wait when an answer is open during a provider wait', () => {
    const gate = createProviderGate({ now: () => 0 });
    gate.askStarted();
    gate.providerWait(5_000);
    expect(gate.tryStartMatch()).toEqual({ ok: false, waitMs: 5_000 });
  });
});

it('the llmapi.ai limiter is a matching gate with its request window', () => {
  const gate: MatchingGate = createLlmapiLimiter({ now: () => 0 });
  for (let i = 0; i < 24; i++) expect(gate.tryStartMatch()).toEqual({ ok: true });
  expect(gate.tryStartMatch()).toEqual({ ok: false, waitMs: 60_000 });
});
