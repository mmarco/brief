/**
 * Which selected Slack conversations a check walks (add-slack-source, D119,
 * source-sync "Quiet workspace"): a finished walk is recorded against Slack's
 * `latest`, so a conversation whose walk imported nothing is not walked again
 * until client.counts reports newer activity.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  applySlackCounts,
  catalogEntry,
  party,
  slackHarness,
  slackMessage,
  walkedThrough,
  WINDOW_START,
  type SlackHarness,
} from '../testing/slack';
import {
  clearSlackConversationRefusal,
  clearSlackProfilesDue,
  markSlackConversationRefused,
  markSlackImported,
  markSlackProfilesDue,
  markSlackUnavailable,
  markSlackWalkProgress,
  setSlackSelection,
  slackConversation,
  slackConversationsToWalk,
  slackFirstImportDone,
  slackImportedConversationIds,
  slackProfilesDueConversationIds,
  slackRefusalBackoffMs,
  slackRefusedConversations,
  upsertSlackCatalog,
  SLACK_REFUSED_SET_ASIDE,
  SLACK_UNAVAILABLE_RETRY_MS,
} from './slackConversations';

const NOW = Date.UTC(2026, 8, 20);
let t: SlackHarness | null = null;
afterEach(() => {
  t?.db.close();
  t = null;
});

function setup(latest: string | null): SlackHarness {
  t = slackHarness([catalogEntry('C4QUIET', 'channel', { latest })]);
  setSlackSelection(t.db, t.account, [{ conversationId: 'C4QUIET', selected: true }], NOW);
  return t;
}
const toWalk = (h: SlackHarness): string[] =>
  slackConversationsToWalk(h.db, h.account, NOW).map((c) => c.conversation_id);
const counts = (h: SlackHarness, latest: string): void =>
  applySlackCounts(h.db, h.account, [{ conversationId: 'C4QUIET', lastRead: latest, latest, mentionCount: 0 }], NOW);

describe('Slack conversations to walk', () => {
  it('walks a conversation with nothing in the window once, then not again until Slack reports newer activity', () => {
    const h = setup('1600000000.000100');
    expect(toWalk(h)).toEqual(['C4QUIET']);
    // Its only message is older than the window: the walk imports nothing.
    walkedThrough(h.db, h.account, 'C4QUIET', { now: NOW });
    expect(toWalk(h)).toEqual([]);
    counts(h, '1600000000.000100');
    expect(toWalk(h)).toEqual([]);
    counts(h, '1758300000.000100');
    expect(toWalk(h)).toEqual(['C4QUIET']);
    walkedThrough(h.db, h.account, 'C4QUIET', { imported: '1758300000.000100', now: NOW });
    expect(toWalk(h)).toEqual([]);
  });

  it('does not walk again when the newest message Slack reports is not one the walk imported', () => {
    const h = setup('1758300000.000900');
    walkedThrough(h.db, h.account, 'C4QUIET', { imported: '1758300000.000100', now: NOW });
    expect(toWalk(h)).toEqual([]);
  });

  it('walks again once Slack first reports a newest message for a conversation it reported none for', () => {
    const h = setup(null);
    walkedThrough(h.db, h.account, 'C4QUIET', { now: NOW });
    expect(toWalk(h)).toEqual([]);
    counts(h, '1758300000.000100');
    expect(toWalk(h)).toEqual(['C4QUIET']);
  });

  it('keeps walking a conversation that has not reached the window yet', () => {
    const h = setup('1758300000.000100');
    walkedThrough(h.db, h.account, 'C4QUIET', {
      imported: '1758300000.000100',
      reached: false,
      oldest: '1758300000.000100',
      now: NOW,
    });
    expect(toWalk(h)).toEqual(['C4QUIET']);
  });
});

describe("a walk that did not read Slack's newest messages", () => {
  // Value: protects=a walk that did not read Slack's newest messages (one continuing below an earlier cut, or a catch-up cut short) leaves walked_latest where it was, so a newer `latest` is still walked; fails_when=markSlackWalkProgress substitutes Slack's `latest` (or anything) for a walk that reported none; why_new=e1d080e1 review (the walk marks moved to the walk's own progress); seam=none
  it('leaves walked_latest alone, so what arrived meanwhile is still walked', () => {
    const h = setup('1758300000.000500');
    walkedThrough(h.db, h.account, 'C4QUIET', { imported: '1758300000.000500', now: NOW });
    expect(toWalk(h)).toEqual([]);
    counts(h, '1758300000.000900');
    markSlackWalkProgress(
      h.db,
      h.account,
      'C4QUIET',
      { oldest: null, newest: null, latest: null, importSince: '1758300000.000100' },
      NOW,
    );
    markSlackImported(h.db, h.account, 'C4QUIET', '1758300000.000700', '1758300000.000100', NOW);
    expect(slackConversation(h.db, h.account, 'C4QUIET')).toMatchObject({
      walked_latest: '1758300000.000500',
      walked_newest: '1758300000.000500',
    });
    expect(toWalk(h)).toEqual(['C4QUIET']);
  });
});

describe('the catalog upsert', () => {
  // Value: protects=the catalog read every 30 s rewrites only conversations that changed (no write per row per check); fails_when=the ON CONFLICT update has no WHERE, or its WHERE misses a column so a real change is dropped; why_new=review finding on add-slack-source; seam=none
  it('leaves an unchanged row alone and rewrites one whose catalog changed', () => {
    const rows = [
      catalogEntry('C1', 'channel', {
        latest: '1758300000.000100',
        lastRead: '1758200000.000100',
        priority: 0.5,
        starred: true,
      }),
      catalogEntry('D1', 'im', { dmUserId: 'U1ANA', memberCount: null }),
    ];
    t = slackHarness(rows);
    const h = t;
    const total = (): number => h.db.prepare('SELECT total_changes()').pluck().get() as number;
    const stamp = (id: string): number => slackConversation(h.db, h.account, id)!.updated_at;
    const before = { C1: stamp('C1'), D1: stamp('D1') };
    let changes = total();
    upsertSlackCatalog(h.db, h.account, rows, NOW + 60_000);
    expect(total() - changes).toBe(0);
    expect({ C1: stamp('C1'), D1: stamp('D1') }).toEqual(before);
    // A read that brings no name, DM partner or counts (null) keeps what is stored: still nothing to write.
    upsertSlackCatalog(h.db, h.account, [{ ...rows[0]!, name: '', latest: null, lastRead: null }], NOW + 60_000);
    expect(total() - changes).toBe(0);
    // Slack moved the read point: that row only.
    changes = total();
    upsertSlackCatalog(h.db, h.account, [{ ...rows[0]!, lastRead: '1758300000.000100' }, rows[1]!], NOW + 120_000);
    // The catalog write also advances its account's attention generation.
    expect(total() - changes).toBe(2);
    expect(slackConversation(h.db, h.account, 'C1')).toMatchObject({
      last_read: '1758300000.000100',
      updated_at: NOW + 120_000,
    });
    expect(stamp('D1')).toBe(before.D1);
  });

  // Value: protects=the first import's profiles pass reads the people of every conversation a walk committed a mark for, and no other; fails_when=the moved query drops the imported_mark test or another account's rows leak in; why_new=the query moved from the driver into this module; seam=none
  it('lists the conversations Brief imported from', () => {
    t = slackHarness([catalogEntry('C1', 'channel'), catalogEntry('C2', 'channel'), catalogEntry('D1', 'im')]);
    walkedThrough(t.db, t.account, 'D1', { imported: '1758300000.000100', now: NOW });
    walkedThrough(t.db, t.account, 'C2', { now: NOW });
    walkedThrough(t.db, t.account, 'C1', { imported: '1758300000.000200', reached: false, now: NOW });
    expect(slackImportedConversationIds(t.db, t.account)).toEqual(['C1', 'D1']);
  });

  // Value: protects=a conversation's people stay due from its import until a profiles pass covers it, keeping the first time it became due; fails_when=a later import moves the mark, clearing touches conversations the pass did not cover, or the list leaks another account's rows; why_new=migration 060 adds the mark (pass-2 review of add-slack-source); seam=none
  it("keeps a conversation's profiles due from its import until a profiles pass covers it", () => {
    t = slackHarness([catalogEntry('C1', 'channel'), catalogEntry('C2', 'channel'), catalogEntry('D1', 'im')]);
    expect(slackProfilesDueConversationIds(t.db, t.account)).toEqual([]);
    markSlackProfilesDue(t.db, t.account, 'D1', NOW);
    markSlackProfilesDue(t.db, t.account, 'C2', NOW + 1);
    markSlackProfilesDue(t.db, t.account, 'D1', NOW + 2);
    expect(slackConversation(t.db, t.account, 'D1')?.profiles_due_at).toBe(NOW);
    expect(slackProfilesDueConversationIds(t.db, t.account)).toEqual(['C2', 'D1']);
    expect(slackProfilesDueConversationIds(t.db, 'slack:T0OTHER:U0OTHER')).toEqual([]);
    clearSlackProfilesDue(t.db, t.account, ['D1', 'C1']);
    expect(slackProfilesDueConversationIds(t.db, t.account)).toEqual(['C2']);
  });
});

describe("the walk's own marks", () => {
  // Value: protects=a cut-short walk resumes below the oldest point the walk itself read, never below a thread parent a late-reply read brought, and a conversation reaches the window only once its walk read down to the import's start; fails_when=walked_oldest moves up, is set from anything but the walk's progress, or markSlackImported marks the window reached before walked_oldest is at or below the import's start; why_new=pass-3 review finding (CRITICAL) on add-slack-source, reworked for the e1d080e1 review (marks saved from the walk, before the import); seam=none
  it("walked_oldest only moves down, only from the walk, and the window is reached once the walk read down to the import's start", () => {
    const h = setup('1758300000.000900');
    const walk = (oldest: string | null): void =>
      markSlackWalkProgress(
        h.db,
        h.account,
        'C4QUIET',
        { oldest, newest: null, latest: null, importSince: WINDOW_START },
        NOW,
      );
    walk('1758200000.000100');
    expect(slackConversation(h.db, h.account, 'C4QUIET')?.walked_oldest).toBe('1758200000.000100');
    // A thread parent older than it, imported by a late-reply read, is held but is no walked point.
    h.send([
      slackMessage({
        conversation: 'C4QUIET',
        ts: '1758100000.000100',
        threadTs: '1758100000.000100',
        replyCount: 1,
        from: party('U1ANA'),
      }),
    ]);
    expect(slackConversation(h.db, h.account, 'C4QUIET')?.walked_oldest).toBe('1758200000.000100');
    // A walk that read nothing new, or one that reports a higher point, never moves it up.
    walk(null);
    walk('1758250000.000100');
    expect(slackConversation(h.db, h.account, 'C4QUIET')?.walked_oldest).toBe('1758200000.000100');
    // Its import is not the window reached: the walk stopped above the window start.
    markSlackImported(h.db, h.account, 'C4QUIET', '1758300000.000900', WINDOW_START, NOW);
    expect(slackConversation(h.db, h.account, 'C4QUIET')?.reached_window).toBe(0);
    walk(WINDOW_START);
    expect(slackConversation(h.db, h.account, 'C4QUIET')?.reached_window).toBe(0);
    markSlackImported(h.db, h.account, 'C4QUIET', null, WINDOW_START, NOW);
    expect(slackConversation(h.db, h.account, 'C4QUIET')).toMatchObject({
      reached_window: 1,
      walked_oldest: WINDOW_START,
      imported_mark: '1758300000.000900',
    });
  });

  // Value: protects=what a walk wrote stays owed to Brief's import (the conversation is planned again without a changed `latest`) until an import from that point or earlier finishes, and the walk's top and `latest` only move on; fails_when=import_since is not set by the walk's progress, is cleared by an import that started later, is not planned by slackConversationsToWalk, or walked_newest / walked_latest move back; why_new=e1d080e1 review (CRITICAL: an import cut short at the page budget lost the walk's progress); seam=none
  it("keeps the import owed until an import covers it, and moves the walk's top only up", () => {
    const h = setup('1758300000.000900');
    walkedThrough(h.db, h.account, 'C4QUIET', { imported: '1758300000.000900', now: NOW });
    expect(toWalk(h)).toEqual([]);
    const progress = (importSince: string, newest: string | null, latest: string | null): void =>
      markSlackWalkProgress(h.db, h.account, 'C4QUIET', { oldest: null, newest, latest, importSince }, NOW);
    // A catch-up walked (Slack's latest unchanged since), and its import yielded: owed, so planned again.
    progress('1758100000.000000', '1758300000.000900', '1758300000.000900');
    progress('1758200000.000000', '1758200000.000100', '1758200000.000100');
    expect(slackConversation(h.db, h.account, 'C4QUIET')).toMatchObject({
      import_since: '1758100000.000000',
      walked_newest: '1758300000.000900',
      walked_latest: '1758300000.000900',
    });
    expect(toWalk(h)).toEqual(['C4QUIET']);
    // An import from a later point does not cover it; one from it does.
    markSlackImported(h.db, h.account, 'C4QUIET', '1758300000.000900', '1758200000.000000', NOW);
    expect(slackConversation(h.db, h.account, 'C4QUIET')?.import_since).toBe('1758100000.000000');
    markSlackImported(h.db, h.account, 'C4QUIET', '1758300000.000900', '1758100000.000000', NOW);
    expect(slackConversation(h.db, h.account, 'C4QUIET')?.import_since).toBeNull();
    expect(toWalk(h)).toEqual([]);
  });
});

describe('a conversation found unavailable', () => {
  // Value: protects=a conversation the helper found unavailable stays unavailable across catalog reads that merely list the user as a member (every DM and group DM, and every conversation only client.counts reports, reads as one), is walked again when the user rejoins a channel (member 0 → 1), and is retried once a week; fails_when=any catalog read listing the user as a member clears unavailable_at (a refused DM re-walked at every catalog read), a rejoin does not clear it, the weekly retry is missing, or the unchanged-row WHERE skips the clearing update; why_new=e1d080e1 adversarial review (the newer-read rule cleared a permanently unavailable DM every 6 hours); seam=none
  it('stays unavailable while the catalog only lists the user as a member, and is walked again on a rejoin or a week on', () => {
    const rows = [
      catalogEntry('D1', 'im', { latest: '1758300000.000100' }),
      catalogEntry('C1', 'channel', { latest: '1758300000.000100' }),
    ];
    t = slackHarness(rows);
    const h = t;
    setSlackSelection(h.db, h.account, [{ conversationId: 'C1', selected: true }], NOW);
    markSlackUnavailable(h.db, h.account, 'D1', NOW + 10);
    markSlackUnavailable(h.db, h.account, 'C1', NOW + 10);
    expect(toWalk(h)).toEqual([]);
    expect(slackFirstImportDone(h.db, h.account)).toBe(true);
    // Catalog reads within the week, the user still a member: no news, nothing written.
    const total = (): number => h.db.prepare('SELECT total_changes()').pluck().get() as number;
    const changes = total();
    upsertSlackCatalog(h.db, h.account, rows, NOW + 20);
    upsertSlackCatalog(h.db, h.account, rows, NOW + 10 + SLACK_UNAVAILABLE_RETRY_MS - 1);
    expect(total() - changes).toBe(0);
    expect(toWalk(h)).toEqual([]);
    // The user leaves #C1 and rejoins it: walked again; the DM stays unavailable.
    upsertSlackCatalog(h.db, h.account, [{ ...rows[1]!, member: false }], NOW + 30);
    expect(slackConversation(h.db, h.account, 'C1')?.unavailable_at).toBe(NOW + 10);
    upsertSlackCatalog(h.db, h.account, rows, NOW + 40);
    expect(slackConversation(h.db, h.account, 'C1')?.unavailable_at).toBeNull();
    expect(slackConversation(h.db, h.account, 'D1')?.unavailable_at).toBe(NOW + 10);
    expect(toWalk(h)).toEqual(['C1']);
    expect(slackFirstImportDone(h.db, h.account)).toBe(false);
    // A week after the finding, the DM is tried again.
    upsertSlackCatalog(h.db, h.account, rows, NOW + 10 + SLACK_UNAVAILABLE_RETRY_MS);
    expect(slackConversation(h.db, h.account, 'D1')?.unavailable_at).toBeNull();
    expect(toWalk(h).sort()).toEqual(['C1', 'D1']);
  });

  // Value: protects=a conversation the user selects in the picker is tried again even if the helper once found it unavailable, while a deselection leaves the finding alone; fails_when=setSlackSelection does not clear unavailable_at for a selected conversation, or clears it for a deselected one; why_new=pass-3 review finding (CRITICAL) on add-slack-source (the picker showed it selected while nothing ever walked it); seam=none
  it('is tried again when the user selects it in the picker', () => {
    t = slackHarness([
      catalogEntry('C1', 'channel', { latest: '1758300000.000100' }),
      catalogEntry('C2', 'channel', { latest: '1758300000.000100' }),
    ]);
    const h = t;
    setSlackSelection(h.db, h.account, [{ conversationId: 'C1', selected: true }], NOW);
    markSlackUnavailable(h.db, h.account, 'C1', NOW + 10);
    markSlackUnavailable(h.db, h.account, 'C2', NOW + 10);
    setSlackSelection(
      h.db,
      h.account,
      [
        { conversationId: 'C1', selected: true },
        { conversationId: 'C2', selected: false },
      ],
      NOW + 20,
    );
    expect(slackConversation(h.db, h.account, 'C1')?.unavailable_at).toBeNull();
    expect(slackConversation(h.db, h.account, 'C2')?.unavailable_at).toBe(NOW + 10);
    expect(toWalk(h)).toEqual(['C1']);
  });
});

describe('the first import', () => {
  // Value: protects=a first import ends once every selected conversation reached the window, even with profiles still due (each later check's profiles pass covers them), so a big workspace whose first-import profiles pass keeps yielding does not stay 'importing' for good; fails_when=slackFirstImportDone also requires profiles_due_at to be empty; why_new=e1d080e1 adversarial review (the profiles guard could hold the first import open forever); seam=none
  it('is over once every selected conversation reached the window, profiles still due or not', () => {
    const h = setup('1758300000.000100');
    expect(slackFirstImportDone(h.db, h.account)).toBe(false);
    markSlackProfilesDue(h.db, h.account, 'C4QUIET', NOW);
    walkedThrough(h.db, h.account, 'C4QUIET', { imported: '1758300000.000100', now: NOW });
    expect(slackFirstImportDone(h.db, h.account)).toBe(true);
  });
});

describe('a conversation Slack refuses', () => {
  const HOUR = 3_600_000;
  // Value: protects=a refused conversation waits 1 h after one refusal, doubling to at most 24 h, in the plan's SQL exactly as in slackRefusalBackoffMs, and takes no place in a check's plan meanwhile; fails_when=the SQL and the function disagree, the wait does not double or is not capped, or slackConversationsToWalk ignores failed_at; why_new=P1 TODO "one refused conversation blocks every later check"; seam=none
  it('waits out a backoff of 1, 2, 4, 8, 16 and then 24 hours, the same in SQL and in code', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(slackRefusalBackoffMs)).toEqual(
      [1, 2, 4, 8, 16, 24, 24, 24].map((h) => h * HOUR),
    );
    const h = setup('1758300000.000100');
    for (let n = 1; n <= 7; n++) {
      markSlackConversationRefused(h.db, h.account, 'C4QUIET', 'restricted_action', NOW);
      const wait = slackRefusalBackoffMs(n);
      expect(slackConversationsToWalk(h.db, h.account, NOW + wait - 1)).toEqual([]);
      expect(slackConversationsToWalk(h.db, h.account, NOW + wait).map((c) => c.conversation_id)).toEqual(['C4QUIET']);
    }
    expect(slackConversation(h.db, h.account, 'C4QUIET')).toMatchObject({
      failed_at: NOW,
      failure_code: 'restricted_action',
      failure_count: 7,
    });
    clearSlackConversationRefusal(h.db, h.account, 'C4QUIET');
    expect(slackConversation(h.db, h.account, 'C4QUIET')).toMatchObject({
      failed_at: null,
      failure_code: null,
      failure_count: null,
    });
    expect(toWalk(h)).toEqual(['C4QUIET']);
  });

  // Value: protects=a conversation waiting out a refusal whose earlier walk committed pages Brief has not imported yet (import_since) is still listed, so its import (no Slack request) is not held back for hours; one that owes nothing is not; fails_when=slackConversationsToWalk drops every waiting row, import-only ones included; why_new=2026-10-05 review finding: the backoff filter dropped import-only plans; seam=none
  it('lists a waiting conversation only while it owes an import', () => {
    const h = setup('1758300000.000100');
    markSlackConversationRefused(h.db, h.account, 'C4QUIET', 'restricted_action', NOW);
    expect(slackConversationsToWalk(h.db, h.account, NOW + 1)).toEqual([]);
    markSlackWalkProgress(
      h.db,
      h.account,
      'C4QUIET',
      { oldest: '1758200000.000100', newest: null, latest: null, importSince: WINDOW_START },
      NOW,
    );
    expect(slackConversationsToWalk(h.db, h.account, NOW + 1).map((c) => c.conversation_id)).toEqual(['C4QUIET']);
  });

  // Value: protects=the first-import rule: a conversation refused fewer than SLACK_REFUSED_SET_ASIDE times in a row still holds the first import open (a refusal may pass), one refused that many no longer does, and a later finished walk makes it count again; Content lists it with Slack's code; fails_when=slackFirstImportDone waits on a set-aside conversation, ignores a fresh refusal, or slackRefusedConversations omits it; why_new=P1 TODO "one refused conversation blocks every later check"; seam=none
  it('holds the first import open until Slack refused it three times in a row', () => {
    const h = setup('1758300000.000100');
    for (let n = 1; n < SLACK_REFUSED_SET_ASIDE; n++) {
      markSlackConversationRefused(h.db, h.account, 'C4QUIET', 'ekm_access_denied', NOW + n);
      expect(slackFirstImportDone(h.db, h.account)).toBe(false);
    }
    markSlackConversationRefused(h.db, h.account, 'C4QUIET', 'ekm_access_denied', NOW + 9);
    expect(slackFirstImportDone(h.db, h.account)).toBe(true);
    expect(slackRefusedConversations(h.db, h.account)).toEqual([
      {
        conversationId: 'C4QUIET',
        kind: 'channel',
        name: expect.any(String),
        code: 'ekm_access_denied',
        count: 3,
        failedAt: NOW + 9,
      },
    ]);
    clearSlackConversationRefusal(h.db, h.account, 'C4QUIET');
    expect(slackFirstImportDone(h.db, h.account)).toBe(false);
    expect(slackRefusedConversations(h.db, h.account)).toEqual([]);
  });
});

it('preserves native preferences on counts-only discoveries and accepts explicit unstar/unmute', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true, muted: true })]);
  try {
    upsertSlackCatalog(
      h.db,
      h.account,
      [
        catalogEntry('C1', 'channel', { preferencesKnown: false, starred: false, muted: false }),
        catalogEntry('DNEW', 'im', { preferencesKnown: false }),
      ],
      2,
    );
    expect(slackConversation(h.db, h.account, 'C1')).toMatchObject({
      starred: 1,
      muted: 1,
      preferences_acquired_at: expect.any(Number),
    });
    expect(slackConversation(h.db, h.account, 'DNEW')).toMatchObject({
      starred: 0,
      muted: 0,
      preferences_acquired_at: null,
    });
    upsertSlackCatalog(h.db, h.account, [catalogEntry('C1', 'channel', { starred: false, muted: false })], 3);
    expect(slackConversation(h.db, h.account, 'C1')).toMatchObject({ starred: 0, muted: 0 });
  } finally {
    h.db.close();
  }
});
