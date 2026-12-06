import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPrefs, updateGroupSuggestionSettings, updatePrefs } from '../prefs-store';
import { seedRecord } from '../../db/rag/testing';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { createGroupSuggestionRun, publishGroupSuggestions } from '../../db/contacts/contactGroupSuggestions';
import { open, type Db } from '../../db';
import { createContactGroupsIpc } from './contactGroups';
import { registered, withForwards } from './testing/registered';
import { inProcessReader } from './testing/reader';
import type { ReadName } from '../workers/reader-protocol';
import { insertCreatedContact } from '../../db/contacts/contactProfiles';
import { IpcArgumentError } from './registry';
import type { ContactGroupsView } from '../../shared/web/contactManagement';
import { activateGoogleContacts } from '../../db/google/googleContactsAccounts';
import { publishImportedGroupSnapshot } from '../../db/contacts/contactImportedGroups';

let db: Db;
let announced = 0;
let reads: ReadName[] = [];
beforeEach(() => {
  db = open(':memory:');
  announced = 0;
  reads = [];
});
afterEach(() => db.close());
const invokeWith = () =>
  registered(
    withForwards(createContactGroupsIpc, {
      db: () => db,
      reader: () => inProcessReader(() => db, reads),
      announceContactsChanged: () => {
        announced++;
      },
      now: () => 1,
      prefsPath: () => '/nonexistent/preferences.json',
      groupSuggestions: () => null,
    }),
  );

it('creates, ranks, levels and fills groups through the registry, each write announced, the list read by the reader', async () => {
  const invoke = invokeWith();
  const family = invoke<{ id: string }>('createContactGroup', 'Close family', 'forward');
  const vips = invoke<{ id: string }>('createContactGroup', 'Work VIPs');
  const ana = db.transaction(() => insertCreatedContact(db, { name: 'Ana Morgan', relationship: 'Partner' }, 1))()
    .contactId;
  invoke('addContactToGroup', family.id, ana);
  invoke('setContactGroupLevel', vips.id, 'quiet');
  invoke('setContactLevelDefaults', { services: 'usual' });
  invoke('renameContactGroup', family.id, 'Family');
  const view = await invoke<Promise<ContactGroupsView>>('listContactGroups');
  expect(view.groups.map((g) => [g.name, g.rank, g.level, g.memberCount])).toEqual([
    ['Family', 0, 'forward', 1],
    ['Work VIPs', 1, 'quiet', 0],
  ]);
  expect(view.defaults).toEqual({ everyone: 'usual', services: 'usual', favorites: 'forward', unknown: 'quiet' });
  invoke('removeContactFromGroup', family.id, ana);
  invoke('deleteContactGroup', vips.id);
  // Rank has no write through the registry any more (restructure-people-three-tabs): the stored order stays.
  expect(announced).toBe(8);
  expect(reads).toEqual(['listContactGroups']);
});

it('refuses a duplicate name, an unknown level or group, and a bad order, changing nothing', () => {
  const invoke = invokeWith();
  invoke('createContactGroup', 'Friends');
  expect(() => invoke('createContactGroup', ' friends ')).toThrow(/name-taken/);
  expect(() => invoke('setContactGroupLevel', 'g', 'loud')).toThrow(IpcArgumentError);
  expect(() => invoke('deleteContactGroup', 'missing')).toThrow(/group-not-found/);
  expect(db.prepare('SELECT count(*) FROM contact_groups').pluck().get()).toBe(1);
  expect(announced).toBe(1);
});

it('reads imported groups but only permits their local attention setting', async () => {
  const account = activateGoogleContacts(db, 'owner@example.test');
  expect(
    publishImportedGroupSnapshot(db, {
      source: 'google-contacts',
      accountId: account.id,
      accountKey: account.key,
      generation: String(account.generation),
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
    }),
  ).toBe(true);
  const invoke = invokeWith();
  const view = await invoke<Promise<ContactGroupsView>>('listContactGroups');
  const imported = view.groups.find((group) => group.origin === 'imported')!;
  expect(imported).toMatchObject({ name: 'Team', readOnly: true, memberCount: 0 });
  expect(() => invoke('renameContactGroup', imported.id, 'Other')).toThrow(/imported-group-read-only/);
  expect(() => invoke('deleteContactGroup', imported.id)).toThrow(/imported-group-read-only/);
  expect(() => invoke('addContactToGroup', imported.id, 'missing')).toThrow(/imported-group-read-only/);
  expect(() => invoke('removeContactFromGroup', imported.id, 'missing')).toThrow(/imported-group-read-only/);
  expect(announced).toBe(0);
  invoke('setContactGroupLevel', imported.id, 'quiet');
  expect(announced).toBe(1);
  expect(db.prepare('SELECT attention FROM contact_imported_group_settings').get()).toEqual({ attention: 'never' });
});

