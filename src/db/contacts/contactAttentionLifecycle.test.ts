import { expect, it } from 'vitest';
import type { ImportedGroupSnapshot } from '../../shared/web/contactRecognition';
import { open } from '../index';
import { activateGoogleContacts } from '../google/googleContactsAccounts';
import { beginSourceDisconnect, finishSourceAccountDeletion, removeSourceRecords } from '../source/sourceRetention';
import { addToGroup, contactAttentionOf, createGroup, listGroups, setGroupLevel } from './contactGroups';
import { seedRecord } from '../rag/testing';
import { setSourceEnabled } from '../source/sourceAccounts';
import { contactProjectionStatus, stepContactProjection } from './contactProjection';
import { insertCreatedContact, setContactAttention } from './contactProfiles';
import { contactRecognitionOf } from './contactRecognition';
import {
  acceptContactGroupSuggestion,
  createGroupSuggestionRun,
  getContactGroupSuggestion,
  publishGroupSuggestions,
  saveContactGroupSuggestionDraft,
} from './contactGroupSuggestions';
import { publishImportedGroupSnapshot } from './contactImportedGroups';

it('keeps an imported Group choice dormant through Delete, rejects late facts, then restores it on the same account key', () => {
  const db = open(':memory:');
  try {
    const first = activateGoogleContacts(db, 'owner@example.test');
    const snapshot: ImportedGroupSnapshot = {
      source: 'google-contacts',
      accountId: first.id,
      accountKey: first.key,
      generation: String(first.generation),
      complete: true,
      groups: [
        {
          nativeGroupId: 'contactGroups/team',
          name: 'Team',
          nativeMemberCardKeys: [],
          memberTotal: 0,
          membersComplete: true,
          isFavorite: false,
        },
      ],
    };
    expect(publishImportedGroupSnapshot(db, snapshot)).toBe(true);
    const imported = listGroups(db).groups.find((group) => group.origin === 'imported')!;
    setGroupLevel(db, imported.id, 'quiet', 10);
    expect(listGroups(db).groups.find((group) => group.id === imported.id)?.level).toBe('quiet');

    beginSourceDisconnect(db, 'google-contacts', 'delete', first.id);
    expect(publishImportedGroupSnapshot(db, snapshot)).toBe(false);
    expect(listGroups(db).groups.find((group) => group.id === imported.id)).toBeUndefined();
    expect(removeSourceRecords(db, 'google-contacts', first.id)).toBe(0);
    finishSourceAccountDeletion(db, 'google-contacts', first.id);
    expect(db.prepare('SELECT count(*) n FROM contact_imported_groups WHERE account_id=?').get(first.id)).toEqual({
      n: 0,
    });
    expect(
      db.prepare('SELECT count(*) n FROM contact_imported_group_members WHERE account_id=?').get(first.id),
    ).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM contact_imported_group_state WHERE account_id=?').get(first.id)).toEqual({
      n: 0,
    });
    expect(
      db.prepare('SELECT attention FROM contact_imported_group_settings WHERE account_key=?').get(first.key),
    ).toEqual({ attention: 'never' });
    expect(publishImportedGroupSnapshot(db, snapshot)).toBe(false);

    const second = activateGoogleContacts(db, 'owner@example.test');
    expect(second.key).toBe(first.key);
    expect(second.generation).not.toBe(first.generation);
    expect(publishImportedGroupSnapshot(db, snapshot)).toBe(false);
    expect(
      publishImportedGroupSnapshot(db, {
        ...snapshot,
        accountId: second.id,
        generation: String(second.generation),
        groups: [{ ...snapshot.groups[0]!, name: 'Renamed team' }],
      }),
    ).toBe(true);
    expect(listGroups(db).groups.find((group) => group.origin === 'imported')).toMatchObject({
      name: 'Renamed team',
      level: 'quiet',
    });
  } finally {
    db.close();
  }
});

