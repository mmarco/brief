import { describe, expect, it } from 'vitest';
import { REQUESTS } from './contract';

describe('Contact group read contract', () => {
  it.each(['listContactGroups', 'attentionGroups'] as const)('%s accepts one bounded continuation', (name) => {
    const args = REQUESTS[name].args;
    expect(args.safeParse([]).success).toBe(true);
    expect(args.safeParse([{ limit: 50, cursor: 'continuation' }]).success).toBe(true);
    expect(args.safeParse([{ limit: 51 }]).success).toBe(false);
    expect(args.safeParse([{ limit: 0 }]).success).toBe(false);
    expect(args.safeParse([{ cursor: 'x'.repeat(513) }]).success).toBe(false);
    expect(args.safeParse([{ unknown: true }]).success).toBe(false);
  });
});

describe('People and Group suggestion contract (refresh-people-and-suggest-groups D10)', () => {
  it.each(['listPeopleFavoritesPage', 'listContactGroupSuggestions'] as const)(
    '%s accepts one bounded continuation',
    (name) => {
      const args = REQUESTS[name].args;
      expect(args.safeParse([]).success).toBe(true);
      expect(args.safeParse([{ limit: 50, cursor: 'continuation' }]).success).toBe(true);
      expect(args.safeParse([{ limit: 51 }]).success).toBe(false);
      expect(args.safeParse([{ cursor: 'x'.repeat(513) }]).success).toBe(false);
      expect(args.safeParse([{ unknown: true }]).success).toBe(false);
    },
  );

  it('requires every acceptance revision and a request ID', () => {
    const args = REQUESTS.acceptContactGroupSuggestion.args;
    const ok = {
      suggestionId: 's',
      expectedSuggestionRevision: 1,
      expectedDraftRevision: 2,
      expectedContactsRevision: 'abc',
      requestId: 'r',
    };
    expect(args.safeParse([ok]).success).toBe(true);
    for (const key of Object.keys(ok)) {
      const missing: Record<string, unknown> = { ...ok };
      delete missing[key];
      expect(args.safeParse([missing]).success, key).toBe(false);
    }
    expect(args.safeParse([{ ...ok, expectedDraftRevision: 0 }]).success).toBe(false);
    expect(args.safeParse([{ ...ok, groupId: 'x' }]).success).toBe(false);
  });

  it('bounds a draft edit to the review limit and the three priorities', () => {
    const args = REQUESTS.saveContactGroupSuggestionDraft.args;
    expect(
      args.safeParse([{ suggestionId: 's', expectedRevision: 1, patch: { level: 'quiet', add: ['c'] } }]).success,
    ).toBe(true);
    expect(args.safeParse([{ suggestionId: 's', expectedRevision: 1, patch: { level: 'loud' } }]).success).toBe(false);
    expect(
      args.safeParse([
        { suggestionId: 's', expectedRevision: 1, patch: { add: Array.from({ length: 501 }, () => 'c') } },
      ]).success,
    ).toBe(false);
  });

  it('lets a People settings save carry no backend, route or tool choice', () => {
    const args = REQUESTS.saveGroupSuggestionSettings.args;
    expect(args.safeParse([{ enabled: true, instructions: 'x'.repeat(20_000) }]).success).toBe(true);
    expect(args.safeParse([{ consentedRoute: 'anthropic:x' }]).success).toBe(false);
    expect(args.safeParse([{ backend: 'llmapi' }]).success).toBe(false);
  });

  it('declares main-owned writes as effects and display reads as reads', () => {
    for (const name of [
      'saveContactGroupSuggestionDraft',
      'acceptContactGroupSuggestion',
      'dismissContactGroupSuggestion',
      'retryContactGroupSuggestions',
      'saveGroupSuggestionSettings',
    ] as const)
      expect(REQUESTS[name].execution, name).toBe('effect');
    for (const name of ['listPeopleFavoritesPage', 'searchGroupMemberCandidates'] as const)
      expect(REQUESTS[name]).toMatchObject({ execution: 'reader', read: name });
  });
});