it('validates and commits attention choices before announcing, and reads policy on ReaderPort', async () => {
  const invoke = invokeWith();
  const ana = db.transaction(() => insertCreatedContact(db, { name: 'Ana' }, 1))().contactId;
  invoke('setContactAttention', ana, 'never');
  invoke('setContactLevelDefaults', { favorites: 'usual' });
  invoke('setMessageAttention', 'broadcasts', 'slack', 'always');
  const policy = await invoke<Promise<import('../../shared/web/attention').AttentionPolicy>>('attentionPolicy');
  expect(policy.messages.at(-1)!.overrides).toEqual({ slack: 'always' });
  expect(reads).toEqual(['attentionPolicy']);
  expect(announced).toBe(3);
  expect(() => invoke('setContactAttention', ana, 'quiet')).toThrow(IpcArgumentError);
  expect(() => invoke('setMessageAttention', 'cc', 'slack', 'always')).toThrow('unsupported-attention-source');
  db.exec(
    "CREATE TRIGGER fail_attention BEFORE UPDATE ON inbox_message_attention BEGIN SELECT RAISE(ABORT,'fixture-failure'); END",
  );
  expect(() => invoke('setMessageAttention', 'direct', 'all', 'never')).toThrow('fixture-failure');
  expect(announced).toBe(3);
});

