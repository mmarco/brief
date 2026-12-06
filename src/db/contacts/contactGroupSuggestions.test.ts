/**
 * Group suggestion review state and atomic acceptance (refresh-people-and-suggest-groups D7, D8). Suggestions and
 * drafts are not Contact Groups: only acceptance creates an ordinary local Group, in one transaction.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setSourceEnabled } from '../source/sourceAccounts';
import { addToGroup, createGroup, effectiveLevelOf, listGroups, setGroupLevel } from './contactGroups';
import { insertCreatedContact, setContactAttention, setContactHidden } from './contactProfiles';
import {
  acceptContactGroupSuggestion,
  createGroupSuggestionRun,
  dismissContactGroupSuggestion,
  getContactGroupSuggestion,
  GroupSuggestionRepositoryError,
  listContactGroupSuggestions,
  publishGroupSuggestions,
  saveContactGroupSuggestionDraft,
  searchGroupMemberCandidates,
} from './contactGroupSuggestions';

const NOW = 1_800_000_000_000;
const COVERAGE = {
  windowDays: 90,
  windowFrom: NOW - 90 * 86_400_000,
  windowTo: NOW,
  eligibleConversations: 3,
  selectedConversations: 3,
  selectedRecords: 3,
  omittedRecords: 0,
  truncatedRecords: 0,
  textCodePoints: 30,
  textLimited: false,
  candidateContacts: 5,
  omittedCandidates: 0,
  importingAccounts: 0,
  partial: false,
};

function person(db: Db, name: string): string {
  return db.transaction(() => insertCreatedContact(db, { name }, NOW))().contactId;
}

function run(db: Db, promptHash = 'hash-1', promptRevision = 0): string {
  return createGroupSuggestionRun(
    db,
    { trigger: 'automatic', promptHash, promptRevision, route: 'anthropic:default', settingsGeneration: 1 },
    NOW,
  );
}

function publish(
  db: Db,
  memberIds: string[],
  opts: { name?: string; promptHash?: string; evidence?: Array<{ recordId: string; revision: number }> } = {},
): string | undefined {
  const seeded = opts.evidence ? null : seedRecord(db, 'gmail', `ev-${Math.random()}`);
  if (seeded) setSourceEnabled(db, seeded.account_id, true);
  const evidence = opts.evidence ?? [{ recordId: seeded!.id, revision: 1 }];
  return publishGroupSuggestions(
    db,
    {
      runId: run(db, opts.promptHash),
      promptHash: opts.promptHash ?? 'hash-1',
      promptRevision: 0,
      coverage: COVERAGE,
      suggestions: [
        { name: opts.name ?? 'Launch planning', reason: 'They plan the launch together.', memberIds, evidence },
      ],
    },
    NOW,
  )[0];
}

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return error instanceof GroupSuggestionRepositoryError ? error.code : (error as Error).message;
  }
  return 'no-error';
};

describe('Group suggestion review state', () => {
  it('publishes a pending suggestion with a draft of the original members, outside saved Groups', () => {
    const db = open(':memory:');
    try {
      const ids = ['Ana', 'Bo', 'Cy'].map((n) => person(db, n));
      const id = publish(db, ids)!;
      expect(listGroups(db).groups).toEqual([]);
      const detail = getContactGroupSuggestion(db, { suggestionId: id })!;
      expect(detail).toMatchObject({
        name: 'Launch planning',
        state: 'pending',
        reason: 'They plan the launch together.',
        evidenceAvailable: true,
        previousInstructions: false,
        draft: { name: 'Launch planning', level: 'usual', revision: 1 },
      });
      expect(detail.draft.members.map((m) => [m.contactId, m.origin, m.available])).toEqual(
        ids.map((c) => [c, 'suggested', true]),
      );
      expect(detail.evidence).toHaveLength(1);
      expect(listContactGroupSuggestions(db, {}).items.map((s) => s.id)).toEqual([id]);
      // Instructions changed since: older suggestions say so.
      expect(getContactGroupSuggestion(db, { suggestionId: id, currentPromptRevision: 2 })!.previousInstructions).toBe(
        true,
      );
      // References only: no column holds a copy of record text.
      const columns = db.prepare('PRAGMA table_info(contact_group_suggestion_evidence)').all() as Array<{
        name: string;
      }>;
      expect(columns.map((c) => c.name).sort()).toEqual(['position', 'record_id', 'revision', 'suggestion_id']);
    } finally {
      db.close();
    }
  });

  it('pages summaries at the limit', () => {
    const db = open(':memory:');
    try {
      const a = person(db, 'A'),
        b = person(db, 'B');
      for (let i = 0; i < 3; i++) publish(db, [a, b], { name: `Group ${i}` });
      const first = listContactGroupSuggestions(db, { limit: 2 });
      expect(first.items).toHaveLength(2);
      const second = listContactGroupSuggestions(db, { limit: 2, cursor: first.nextCursor! });
      expect(second.items).toHaveLength(1);
      expect(second.nextCursor).toBeNull();
      expect(code(() => listContactGroupSuggestions(db, { cursor: 'junk' }))).toBe('invalid-suggestion-cursor');
    } finally {
      db.close();
    }
  });

  it('saves draft edits by compare-and-swap and keeps them across a relaunch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-group-drafts-'));
    const path = join(dir, 'brief.db');
    try {
      let db = open(path);
      const [ana, bo, cy, dee, eli] = ['Ana', 'Bo', 'Cy', 'Dee', 'Eli'].map((n) => person(db, n));
      const ravi = person(db, 'Ravi');
      const id = publish(db, [ana!, bo!, cy!, dee!, eli!])!;
      const saved = saveContactGroupSuggestionDraft(
        db,
        {
          suggestionId: id,
          expectedRevision: 1,
          patch: { name: 'Launch crew', level: 'forward', add: [ravi], remove: [bo!] },
        },
        NOW + 1,
      );
      expect(saved.revision).toBe(2);
      expect(saved.members.map((m) => [m.displayName, m.origin])).toEqual([
        ['Ana', 'suggested'],
        ['Cy', 'suggested'],
        ['Dee', 'suggested'],
        ['Eli', 'suggested'],
        ['Ravi', 'added'],
      ]);
      // A stale revision is refused and the saved draft stays.
      expect(
        code(() =>
          saveContactGroupSuggestionDraft(db, { suggestionId: id, expectedRevision: 1, patch: { name: 'X' } }, NOW),
        ),
      ).toBe('draft-changed');
      // Duplicate Add inserts once; remove then add again inserts once.
      saveContactGroupSuggestionDraft(db, { suggestionId: id, expectedRevision: 2, patch: { add: [ravi, ravi] } }, NOW);
      saveContactGroupSuggestionDraft(db, { suggestionId: id, expectedRevision: 3, patch: { remove: [cy!] } }, NOW);
      const again = saveContactGroupSuggestionDraft(
        db,
        { suggestionId: id, expectedRevision: 4, patch: { add: [cy!] } },
        NOW,
      );
      expect(again.members.filter((m) => m.contactId === cy).length).toBe(1);
      expect(again.members.filter((m) => m.contactId === ravi).length).toBe(1);
      db.close();
      db = open(path);
      const restored = getContactGroupSuggestion(db, { suggestionId: id })!.draft;
      expect(restored).toMatchObject({ name: 'Launch crew', level: 'forward', revision: 5 });
      expect(restored.members.map((m) => m.displayName).sort()).toEqual(['Ana', 'Cy', 'Dee', 'Eli', 'Ravi']);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the review limit and refuses unknown or hidden members without losing the draft', () => {
    const db = open(':memory:');
    try {
      const a = person(db, 'A'),
        b = person(db, 'B');
      const id = publish(db, [a, b])!;
      const many = Array.from({ length: 499 }, (_, i) => person(db, `M${i}`));
      expect(
        code(() =>
          saveContactGroupSuggestionDraft(db, { suggestionId: id, expectedRevision: 1, patch: { add: many } }, NOW),
        ),
      ).toBe('too-many-members');
      expect(getContactGroupSuggestion(db, { suggestionId: id })!.draft.members).toHaveLength(2);
      saveContactGroupSuggestionDraft(
        db,
        { suggestionId: id, expectedRevision: 1, patch: { add: many.slice(0, 498) } },
        NOW,
      );
      expect(getContactGroupSuggestion(db, { suggestionId: id })!.draft.members).toHaveLength(500);
      expect(
        code(() =>
          saveContactGroupSuggestionDraft(
            db,
            { suggestionId: id, expectedRevision: 2, patch: { add: ['missing'] } },
            NOW,
          ),
        ),
      ).toBe('invalid-member');
      const hidden = person(db, 'Hidden');
      setContactHidden(db, hidden, true, NOW);
      expect(
        code(() =>
          saveContactGroupSuggestionDraft(db, { suggestionId: id, expectedRevision: 2, patch: { add: [hidden] } }, NOW),
        ),
      ).toBe('invalid-member');
      // Removing every member is a valid draft; creation is what refuses it.
      const all = getContactGroupSuggestion(db, { suggestionId: id })!.draft.members.map((m) => m.contactId);
      const empty = saveContactGroupSuggestionDraft(
        db,
        { suggestionId: id, expectedRevision: 2, patch: { remove: all } },
        NOW,
      );
      expect(empty.members).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('never lets a later run overwrite a draft, and suppresses dismissed and exact duplicate proposals', () => {
    const db = open(':memory:');
    try {
      const [a, b, c] = ['A', 'B', 'C'].map((n) => person(db, n));
      const id = publish(db, [a!, b!])!;
      saveContactGroupSuggestionDraft(
        db,
        { suggestionId: id, expectedRevision: 1, patch: { name: 'Mine', add: [c!] } },
        NOW,
      );
      // The same proposal again: no new suggestion and the draft is unchanged.
      expect(publish(db, [b!, a!], { name: 'launch PLANNING' })).toBeUndefined();
      expect(getContactGroupSuggestion(db, { suggestionId: id })!.draft).toMatchObject({ name: 'Mine', revision: 2 });
      // Dismissal suppresses the same proposal under the same prompt, even with new evidence.
      const other = publish(db, [a!, c!], { name: 'Book club' })!;
      dismissContactGroupSuggestion(db, { suggestionId: other, expectedRevision: 1 }, NOW);
      expect(getContactGroupSuggestion(db, { suggestionId: other })!.state).toBe('dismissed');
      expect(publish(db, [c!, a!], { name: 'Book Club' })).toBeUndefined();
      expect(listContactGroupSuggestions(db, {}).items.map((s) => s.id)).toEqual([id]);
      // A changed prompt can produce it again.
      expect(publish(db, [a!, c!], { name: 'Book club', promptHash: 'hash-2' })).toBeDefined();
      // An exact name/member duplicate of a saved local Group is suppressed.
      const saved = createGroup(db, 'Family', NOW);
      addToGroup(db, saved.id, a!, NOW);
      addToGroup(db, saved.id, b!, NOW);
      expect(publish(db, [a!, b!], { name: 'family' })).toBeUndefined();
      expect(code(() => dismissContactGroupSuggestion(db, { suggestionId: id, expectedRevision: 7 }, NOW))).toBe(
        'suggestion-changed',
      );
    } finally {
      db.close();
    }
  });

  it('searches every visible Contact, filters selected members before the limit, and pages by cursor', () => {
    const db = open(':memory:');
    try {
      const zeds = Array.from({ length: 70 }, (_, i) => person(db, `Zed ${String(i).padStart(2, '0')}`));
      const id = publish(db, [zeds[0]!, zeds[1]!])!;
      const hidden = person(db, 'Zed Hidden');
      setContactHidden(db, hidden, true, NOW);
      const first = searchGroupMemberCandidates(db, { suggestionId: id, query: 'zed', limit: 25 });
      expect(first.items).toHaveLength(25);
      expect(first.items[0]!.displayName).toBe('Zed 02');
      expect(first.items.map((c) => c.contactId)).not.toContain(zeds[0]);
      const ids = new Set(first.items.map((c) => c.contactId));
      let cursor = first.nextCursor;
      while (cursor) {
        const next = searchGroupMemberCandidates(db, { suggestionId: id, query: 'zed', limit: 25, cursor });
        for (const item of next.items) ids.add(item.contactId);
        cursor = next.nextCursor;
      }
      expect(ids.size).toBe(68);
      expect(ids.has(hidden)).toBe(false);
      // A Contact beyond the first People page is found by name.
      expect(
        searchGroupMemberCandidates(db, { suggestionId: id, query: 'zed 69' }).items.map((c) => c.contactId),
      ).toEqual([zeds[69]]);
      expect(searchGroupMemberCandidates(db, { suggestionId: id, query: 'nobody' }).items).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('atomic acceptance', () => {
  function reviewed(db: Db, names = ['Ana', 'Bo', 'Cy']) {
    const ids = names.map((n) => person(db, n));
    const id = publish(db, ids)!;
    const detail = getContactGroupSuggestion(db, { suggestionId: id })!;
    const request = (requestId = 'req-1') => ({
      suggestionId: id,
      expectedSuggestionRevision: detail.revision,
      expectedDraftRevision: detail.draft.revision,
      expectedContactsRevision: detail.contactsRevision,
      requestId,
    });
    return { ids, id, detail, request };
  }

  it('creates the Group, members, priority, acceptance and receipt together, and repeats return the same Group', () => {
    const db = open(':memory:');
    try {
      const { ids, id, request } = reviewed(db);
      saveContactGroupSuggestionDraft(db, { suggestionId: id, expectedRevision: 1, patch: { level: 'forward' } }, NOW);
      const current = getContactGroupSuggestion(db, { suggestionId: id })!;
      const req = { ...request(), expectedDraftRevision: current.draft.revision };
      const receipt = acceptContactGroupSuggestion(db, req, NOW + 5);
      expect(receipt).toMatchObject({
        suggestionId: id,
        groupName: 'Launch planning',
        memberCount: 3,
        level: 'forward',
      });
      const group = listGroups(db).groups.find((g) => g.id === receipt.groupId)!;
      expect(group).toMatchObject({ name: 'Launch planning', level: 'forward', memberCount: 3 });
      for (const contact of ids) expect(effectiveLevelOf(db, [contact]).get(contact)!.level).toBe('forward');
      expect(getContactGroupSuggestion(db, { suggestionId: id })).toMatchObject({
        state: 'accepted',
        acceptedGroupId: receipt.groupId,
      });
      // A lost acknowledgement: the same request returns the original Group, no duplicate.
      expect(acceptContactGroupSuggestion(db, req, NOW + 6)).toEqual(receipt);
      expect(listGroups(db).groups).toHaveLength(1);
      expect(db.prepare('SELECT count(*) n FROM contact_group_members').get()).toEqual({ n: 3 });
      // No personal override was written.
      expect(db.prepare('SELECT count(*) n FROM contact_profiles WHERE attention_override IS NOT NULL').get()).toEqual({
        n: 0,
      });
    } finally {
      db.close();
    }
  });

  it('refuses duplicate names, stale drafts, changed Contacts, removed evidence and empty drafts, leaving no partial Group', () => {
    const db = open(':memory:');
    try {
      const { ids, id, request } = reviewed(db);
      createGroup(db, 'Launch planning', NOW);
      expect(code(() => acceptContactGroupSuggestion(db, request('a'), NOW))).toBe('name-taken');
      saveContactGroupSuggestionDraft(db, { suggestionId: id, expectedRevision: 1, patch: { name: 'Launch 2' } }, NOW);
      expect(code(() => acceptContactGroupSuggestion(db, request('b'), NOW))).toBe('draft-changed');
      let detail = getContactGroupSuggestion(db, { suggestionId: id })!;
      const fresh = (requestId: string) => ({
        suggestionId: id,
        expectedSuggestionRevision: detail.revision,
        expectedDraftRevision: detail.draft.revision,
        expectedContactsRevision: detail.contactsRevision,
        requestId,
      });
      // A member is hidden after review: the mapping changed.
      setContactHidden(db, ids[1]!, true, NOW);
      expect(code(() => acceptContactGroupSuggestion(db, fresh('c'), NOW))).toBe('members-changed');
      setContactHidden(db, ids[1]!, false, NOW);
      detail = getContactGroupSuggestion(db, { suggestionId: id })!;
      // The cited record is deleted from Brief: the AI reason goes and acceptance waits for review.
      const evidence = db.prepare('SELECT record_id FROM contact_group_suggestion_evidence').pluck().get() as string;
      db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(evidence);
      detail = getContactGroupSuggestion(db, { suggestionId: id })!;
      expect(detail).toMatchObject({ reason: null, evidenceAvailable: false });
      expect(detail.draft.name).toBe('Launch 2');
      expect(code(() => acceptContactGroupSuggestion(db, fresh('d'), NOW))).toBe('evidence-unavailable');
      expect(listGroups(db).groups.map((g) => g.name)).toEqual(['Launch planning']);
      expect(db.prepare('SELECT count(*) n FROM contact_group_suggestion_receipts').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it('refuses an empty draft and a merged member, and rolls back a failed write', () => {
    const db = open(':memory:');
    try {
      const { ids, id } = reviewed(db);
      const current = () => getContactGroupSuggestion(db, { suggestionId: id })!;
      const req = (requestId: string) => ({
        suggestionId: id,
        expectedSuggestionRevision: current().revision,
        expectedDraftRevision: current().draft.revision,
        expectedContactsRevision: current().contactsRevision,
        requestId,
      });
      // A failed member write leaves nothing behind.
      db.exec("CREATE TEMP TRIGGER fail AFTER INSERT ON contact_group_members BEGIN SELECT RAISE(ABORT,'boom'); END");
      expect(code(() => acceptContactGroupSuggestion(db, req('x'), NOW))).toBe('boom');
      db.exec('DROP TRIGGER fail');
      expect(listGroups(db).groups).toEqual([]);
      expect(current().state).toBe('pending');
      expect(db.prepare('SELECT count(*) n FROM contact_group_suggestion_receipts').get()).toEqual({ n: 0 });
      // A member merged into another Contact after review.
      const stale = req('y');
      db.prepare('INSERT INTO contact_id_redirects(old_contact_id,contact_id,created_at) VALUES(?,?,1)').run(
        ids[2],
        ids[0],
      );
      db.prepare('DELETE FROM contact_identities WHERE contact_id=?').run(ids[2]);
      db.prepare('DELETE FROM contacts WHERE id=?').run(ids[2]);
      expect(code(() => acceptContactGroupSuggestion(db, stale, NOW))).toBe('members-changed');
      expect(current().draft.members.find((m) => m.contactId === ids[2])?.available).toBe(false);
      // Every member removed.
      saveContactGroupSuggestionDraft(
        db,
        { suggestionId: id, expectedRevision: current().draft.revision, patch: { remove: ids } },
        NOW,
      );
      expect(code(() => acceptContactGroupSuggestion(db, req('z'), NOW))).toBe('members-required');
      expect(listGroups(db).groups).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('applies Never without beating another Group’s Always or a personal Never', () => {
    const db = open(':memory:');
    try {
      const { ids, id } = reviewed(db, ['Ana', 'Bo']);
      const always = createGroup(db, 'Close family', NOW);
      setGroupLevel(db, always.id, 'forward', NOW);
      addToGroup(db, always.id, ids[0]!, NOW);
      setContactAttention(db, ids[1]!, 'never', NOW);
      const draft = saveContactGroupSuggestionDraft(
        db,
        { suggestionId: id, expectedRevision: 1, patch: { level: 'quiet' } },
        NOW,
      );
      const detail = getContactGroupSuggestion(db, { suggestionId: id })!;
      acceptContactGroupSuggestion(
        db,
        {
          suggestionId: id,
          expectedSuggestionRevision: detail.revision,
          expectedDraftRevision: draft.revision,
          expectedContactsRevision: detail.contactsRevision,
          requestId: 'r',
        },
        NOW,
      );
      expect(effectiveLevelOf(db, [ids[0]!]).get(ids[0]!)!.level).toBe('forward');
      expect(effectiveLevelOf(db, [ids[1]!]).get(ids[1]!)).toMatchObject({
        level: 'quiet',
        source: { kind: 'personal' },
      });
      expect(
        db.prepare('SELECT attention_override FROM contact_profiles WHERE attention_override IS NOT NULL').all(),
      ).toEqual([{ attention_override: 'never' }]);
    } finally {
      db.close();
    }
  });
});

describe('review fixes', () => {
  it('detects a merge into a surviving member and refuses the reviewed revision (I3)', () => {
    const db = open(':memory:');
    try {
      const [a, b, c] = ['Ana', 'Bo', 'Cy'].map((n) => person(db, n));
      const id = publish(db, [a!, b!])!;
      const reviewed = getContactGroupSuggestion(db, { suggestionId: id })!;
      // Non-member Cy is merged into member Ana: Ana survives with Cy's identities.
      db.prepare('UPDATE contact_identity_holders SET contact_id=? WHERE contact_id=?').run(a, c);
      db.prepare('INSERT INTO contact_id_redirects(old_contact_id,contact_id,created_at) VALUES(?,?,1)').run(c, a);
      expect(getContactGroupSuggestion(db, { suggestionId: id })!.contactsRevision).not.toBe(reviewed.contactsRevision);
      expect(
        code(() =>
          acceptContactGroupSuggestion(
            db,
            {
              suggestionId: id,
              expectedSuggestionRevision: reviewed.revision,
              expectedDraftRevision: reviewed.draft.revision,
              expectedContactsRevision: reviewed.contactsRevision,
              requestId: 'merged',
            },
            NOW,
          ),
        ),
      ).toBe('members-changed');
    } finally {
      db.close();
    }
  });

  it('never publishes evidence that is no longer eligible, and skips a proposal with none left (I4)', () => {
    const db = open(':memory:');
    try {
      const [a, b] = ['Ana', 'Bo'].map((n) => person(db, n));
      const live = seedRecord(db, 'gmail', 'live-ev');
      const gone = seedRecord(db, 'gmail', 'gone-ev');
      setSourceEnabled(db, live.account_id, true);
      db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(gone.id);
      const mixed = publish(db, [a!, b!], {
        name: 'Mixed',
        evidence: [
          { recordId: live.id, revision: 1 },
          { recordId: gone.id, revision: 1 },
        ],
      })!;
      expect(getContactGroupSuggestion(db, { suggestionId: mixed })!.evidence.map((e) => e.recordId)).toEqual([
        live.id,
      ]);
      expect(
        publish(db, [a!, b!], { name: 'Only gone', evidence: [{ recordId: gone.id, revision: 1 }] }),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('renews a suggestion whose evidence was removed when a later run finds new evidence, keeping the draft (I5)', () => {
    const db = open(':memory:');
    try {
      const [a, b] = ['Ana', 'Bo'].map((n) => person(db, n));
      const first = seedRecord(db, 'gmail', 'first-ev');
      setSourceEnabled(db, first.account_id, true);
      const id = publish(db, [a!, b!], { evidence: [{ recordId: first.id, revision: 1 }] })!;
      const draft = saveContactGroupSuggestionDraft(
        db,
        { suggestionId: id, expectedRevision: 1, patch: { name: 'Mine' } },
        NOW,
      );
      db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(first.id);
      expect(getContactGroupSuggestion(db, { suggestionId: id })!.evidenceAvailable).toBe(false);
      const second = seedRecord(db, 'gmail', 'second-ev');
      expect(publish(db, [b!, a!], { evidence: [{ recordId: second.id, revision: 1 }] })).toBeUndefined();
      const renewed = getContactGroupSuggestion(db, { suggestionId: id })!;
      expect(renewed).toMatchObject({ evidenceAvailable: true, reason: 'They plan the launch together.' });
      expect(renewed.evidence.map((e) => e.recordId)).toEqual([second.id]);
      expect(renewed.draft).toMatchObject({ name: 'Mine', revision: draft.revision });
    } finally {
      db.close();
    }
  });
});
