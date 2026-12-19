/**
 * add-personal-test-profiles task 8.1: the Content records that the app shows, by source kind. The manifest records
 * them at freeze time with the app's own summaries, and the smoke spec compares the app's summaries with them.
 */
import { describe, expect, it } from 'vitest';
import {
  contentCountsOf,
  inboxCountsOf,
  manifestContentCounts,
  manifestInboxCounts,
  MISSING_CONTENT_COUNTS_MESSAGE,
} from '../../scripts/personal-profiles/contentCounts';
import type { InspectionSummary } from '../../src/shared/web/sourceInspection';

const summary = (fields: Partial<InspectionSummary>): InspectionSummary =>
  ({
    source: 'gmail',
    accountId: 'account-1',
    label: 'Mail',
    count: 0,
    enabled: true,
    phase: 'complete',
    lastSuccess: null,
    lowerBound: null,
    pendingBodies: 0,
    pendingAttachments: 0,
    failedAttachments: 0,
    ...fields,
  }) as InspectionSummary;

describe('contentCountsOf', () => {
  it('adds the current, the Deleted at source and the undated records of every account of a source kind', () => {
    expect(
      contentCountsOf([
        summary({ source: 'gmail', accountId: 'a', count: 3, deletedAtSourceCount: 1 }),
        summary({ source: 'gmail', accountId: 'b', count: 2 }),
        summary({ source: 'apple-calendar', accountId: 'c', count: 4, excludedUnknownDateCount: 2 }),
      ]),
    ).toEqual({ gmail: 6, 'apple-calendar': 6 });
  });

  it('leaves out the placeholder row of a source without an account and a source kind with no records', () => {
    expect(
      contentCountsOf([
        summary({ source: 'slack', accountId: null, count: 0 }),
        summary({ source: 'teams', accountId: 'd', count: 0 }),
      ]),
    ).toEqual({});
  });
});

describe('inboxCountsOf', () => {
  it('counts the Inbox feed rows by source kind', () => {
    expect(inboxCountsOf(['slack', 'gmail', 'gmail'])).toEqual({ gmail: 2, slack: 1 });
    expect(inboxCountsOf([])).toEqual({});
  });
});

describe('manifestContentCounts', () => {
  it('returns the counts of a manifest that has them', () => {
    expect(manifestContentCounts({ contentBySourceKind: { gmail: 4 } })).toEqual({ gmail: 4 });
  });

  it('refuses a manifest of an earlier build and names the setup routine', () => {
    expect(() => manifestContentCounts({})).toThrow(MISSING_CONTENT_COUNTS_MESSAGE);
    expect(MISSING_CONTENT_COUNTS_MESSAGE).toMatch(/npm run test:personal:setup/);
  });

  it('gives the Inbox counts of a manifest, or the same refusal without them', () => {
    expect(manifestInboxCounts({ inboxBySourceKind: { slack: 2 } })).toEqual({ slack: 2 });
    expect(() => manifestInboxCounts({ contentBySourceKind: { gmail: 4 } })).toThrow(MISSING_CONTENT_COUNTS_MESSAGE);
  });
});