describe('People three tabs contract (restructure-people-three-tabs D3, D6-D8)', () => {
  it('lists Contacts by recent order and personal choice, and refuses another order', () => {
    const args = REQUESTS.listContactsPage.args;
    expect(args.safeParse([{ limit: 50, order: 'recent', explicit: true, attention: 'never' }]).success).toBe(true);
    expect(args.safeParse([{ limit: 50, order: 'name' }]).success).toBe(true);
    expect(args.safeParse([{ limit: 50, order: 'group' }]).success).toBe(false);
    expect(args.safeParse([{ limit: 50, explicit: 'yes' }]).success).toBe(false);
    expect(args.safeParse([{ limit: 50, now: 1 }]).success).toBe(false);
  });

  it('bounds the review queue reads', () => {
    expect(REQUESTS.peopleReviewCounts.args.safeParse([]).success).toBe(true);
    const list = REQUESTS.listPeopleReview.args;
    expect(list.safeParse([{ section: 'new-senders', limit: 50 }]).success).toBe(true);
    expect(list.safeParse([{ section: 'same-person', limit: 3, cursor: 'c' }]).success).toBe(true);
    expect(list.safeParse([{ section: 'suggested-groups', limit: 51 }]).success).toBe(false);
    expect(list.safeParse([{ section: 'everyone', limit: 5 }]).success).toBe(false);
    expect(list.safeParse([{ section: 'new-senders', limit: 5, cursor: 'x'.repeat(513) }]).success).toBe(false);
    expect(list.safeParse([{ section: 'new-senders', limit: 5, now: 1 }]).success).toBe(false);
    const item = REQUESTS.peopleReviewItem.args;
    expect(item.safeParse([{ kind: 'name-match', id: 'c2' }]).success).toBe(true);
    const decide = REQUESTS.decideContactNameMatch.args;
    const group = { contactId: 'c1', revision: 'rev', action: 'merge', selected: ['c2', 'c3'] };
    expect(decide.safeParse([group]).success).toBe(true);
    expect(decide.safeParse([{ ...group, selected: ['c1'] }]).success).toBe(false);
    expect(decide.safeParse([{ ...group, selected: ['c1', 'c1'] }]).success).toBe(false);
    expect(decide.safeParse([{ ...group, action: 'dismiss' }]).success).toBe(false);
    expect(decide.safeParse([{ ...group, action: 'dismiss', selected: [] }]).success).toBe(true);
    expect(item.safeParse([{ kind: 'contact', id: 'c1' }]).success).toBe(true);
    expect(item.safeParse([{ kind: 'suggestion', id: 's1' }]).success).toBe(true);
    expect(item.safeParse([{ kind: 'group', id: 'g1' }]).success).toBe(false);
    expect(item.safeParse([{ kind: 'contact', id: 'c1', extra: true }]).success).toBe(false);
  });

  it('bounds the attention preview and the source read', () => {
    const preview = REQUESTS.attentionPreview.args;
    expect(preview.safeParse([{ limit: 3 }]).success).toBe(true);
    expect(preview.safeParse([{ limit: 50, cursor: 'c' }]).success).toBe(true);
    expect(preview.safeParse([{ limit: 50, ids: Array.from({ length: 50 }, (_, i) => `id-${i}`) }]).success).toBe(true);
    expect(preview.safeParse([{ limit: 50, ids: Array.from({ length: 51 }, (_, i) => `id-${i}`) }]).success).toBe(
      false,
    );
    expect(preview.safeParse([{ limit: 10 }]).success).toBe(false);
    expect(preview.safeParse([{ limit: 3, cursor: 'x'.repeat(513) }]).success).toBe(false);
    expect(preview.safeParse([{ limit: 3, now: 1 }]).success).toBe(false);
    expect(REQUESTS.contactAttentionSources.args.safeParse(['contact-1']).success).toBe(true);
    expect(REQUESTS.contactAttentionSources.args.safeParse([]).success).toBe(false);
  });

  it.each([
    'peopleReviewCounts',
    'listPeopleReview',
    'peopleReviewItem',
    'attentionPreview',
    'contactAttentionSources',
  ] as const)('%s runs on the reader lane', (name) => {
    expect(REQUESTS[name].execution).toBe('reader');
  });
});