// Value: protects=the Why panel's provenance (spec "The user can change the sender's attention in the Why panel"): a
// personal override names what inheritance would set; fails_when=inherited follows the override or is missing;
// seam=contactAttentionOf.
it('reports what inheritance would set beside a personal override', () => {
  const db = open(':memory:');
  try {
    const NOW = 1_800_000_000_000;
    const team = createGroup(db, 'Team', NOW, 'forward');
    const known = db.transaction(() => insertCreatedContact(db, { name: 'Known Friend' }, NOW))().contactId;
    addToGroup(db, team.id, known, NOW);
    const groupSource = { kind: 'group', groupId: team.id, name: 'Team' };
    expect(contactAttentionOf(db, [known]).get(known)).toMatchObject({
      level: 'always',
      explicit: false,
      source: groupSource,
      inherited: { level: 'always', source: groupSource },
    });
    setContactAttention(db, known, 'never', NOW);
    expect(contactAttentionOf(db, [known]).get(known)).toMatchObject({
      level: 'never',
      explicit: true,
      source: { kind: 'personal' },
      inherited: { level: 'always', source: groupSource },
    });
    setContactAttention(db, known, null, NOW);
    expect(contactAttentionOf(db, [known]).get(known)).toMatchObject({ level: 'always', explicit: false });
  } finally {
    db.close();
  }
});

it('keeps the Unknown default ahead of a suggested Always Group and keeps the Group after its evidence is removed', async () => {
  const db = open(':memory:');
  try {
    const NOW = 1_800_000_000_000;
    const record = seedRecord(db, 'gmail', 'unknown-sender', {
      edit: (payload) => {
        (payload as unknown as { participants: unknown[] }).participants = [
          { role: 'sender', kind: 'email', value: 'stranger@example.test' },
        ];
      },
    });
    setSourceEnabled(db, record.account_id, true);
    for (let n = 0; n < 40; n++) {
      await stepContactProjection(db, 'US');
      if (contactProjectionStatus(db).pending === 0) break;
    }
    const stranger = db
      .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_kind='email' AND identity_value=?")
      .pluck()
      .get('stranger@example.test') as string;
    const known = db.transaction(() => insertCreatedContact(db, { name: 'Known Friend' }, NOW))().contactId;
    expect(contactRecognitionOf(db, [stranger]).get(stranger)?.status).toBe('unknown');
    const runId = createGroupSuggestionRun(
      db,
      { trigger: 'automatic', promptHash: 'h', promptRevision: 0, route: 'anthropic:default', settingsGeneration: 1 },
      NOW,
    );
    const [id] = publishGroupSuggestions(
      db,
      {
        runId,
        promptHash: 'h',
        promptRevision: 0,
        coverage: {
          windowDays: 90,
          windowFrom: 0,
          windowTo: NOW,
          eligibleConversations: 1,
          selectedConversations: 1,
          selectedRecords: 1,
          omittedRecords: 0,
          truncatedRecords: 0,
          textCodePoints: 5,
          textLimited: false,
          candidateContacts: 2,
          omittedCandidates: 0,
          importingAccounts: 0,
          partial: false,
        },
        suggestions: [
          {
            name: 'Volunteers',
            reason: 'They organize together.',
            memberIds: [stranger, known],
            evidence: [{ recordId: record.id, revision: record.revision }],
          },
        ],
      },
      NOW,
    );
    const draft = saveContactGroupSuggestionDraft(
      db,
      { suggestionId: id!, expectedRevision: 1, patch: { level: 'forward' } },
      NOW,
    );
    const detail = getContactGroupSuggestion(db, { suggestionId: id! })!;
    const receipt = acceptContactGroupSuggestion(
      db,
      {
        suggestionId: id!,
        expectedSuggestionRevision: detail.revision,
        expectedDraftRevision: draft.revision,
        expectedContactsRevision: detail.contactsRevision,
        requestId: 'unknown-precedence',
      },
      NOW,
    );
    // The Unknown default still precedes Group inheritance; membership does not make the Contact known.
    expect(contactAttentionOf(db, [stranger]).get(stranger)?.source).toEqual({ kind: 'unknown' });
    expect(contactRecognitionOf(db, [stranger]).get(stranger)?.status).toBe('unknown');
    expect(contactAttentionOf(db, [known]).get(known)?.source).toMatchObject({ kind: 'group' });
    // Removing the evidence after approval keeps the user-owned Group, its members and priority.
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(record.id);
    expect(listGroups(db).groups.find((g) => g.id === receipt.groupId)).toMatchObject({ level: 'forward' });
    expect(db.prepare('SELECT count(*) n FROM contact_group_members WHERE group_id=?').get(receipt.groupId)).toEqual({
      n: 2,
    });
  } finally {
    db.close();
  }
});