describe('People Favorites, presentation and Group suggestion requests (refresh-people-and-suggest-groups)', () => {
  let dir: string;
  let prefs: string;
  let settingsChanged = 0;
  let retries = 0;
  const status = {
    enabled: true,
    readiness: 'ready' as const,
    run: 'idle' as const,
    failure: null,
    paused: false,
    lastRunAt: null,
    nextRunAt: null,
    coverage: null,
    backend: 'anthropic',
    modelId: 'claude-x',
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'brief-group-ipc-'));
    prefs = join(dir, 'preferences.json');
    updatePrefs(prefs, { llm: { ask: { backend: 'anthropic', models: { anthropic: 'claude-x' } } } });
    settingsChanged = 0;
    retries = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const invokeSuggestions = () =>
    registered(
      withForwards(createContactGroupsIpc, {
        db: () => db,
        reader: () => inProcessReader(() => db, reads),
        announceContactsChanged: () => {
          announced++;
        },
        now: () => 1,
        prefsPath: () => prefs,
        groupSuggestions: () => ({
          status: () => status,
          retry: () => {
            retries++;
            return { started: true as const };
          },
          settingsChanged: () => {
            settingsChanged++;
          },
        }),
      }),
    );

  it('forwards Favorites and member search to the reader within the contract bounds', async () => {
    const invoke = invokeSuggestions();
    expect(await invoke('listPeopleFavoritesPage', { limit: 50 })).toMatchObject({ items: [], total: 0 });
    expect(await invoke('searchGroupMemberCandidates', { suggestionId: 's', query: 'ana' })).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(reads).toEqual(['listPeopleFavoritesPage', 'searchGroupMemberCandidates']);
    expect(() => invoke('listPeopleFavoritesPage', { limit: 51 })).toThrow(IpcArgumentError);
  });

  it('reviews, refuses a stale draft, accepts once with a receipt, and marks previous instructions', async () => {
    const invoke = invokeSuggestions();
    const ids = ['Ana', 'Bo'].map((name) => db.transaction(() => insertCreatedContact(db, { name }, 1))().contactId);
    const record = seedRecord(db, 'gmail', 'evidence');
    setSourceEnabled(db, record.account_id, true);
    const runId = createGroupSuggestionRun(
      db,
      { trigger: 'automatic', promptHash: 'h', promptRevision: 0, route: 'anthropic:claude-x', settingsGeneration: 1 },
      1,
    );
    const [suggestionId] = publishGroupSuggestions(
      db,
      {
        runId,
        promptHash: 'h',
        promptRevision: 0,
        coverage: {
          windowDays: 90,
          windowFrom: 0,
          windowTo: 1,
          eligibleConversations: 1,
          selectedConversations: 1,
          selectedRecords: 1,
          omittedRecords: 0,
          truncatedRecords: 0,
          textCodePoints: 1,
          textLimited: false,
          candidateContacts: 2,
          omittedCandidates: 0,
          importingAccounts: 0,
          partial: false,
        },
        suggestions: [
          { name: 'Launch', reason: 'r', memberIds: ids, evidence: [{ recordId: record.id, revision: 1 }] },
        ],
      },
      1,
    );
    const page =
      await invoke<Promise<{ items: Array<{ id: string; previousInstructions: boolean }> }>>(
        'listContactGroupSuggestions',
      );
    expect(page.items).toEqual([expect.objectContaining({ id: suggestionId, previousInstructions: false })]);
    updateGroupSuggestionSettings(prefs, { instructions: 'Only family' });
    const detail = await invoke<
      Promise<{
        previousInstructions: boolean;
        revision: number;
        draft: { revision: number };
        contactsRevision: string;
      }>
    >('getContactGroupSuggestion', { suggestionId });
    expect(detail.previousInstructions).toBe(true);
    const draft = invoke<{ revision: number }>('saveContactGroupSuggestionDraft', {
      suggestionId,
      expectedRevision: 1,
      patch: { level: 'forward' },
    });
    expect(() =>
      invoke('saveContactGroupSuggestionDraft', { suggestionId, expectedRevision: 1, patch: { name: 'x' } }),
    ).toThrow(/draft-changed/);
    const before = announced;
    const request = {
      suggestionId,
      expectedSuggestionRevision: detail.revision,
      expectedDraftRevision: draft.revision,
      expectedContactsRevision: detail.contactsRevision,
      requestId: 'req-1',
    };
    const receipt = invoke('acceptContactGroupSuggestion', request);
    expect(receipt).toMatchObject({ groupName: 'Launch', memberCount: 2, level: 'forward' });
    expect(invoke('acceptContactGroupSuggestion', request)).toEqual(receipt);
    expect(announced).toBe(before + 2);
    expect(db.prepare('SELECT count(*) FROM contact_groups').pluck().get()).toBe(1);
  });

  it('reads status, retries explicitly, and saves People settings with route-bound consent', () => {
    const invoke = invokeSuggestions();
    expect(invoke('getContactGroupSuggestionStatus')).toEqual(status);
    expect(invoke('retryContactGroupSuggestions')).toEqual({ started: true });
    expect(retries).toBe(1);
    expect(invoke('getGroupSuggestionSettings')).toMatchObject({
      enabled: false,
      consentedRoute: null,
      routeFingerprint: 'anthropic:claude-x',
      backend: 'anthropic',
      modelId: 'claude-x',
    });
    // Consent binds to the route the user was shown: a route that changed since is refused (I2).
    expect(() => invoke('saveGroupSuggestionSettings', { enabled: true })).toThrow(/route-changed/);
    expect(() => invoke('saveGroupSuggestionSettings', { enabled: true, expectedRoute: 'anthropic:old' })).toThrow(
      /route-changed/,
    );
    expect(invoke('saveGroupSuggestionSettings', { enabled: true, expectedRoute: 'anthropic:claude-x' })).toMatchObject(
      {
        enabled: true,
        consentedRoute: 'anthropic:claude-x',
      },
    );
    expect(() => invoke('saveGroupSuggestionSettings', { instructions: '  ' })).toThrow(/instructions-required/);
    expect(invoke('saveGroupSuggestionSettings', { instructions: 'Family first' })).toMatchObject({
      instructions: 'Family first',
      instructionsRevision: 1,
    });
    expect(settingsChanged).toBe(2);
    // Saving the grouping prompt leaves Ask unchanged.
    expect(readPrefs(prefs).llm?.ask).toMatchObject({ backend: 'anthropic', models: { anthropic: 'claude-x' } });
  });
});
