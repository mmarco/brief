import { describe, expect, it } from 'vitest';
import type { SourceEnvelope } from '../source/contract';
import { SCHEDULED_COMMITTED_PAGES, shouldYieldSourcePage } from './sourceWorkBudget';

const batch = (terminal: boolean) => ({ type: 'batch', mutations: [], terminal }) as unknown as SourceEnvelope;

describe('scheduled page budget', () => {
  it('keeps a scheduled dispatch running past the first committed page', () => {
    expect(SCHEDULED_COMMITTED_PAGES).toBeGreaterThan(1);
    for (let pages = 1; pages < SCHEDULED_COMMITTED_PAGES; pages++)
      expect(shouldYieldSourcePage(batch(false), true, pages, SCHEDULED_COMMITTED_PAGES)).toBe(false);
    expect(shouldYieldSourcePage(batch(false), true, SCHEDULED_COMMITTED_PAGES, SCHEDULED_COMMITTED_PAGES)).toBe(true);
  });

  it('never yields on a terminal or uncommitted page, or without a budget', () => {
    expect(shouldYieldSourcePage(batch(true), true, SCHEDULED_COMMITTED_PAGES, SCHEDULED_COMMITTED_PAGES)).toBe(false);
    expect(shouldYieldSourcePage(batch(false), false, SCHEDULED_COMMITTED_PAGES, SCHEDULED_COMMITTED_PAGES)).toBe(
      false,
    );
    expect(shouldYieldSourcePage(batch(false), true, 1000)).toBe(false);
  });

  it('treats a zero, negative or fractional budget as no budget, and never yields on a non-batch envelope', () => {
    for (const budget of [0, -1, 1.5, Number.NaN])
      expect(shouldYieldSourcePage(batch(false), true, 100, budget)).toBe(false);
    const other = { type: 'snapshot', mutations: [], terminal: false } as unknown as SourceEnvelope;
    expect(shouldYieldSourcePage(other, true, 100, 1)).toBe(false);
  });
});
