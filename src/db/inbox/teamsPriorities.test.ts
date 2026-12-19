/**
 * Teams priority decisions on the shared owners (unify-teams-shared-surfaces 5.5): a Teams message is scored through
 * inbox_priority_answers and its decision cache like any other record, with its own consent, budget and mode revision.
 */
import { TEAMS_ACCOUNT_OF_KEY, commitTeamsPage, teamsRecordId, teamsTestMessage } from '../testing/teams';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setTeamsConversationAttention } from '../teams/teamsAttention';
import { setDefaultLevels } from '../contacts/contactGroups';
import { readTeamsPriorityHistory } from './teamsPriorityHistory';
import {
  addPriority,
  editPriorityText,
  priorityContextSettings,
  setPriorityContextSettings,
  setPriorityMatchingOn,
} from './priorities';
import {
  priorityRankingCorpus,
  priorityEvidencePage,
  invalidatePriorityEvidence,
  preparePriorityInput,
  readRankedDecisionCache,
  suppressDisallowedPriorityHistory,
  writeRankedPriorityAnswers,
} from './priorityAnswers';
import { setMessageAttention } from './inboxAttention';
import { listInboxConversations } from './inboxConversations';

let db: Db;
const account = '11111111-1111-1111-1111-111111111111:ada@contoso.test';
const other = '22222222-2222-2222-2222-222222222222:ada@contoso.test';
const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

function addAccount(key: string) {
  db.prepare(
    "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
  ).run(key, key.split(':')[1], key.split(':')[0]);
  db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(key);
}

function add(
  key: string,
  conversation: string,
  kind: 'direct' | 'channel',
  messages: Array<{ id: string; at: number; parent?: string | null; own?: boolean }>,
) {
  commitTeamsPage(db, key, {
    conversations: [{ id: conversation, kind, name: conversation, ...(kind === 'channel' ? { teamId: 'team' } : {}) }],
    messages: messages.map((m) =>
      teamsTestMessage(conversation, m.id, m.at, {
        author: m.own ? 'me' : 'sender',
        body: m.id,
        parent: m.parent ?? null,
        ...(m.own === undefined ? {} : { own: m.own }),
      }),
    ),
  });
}
/** The Teams records' rows of the shared answer and decision cache tables. */
const teamsAnswers = () =>
  db
    .prepare(
      "SELECT count(*) FROM inbox_priority_answers a JOIN source_records r ON r.id=a.record_id WHERE r.kind='teams'",
    )
    .pluck()
    .get();
const teamsCaches = () =>
  db
    .prepare(
      "SELECT count(*) FROM inbox_priority_decision_cache c JOIN source_records r ON r.id=c.record_id WHERE r.kind='teams'",
    )
    .pluck()
    .get();
const record = (key: string, conversation: string, message: string) => teamsRecordId(db, key, conversation, message);
/** Prioritized's rows of one bucket: their conversation identities, with each row's priority group. */
const bucket = (name: 'attention' | 'caught-up' | 'muted') =>
  listInboxConversations(db, { limit: 25, mode: 'prioritized', bucket: name }, NOW).rows.map((row) => [
    row.conversation.identity.id,
    row.priorityGroup?.id ?? null,
  ]);

beforeEach(() => {
  db = open(':memory:');
  addAccount(account);
  addAccount(other);
  setDefaultLevels(db, { unknown: 'usual' }, 0);
});

it('removes Teams scores after priority text or conversation attention changes', () => {
  const priority = addPriority(db, 1, 'Launch', NOW - 1000);
  setMessageAttention(db, 'direct', 'all', 'priorities');
  add(account, 'dm', 'direct', [{ id: 'target', at: NOW, own: false }]);
  const id = priorityRankingCorpus(db, NOW).targets.find((row) => row.id === record(account, 'dm', 'target'))!.id;
  const score = () => {
    const input = preparePriorityInput(db, id, NOW, 8500);
    expect(input.kind).toBe('text');
    if (input.kind === 'text')
      expect(
        writeRankedPriorityAnswers(
          db,
          [{ recordId: id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
          NOW,
          input,
        ),
      ).toBe(true);
  };
  score();
  expect(teamsAnswers()).toBe(1);
  editPriorityText(db, priority.id, 'New launch', NOW + 1);
  expect(teamsAnswers()).toBe(0);
  setTeamsConversationAttention(db, account, 'dm', 'never', NOW + 2);
  expect(priorityRankingCorpus(db, NOW).targets.some((row) => row.id === id)).toBe(false);
});

it('refreshes a saved Teams score after Contact attention makes its evidence ineligible', () => {
  const priority = addPriority(db, 1, 'Launch', NOW - 1000);
  setMessageAttention(db, 'direct', 'all', 'priorities');
  add(account, 'dm', 'direct', [{ id: 'target', at: NOW, own: false }]);
  const id = priorityRankingCorpus(db, NOW).targets.find((row) => row.id === record(account, 'dm', 'target'))!.id;
  const input = preparePriorityInput(db, id, NOW, 8500);
  if (input.kind !== 'text') throw Error('expected Teams input');
  writeRankedPriorityAnswers(
    db,
    [{ recordId: id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
    NOW,
    input,
  );
  const checked = priorityEvidencePage(db, NOW, '');
  expect(priorityEvidencePage(db, NOW, '', checked.scope).changes).toEqual([]);
  setDefaultLevels(db, { unknown: 'quiet' }, NOW + 1);
  const page = priorityEvidencePage(db, NOW, '', checked.scope);
  expect(page.changes).toContainEqual(expect.objectContaining({ recordId: id, suppress: true }));
  expect(invalidatePriorityEvidence(db, page, NOW)).toMatchObject({ removed: true, stale: false });
  expect(teamsAnswers()).toBe(0);
});

it('refreshes Teams decisions in bounded pages', () => {
  const priority = addPriority(db, 1, 'Launch', NOW - 1000);
  setMessageAttention(db, 'direct', 'all', 'priorities');
  add(
    account,
    'dm',
    'direct',
    Array.from({ length: 33 }, (_, i) => ({
      id: `target-${i}`,
      at: NOW - i,
      own: false,
    })),
  );
  const ids = priorityRankingCorpus(db, NOW).targets.map((row) => row.id);
  expect(ids).toHaveLength(33);
  for (const id of ids) {
    const input = preparePriorityInput(db, id, NOW, 8500);
    if (input.kind !== 'text') throw Error('expected Teams input');
    writeRankedPriorityAnswers(
      db,
      [{ recordId: id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
      NOW,
      input,
    );
  }
  setDefaultLevels(db, { unknown: 'quiet' }, NOW + 1);
  const first = priorityEvidencePage(db, NOW, '');
  expect(first.changes).toHaveLength(32);
  expect(first.next).not.toBeNull();
  expect(invalidatePriorityEvidence(db, first, NOW).removed).toBe(true);
  const second = priorityEvidencePage(db, NOW, first.next!);
  expect(second.changes).toHaveLength(1);
  expect(second.next).toBeNull();
  expect(invalidatePriorityEvidence(db, second, NOW).removed).toBe(true);
  expect(teamsAnswers()).toBe(0);
});
afterEach(() => db.close());

it('keeps Teams context and sent replies off until separate consent is saved', () => {
  expect(priorityContextSettings(db)).toMatchObject({
    teamsHistoryEnabled: false,
    teamsIncludeSentReplies: false,
    teamsModeRevision: 0,
  });
  setPriorityContextSettings(db, { teamsIncludeSentReplies: true });
  expect(priorityContextSettings(db).teamsModeRevision).toBe(0);
  setPriorityContextSettings(db, { teamsHistoryEnabled: true });
  expect(priorityContextSettings(db).teamsModeRevision).toBe(1);
  const narrowed: number[] = [];
  setPriorityContextSettings(db, { teamsIncludeSentReplies: false }, () => narrowed.push(1));
  expect(narrowed).toEqual([1]);
  expect(priorityContextSettings(db).teamsModeRevision).toBe(2);
});

it('uses only verified earlier direct turns in the same tenant, within 168 hours and at most 20', () => {
  const rows = Array.from({ length: 22 }, (_, i) => ({ id: `earlier-${i}`, at: NOW - 22_000 + i * 1000, own: false }));
  add(account, 'dm', 'direct', [
    ...rows,
    { id: 'target', at: NOW, own: false },
    { id: 'later', at: NOW + 1, own: false },
  ]);
  add(other, 'dm', 'direct', [{ id: 'other', at: NOW - 1, own: false }]);
  expect(readTeamsPriorityHistory(db, { account, conversation: 'dm', message: 'target' }, false, NOW)).toEqual([]);
  setPriorityContextSettings(db, { teamsHistoryEnabled: true });
  expect(
    readTeamsPriorityHistory(db, { account, conversation: 'dm', message: 'target' }, false, NOW).map((r) => r.id),
  ).toEqual(rows.slice(2).map((r) => r.id));
  db.prepare(
    `UPDATE teams_messages SET timestamp=? WHERE account_id=${TEAMS_ACCOUNT_OF_KEY} AND conversation=? AND message=?`,
  ).run(NOW - 168 * HOUR - 1, account, 'dm', 'earlier-21');
  expect(
    readTeamsPriorityHistory(db, { account, conversation: 'dm', message: 'target' }, false, NOW).map((r) => r.id),
  ).not.toContain('earlier-21');
});

it('isolates rooted threads and excludes unverified or unapproved sent replies', () => {
  add(account, 'channel', 'channel', [
    { id: 'root', at: NOW - 4000, own: false },
    { id: 'reply', at: NOW - 3000, parent: 'root', own: false },
    { id: 'sent', at: NOW - 2000, parent: 'root', own: true },
    { id: 'unknown', at: NOW - 1000, parent: 'root' },
    { id: 'target', at: NOW, parent: 'root', own: false },
    { id: 'other-root', at: NOW - 500, own: false },
  ]);
  const target = { account, conversation: 'channel', message: 'target' };
  setPriorityContextSettings(db, { teamsHistoryEnabled: true });
  expect(readTeamsPriorityHistory(db, target, false, NOW).map((r) => r.id)).toEqual(['root', 'reply']);
  expect(readTeamsPriorityHistory(db, target, true, NOW).map((r) => r.id)).toEqual(['root', 'reply']);
  setPriorityContextSettings(db, { teamsIncludeSentReplies: true });
  expect(readTeamsPriorityHistory(db, target, true, NOW).map((r) => r.id)).toEqual(['root', 'reply', 'sent']);
  setPriorityContextSettings(db, { teamsHistoryEnabled: false });
  expect(readTeamsPriorityHistory(db, target, true, NOW)).toEqual([]);
  setPriorityContextSettings(db, { teamsHistoryEnabled: true });
  setTeamsConversationAttention(db, account, 'channel', 'never', NOW);
  expect(readTeamsPriorityHistory(db, target, true, NOW)).toEqual([]);
  setTeamsConversationAttention(db, account, 'channel', null, NOW);
  setDefaultLevels(db, { unknown: 'quiet' }, NOW);
  expect(readTeamsPriorityHistory(db, target, true, NOW)).toEqual([]);
  setDefaultLevels(db, { unknown: 'usual' }, NOW);
  db.prepare(
    `UPDATE teams_conversations SET accessible=0 WHERE account_id=${TEAMS_ACCOUNT_OF_KEY} AND conversation='channel'`,
  ).run(account);
  expect(readTeamsPriorityHistory(db, target, true, NOW)).toEqual([]);
});

it('scores eligible Teams messages through the ranked corpus and hides revoked context decisions', () => {
  addPriority(db, 1, 'Resolve launch', NOW - 1000);
  setMessageAttention(db, 'direct', 'all', 'priorities');
  add(account, 'dm', 'direct', [
    { id: 'earlier', at: NOW - 1000, own: false },
    { id: 'sent', at: NOW - 500, own: true },
    { id: 'target', at: NOW, own: false },
  ]);
  add(other, 'dm', 'direct', [{ id: 'other-target', at: NOW, own: false }]);
  const corpus = priorityRankingCorpus(db, NOW);
  const target = corpus.targets.find((row) => row.id === record(account, 'dm', 'target'));
  expect(target).toBeDefined();
  const input = preparePriorityInput(db, target!.id, NOW, 8500);
  expect(input.kind).toBe('text');
  if (input.kind !== 'text') return;
  expect(input.text).toContain('target');
  expect(input.text).not.toContain('earlier');
  setPriorityContextSettings(db, { teamsHistoryEnabled: true });
  const grounded = preparePriorityInput(db, target!.id, NOW, 8500);
  expect(grounded.kind).toBe('text');
  if (grounded.kind !== 'text') return;
  expect(grounded.text).toContain('earlier');
  expect(grounded.text).not.toContain('sent');
  const priority = corpus.priorities[0]!;
  setPriorityMatchingOn(db, true);
  expect(
    writeRankedPriorityAnswers(
      db,
      [{ recordId: target!.id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
      NOW,
      grounded,
      { key: 'teams-test', scores: { [priority.id]: 0.9 } },
    ),
  ).toBe(true);
  expect(
    readRankedDecisionCache(db, [
      {
        recordId: target!.id,
        key: 'teams-test',
        modeRevision: grounded.evidence!.modeRevision,
        evidenceSignature: grounded.evidence!.signature,
      },
    ])[target!.id]?.stored,
  ).toEqual({ [priority.id]: 0.9 });
  expect(bucket('attention')).toContainEqual(['dm', priority.id]);
  db.prepare(
    `UPDATE teams_messages SET revision=revision+1,
    payload=json_set(payload,'$.message.body','edited earlier')
    WHERE account_id=${TEAMS_ACCOUNT_OF_KEY} AND conversation='dm' AND message='earlier'`,
  ).run(account);
  expect(teamsAnswers()).toBe(0);
  expect(bucket('attention').map(([id]) => id)).not.toContain('dm');
  const fresh = preparePriorityInput(db, target!.id, NOW, 8500);
  expect(fresh.kind).toBe('text');
  if (fresh.kind !== 'text') return;
  expect(
    writeRankedPriorityAnswers(
      db,
      [{ recordId: target!.id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
      NOW,
      fresh,
      { key: 'teams-edited', scores: { [priority.id]: 0.9 } },
    ),
  ).toBe(true);
  expect(teamsCaches()).toBe(1);
  setPriorityContextSettings(db, { teamsHistoryEnabled: false }, () => suppressDisallowedPriorityHistory(db, NOW));
  expect(teamsAnswers()).toBe(0);
  expect(teamsCaches()).toBe(0);
  expect(
    writeRankedPriorityAnswers(
      db,
      [{ recordId: target!.id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
      NOW,
      fresh,
    ),
  ).toBe(false);
  expect(bucket('attention').map(([id]) => id)).not.toContain('dm');
});

// Value: protects=a Teams conversation takes its place in each Prioritized section by the shared rules, with its
// priority group; fails_when=Teams rows are left out of Prioritized or a Teams match has no group; why_new=5.5
it('lists Teams rows in Needs your attention with a priority group, For your information and Muted by rule', () => {
  const priority = addPriority(db, 1, 'Launch', NOW - 1000);
  setPriorityMatchingOn(db, true);
  setMessageAttention(db, 'direct', 'all', 'priorities');
  add(account, 'matched', 'direct', [{ id: 'm', at: NOW - 3000, own: false }]);
  add(account, 'calm', 'direct', [{ id: 'c', at: NOW - 2000, own: false }]);
  add(account, 'quiet', 'direct', [{ id: 'q', at: NOW - 1000, own: false }]);
  setTeamsConversationAttention(db, account, 'quiet', 'never', NOW);
  const id = record(account, 'matched', 'm');
  const input = preparePriorityInput(db, id, NOW, 8500);
  if (input.kind !== 'text') throw Error('expected Teams input');
  writeRankedPriorityAnswers(
    db,
    [{ recordId: id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
    NOW,
    input,
  );
  expect(bucket('attention')).toEqual([['matched', priority.id]]);
  expect(bucket('caught-up')).toEqual([['calm', null]]);
  expect(bucket('muted')).toEqual([['quiet', null]]);
});

// Value: protects=the Teams and Slack consent modes stay independent in the one answer table; fails_when=a Slack mode
// change removes or hides a Teams answer, or a Teams mode change removes a Slack answer; why_new=5.5 folds the tables
it('keeps Teams answers through a Slack mode change and Slack answers through a Teams mode change', () => {
  const priority = addPriority(db, 1, 'Launch', NOW - 1000);
  setMessageAttention(db, 'direct', 'all', 'priorities');
  add(account, 'dm', 'direct', [{ id: 'target', at: NOW, own: false }]);
  const id = record(account, 'dm', 'target');
  const input = preparePriorityInput(db, id, NOW, 8500);
  if (input.kind !== 'text') throw Error('expected Teams input');
  writeRankedPriorityAnswers(
    db,
    [{ recordId: id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
    NOW,
    input,
  );
  const slack = seedRecord(db, 'slack', 'slack-target');
  db.prepare('INSERT INTO inbox_priority_answers(record_id,priority_id,probability,answered_at) VALUES(?,?,0.9,?)').run(
    slack.id,
    priority.id,
    NOW,
  );
  const slackAnswers = () =>
    db.prepare('SELECT count(*) FROM inbox_priority_answers WHERE record_id=?').pluck().get(slack.id);
  setPriorityContextSettings(db, { historyEnabled: true }, () => suppressDisallowedPriorityHistory(db, NOW));
  setPriorityContextSettings(db, { historyEnabled: false }, () => suppressDisallowedPriorityHistory(db, NOW));
  expect(teamsAnswers()).toBe(1);
  expect(
    readRankedDecisionCache(db, [
      { recordId: id, key: 'none', modeRevision: input.evidence!.modeRevision, evidenceSignature: null },
    ]),
  ).toEqual({});
  setPriorityContextSettings(db, { teamsHistoryEnabled: true }, () => suppressDisallowedPriorityHistory(db, NOW));
  expect(slackAnswers()).toBe(1);
  // The Teams mode moved: the earlier Teams decision no longer counts, so the message is scored again.
  expect(teamsAnswers()).toBe(0);
});
