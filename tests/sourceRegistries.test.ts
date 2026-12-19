/**
 * Every source kind is wired into each per-source registry exactly once
 * (refactor-reliability-foundation task 2.8). A new source that misses one
 * would otherwise import records it cannot retrieve, inspect or disconnect.
 * The read paths are exercised with a real record of each kind, not just the
 * constant lists (phase-0 review F5).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PAYLOAD_VALIDATORS, SOURCE_KINDS, SourceContractError, validatePayload } from '../src/source/contract';
import { fixturePayload } from '../src/index/testing/sourceFixture';
import { SOURCE_SYNC_LANE } from '../src/main/sourceSyncScheduler';
import { SOURCE_SYNC_CADENCE_MS } from '../src/main/sourceSyncCadence';
import { SEARCH_GROUPS } from '../src/shared/web/searchGroups';
import { BRAND_SOURCES, SOURCE_BRANDS, brandOfSource } from '../src/shared/web/sourceBrands';
import { CONNECTOR_IDS } from '../src/main/sourceControl';
import { open, type Db } from '../src/db/index';
import { seedRecord } from '../src/db/rag/testing';
import { getAppleSourceCard, listAppleSourceCards } from '../src/db/apple/appleContactsCards';
import { getGoogleSourceCard, listGoogleSourceCards } from '../src/db/google/googleContactsCards';
import { inspectContent, listInspectedContent } from '../src/db/source/sourceInspection';
import { readRetrievalSource, RETRIEVAL_REPOSITORIES } from '../src/db/source/sourceRetrieval';
import { MIGRATED_SOURCES, removeSourceRecords } from '../src/db/source/sourceRetention';
import { disconnectSource, disconnectSources } from '../src/main/sourceRetention';
import { PLANNED_BOOT_ORDER, SOURCE_FACTS, buildSourceModules, retentionPortsFor } from '../src/main/sources/registry';
import type { SourceModule } from '../src/main/sources/module';
import type { SourceKind } from '../src/source/contract';
import { getSourceRecord } from '../src/db/source/sourceRecords';
import { getSourceConnection } from '../src/db/source/sourceAccounts';
import { CARD_SOURCES, INSPECTION_SOURCES } from '../src/shared/web/sourceInspection';
import { INBOX_FEED_SOURCES } from '../src/shared/web/sourceInspection';
import {
  SOURCE_DESCRIPTORS,
  SOURCE_DESCRIPTOR_KINDS,
  DESCRIPTOR_CONTENT_KINDS,
  DESCRIPTOR_CONTENT_LABELS,
  DESCRIPTOR_ROW_LABELS,
  DESCRIPTOR_CONNECTOR_LABELS,
  DESCRIPTOR_PERMISSIONS,
} from '../src/shared/web/sourceDescriptors';
import { groupOfSource } from '../src/shared/web/searchGroups';
import { CHAT_SOURCES } from '../src/shared/web/chat';
import { INBOX_GROUP_SOURCES } from '../src/shared/web/inboxConversations';

const sorted = (xs: Iterable<string>): string[] => [...xs].sort();
const ordered = (
  field: 'brandPosition' | 'searchPosition' | 'inspectionPosition' | 'inboxPosition' | 'settingsPosition',
  kinds = SOURCE_DESCRIPTOR_KINDS,
): SourceKind[] => [...kinds].sort((a, b) => (SOURCE_DESCRIPTORS[a][field] ?? 0) - (SOURCE_DESCRIPTORS[b][field] ?? 0));
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

describe('source registries', () => {
  it('every source has a retrieval repository that reads its own record back', () => {
    expect(sorted(Object.keys(RETRIEVAL_REPOSITORIES))).toEqual(sorted(SOURCE_KINDS));
    for (const kind of SOURCE_KINDS) {
      const record = seedRecord(db, kind, 'registry');
      expect(RETRIEVAL_REPOSITORIES[kind].source, kind).toBe(kind);
      expect(readRetrievalSource(db, getSourceRecord(db, record.id)!), kind).toMatchObject({
        metadata: { source: kind },
      });
    }
  });

  it('every source is inspected exactly once, as Content or as cards', () => {
    expect(sorted([...INSPECTION_SOURCES, ...CARD_SOURCES])).toEqual(sorted(SOURCE_KINDS));
  });

  it.each(INSPECTION_SOURCES)('%s: Content lists and opens its record from its own tables', (source) => {
    const record = seedRecord(db, source, 'registry');
    const page = listInspectedContent(db, { source, accountId: record.account_id, limit: 10 });
    expect(page.rows.map((i) => i.id)).toContain(record.id);
    const detail = inspectContent(db, record.id);
    expect(detail).toMatchObject({ id: record.id, source });
    // A legacy fallback labels itself "Previous source format".
    expect(JSON.stringify(detail)).not.toContain('Previous source format');
  });

  it('Contacts sources are read as cards', () => {
    const apple = seedRecord(db, 'apple-contacts', 'registry');
    expect(listAppleSourceCards(db, null, 10).items.map((c) => c.id)).toContain(apple.id);
    expect(getAppleSourceCard(db, apple.id)).not.toBeNull();
    const google = seedRecord(db, 'google-contacts', 'registry');
    expect(listGoogleSourceCards(db, google.account_id, null, 10).items.map((c) => c.id)).toContain(google.id);
    expect(getGoogleSourceCard(db, google.account_id, google.id)).not.toBeNull();
  });

  it('every source is on the one keep/delete Disconnect, and a credential group is symmetric', () => {
    expect(sorted(MIGRATED_SOURCES)).toEqual(sorted(SOURCE_KINDS));
    for (const kind of SOURCE_KINDS)
      for (const member of SOURCE_FACTS[kind].group)
        expect(SOURCE_FACTS[member].group, `${kind} groups ${member}`).toEqual(SOURCE_FACTS[kind].group);
  });

  /** Stub modules that record which of their retention parts a Disconnect ran. */
  function recordingModules(calls: string[]): Record<SourceKind, SourceModule> {
    const modules = {} as Record<SourceKind, SourceModule>;
    for (const kind of SOURCE_KINDS) {
      const unused = (): never => {
        throw new Error(`${kind}: not part of Disconnect`);
      };
      modules[kind] = {
        kind,
        connect: unused,
        ...((PLANNED_BOOT_ORDER as readonly string[]).includes(kind)
          ? { boot: 'planned' as const, resume: async () => undefined }
          : {}),
        retention: {
          quiesce: async () => {
            calls.push(`${kind}:quiesce`);
          },
          release: (mode) => {
            calls.push(`${kind}:release:${mode}`);
          },
          cleanupFiles: async () => {
            calls.push(`${kind}:files`);
          },
          settle: async () => {
            calls.push(`${kind}:settle`);
          },
        },
      };
    }
    return buildSourceModules(modules);
  }

  /** Apple Mail accounts belong to a bound store; seedRecord leaves that to ingestion. */
  function bindMailAccount(accountId: string): void {
    db.prepare(
      "INSERT OR IGNORE INTO apple_mail_stores(epoch,path,device,inode) VALUES('registry','/fixture','1','1')",
    ).run();
    db.prepare(
      "INSERT OR IGNORE INTO apple_mail_accounts(account_id,epoch,authority) VALUES(?,'registry','fixture')",
    ).run(accountId);
  }

  it.each(SOURCE_KINDS)('%s: Disconnect runs every stage through its own module', async (kind) => {
    const calls: string[] = [];
    const ports = retentionPortsFor(recordingModules(calls), {
      quiesceScheduled: async (source) => {
        calls.push(`${source}:scheduled`);
      },
      deleteRecords: async (source, accountId) => {
        calls.push(`${source}:records`);
        removeSourceRecords(db, source, accountId);
      },
    });
    const { group } = SOURCE_FACTS[kind];
    const records = group.map((member) => seedRecord(db, member, 'registry'));
    for (const record of records) if (record.kind === 'apple-mail') bindMailAccount(record.account_id);
    const result =
      group.length > 1
        ? await disconnectSources(db, group, 'delete', ports)
        : await disconnectSource(db, kind, 'delete', ports);
    expect(result.cleanup).toBe('complete');
    // Every member of the group was stopped, released, deleted, cleaned and settled by its OWN module, in order.
    for (const member of group) {
      const stages = [
        `${member}:scheduled`,
        `${member}:quiesce`,
        `${member}:release:delete`,
        `${member}:records`,
        `${member}:files`,
        `${member}:settle`,
      ];
      expect(
        calls.filter((c) => c.startsWith(`${member}:`)),
        member,
      ).toEqual(stages);
    }
    expect(calls.filter((c) => !group.includes(c.split(':')[0] as SourceKind))).toEqual([]);
    for (const record of records)
      expect(getSourceRecord(db, record.id)?.state ?? 'deleted', record.id).not.toBe('live');
    for (const record of records)
      expect(getSourceConnection(db, record.account_id), record.id).toMatchObject({ enabled: 0, phase: 'idle' });
  });

  it('keep releases the group but deletes nothing', async () => {
    const calls: string[] = [];
    const ports = retentionPortsFor(recordingModules(calls), {
      quiesceScheduled: async () => undefined,
      deleteRecords: async (source) => {
        calls.push(`${source}:records`);
      },
    });
    const record = seedRecord(db, 'gmail', 'registry');
    await disconnectSources(db, SOURCE_FACTS.gmail.group, 'keep', ports);
    expect(calls.sort()).toEqual([
      'gmail:quiesce',
      'gmail:release:keep',
      'google-calendar:quiesce',
      'google-calendar:release:keep',
      'google-contacts:quiesce',
      'google-contacts:release:keep',
      'google-drive:quiesce',
      'google-drive:release:keep',
    ]);
    expect(getSourceRecord(db, record.id)).not.toBeNull();
  });

  it('refuses a registry that misses a source, files one under another kind or leaves out its parts', () => {
    const complete = recordingModules([]);
    const { imessage: _dropped, ...missing } = complete;
    expect(() => buildSourceModules(missing as Record<SourceKind, SourceModule>)).toThrow(
      /No source module for imessage/,
    );
    expect(() => buildSourceModules({ ...complete, gmail: { ...complete.gmail, kind: 'imessage' } })).toThrow(
      /says it is imessage/,
    );
    const { retention: _parts, ...noParts } = complete.imessage;
    expect(() => buildSourceModules({ ...complete, imessage: noParts as SourceModule })).toThrow(
      /must supply retention parts/,
    );
    expect(() =>
      buildSourceModules({ ...complete, gmail: { ...complete.gmail, boot: 'planned', resume: async () => undefined } }),
    ).toThrow(/PLANNED_BOOT_ORDER/);
    const { boot: _boot, ...noBoot } = complete.imessage;
    expect(() => buildSourceModules({ ...complete, imessage: noBoot })).toThrow(/when boot resumes it/);
  });
});

// Value: protects=a new source kind cannot silently miss every Search tab (add-search-source-filters); fails_when=SOURCE_KINDS grows without a group; why_new=new registry; seam=none
describe('Search source tabs', () => {
  it('places every source kind except the two card sources in exactly one tab', () => {
    for (const kind of SOURCE_KINDS) {
      const owners = SEARCH_GROUPS.filter((g) => g.sources && (g.sources as readonly string[]).includes(kind));
      expect(owners.length, kind).toBe(kind === 'apple-contacts' || kind === 'google-contacts' ? 0 : 1);
    }
  });
});

// Value: protects=a new source kind cannot ship without a Settings brand (tighten-manuscript-design); fails_when=SOURCE_KINDS grows without a brand, or a brand names a kind that does not exist; why_new=new registry; seam=none
describe('Settings brands', () => {
  it('places every source kind in exactly one brand, and names no other kind', () => {
    for (const kind of SOURCE_KINDS) {
      const owners = SOURCE_BRANDS.filter((brand) => brand.apps.some((app) => app.source === kind));
      expect(owners.length, kind).toBe(1);
      expect(brandOfSource(kind), kind).toBe(owners[0]!.id);
    }
    const named = SOURCE_BRANDS.flatMap((brand) => brand.apps.map((app) => app.source as string));
    expect(new Set(named).size).toBe(named.length);
    expect(named.filter((kind) => !(SOURCE_KINDS as readonly string[]).includes(kind))).toEqual([]);
  });
});

// Value: protects=each kind's payload is checked by its own module, registered once (refactoring-roadmap-2026-10 S3); fails_when=a kind has no validator, a validator is filed under another kind, or the dispatch skips the table; why_new=the 592-line switch became a table; seam=none
describe('payload validators (PAYLOAD_VALIDATORS)', () => {
  it('registers exactly one validator per source kind', () => {
    expect(sorted(Object.keys(PAYLOAD_VALIDATORS))).toEqual(sorted(SOURCE_KINDS));
  });
  it.each(SOURCE_KINDS)("%s: its validator accepts its own payload and refuses every other kind's", (kind) => {
    const own = { ...fixturePayload('registry', kind) };
    expect(() => PAYLOAD_VALIDATORS[kind](own)).not.toThrow();
    expect(() => validatePayload(own, kind)).not.toThrow();
    // Through the dispatch an envelope of another kind fails on its source first;
    // the kind's own validator refuses another kind's fields by themselves.
    for (const other of SOURCE_KINDS.filter((k) => k !== kind)) {
      const foreign = { ...fixturePayload('registry', other) };
      expect(() => validatePayload(foreign, kind), other).toThrow(new SourceContractError('source-mismatch'));
      expect(() => PAYLOAD_VALIDATORS[kind]({ ...foreign, source: kind }), other).toThrow(SourceContractError);
    }
  });
});

// Value: protects=a new kind cannot ship without a sync lane or a cadence (refactoring-roadmap-2026-10 S3, CONNECTORS.md "Adding a source"); fails_when=either table names a kind that does not exist or misses one; why_new=the "adding a source" list names them as per-kind tables; seam=none
describe('sync lane and cadence', () => {
  it('SOURCE_SYNC_LANE and SOURCE_SYNC_CADENCE_MS name every kind and no other', () => {
    expect(sorted(Object.keys(SOURCE_SYNC_LANE))).toEqual(sorted(SOURCE_KINDS));
    expect(sorted(Object.keys(SOURCE_SYNC_CADENCE_MS))).toEqual(sorted(SOURCE_KINDS));
  });
});

// Value: protects=the renderer's union of every kind and the Settings order cannot drift from SOURCE_KINDS (one-owner-for-sync-lanes); fails_when=a kind is added without a brand app or a place in CONNECTOR_IDS, or one is removed from either; why_new=both lists were hand-kept and had drifted; seam=none
describe('lists of every source kind (one-owner-for-sync-lanes)', () => {
  it('has one descriptor for exactly every source kind', () => {
    expect(sorted(Object.keys(SOURCE_DESCRIPTORS))).toEqual(sorted(SOURCE_KINDS));
    expect(sorted(SOURCE_DESCRIPTOR_KINDS)).toEqual(sorted(SOURCE_KINDS));
  });
  it('derives Settings brands, search tabs and ordered source lists from descriptors', () => {
    for (const brand of SOURCE_BRANDS) {
      const kinds = SOURCE_DESCRIPTOR_KINDS.filter((kind) => SOURCE_DESCRIPTORS[kind].brand === brand.id);
      expect(brand.apps).toEqual(
        ordered('brandPosition', kinds).map((source) => ({ source, app: SOURCE_DESCRIPTORS[source].brandApp })),
      );
    }
    for (const group of SEARCH_GROUPS) {
      if (group.id === 'all') {
        expect(group.sources).toBeNull();
        continue;
      }
      const kinds = SOURCE_DESCRIPTOR_KINDS.filter((kind) => SOURCE_DESCRIPTORS[kind].searchGroup === group.id);
      expect(group.sources).toEqual(ordered('searchPosition', kinds));
    }
    for (const kind of SOURCE_KINDS) expect(groupOfSource(kind)).toBe(SOURCE_DESCRIPTORS[kind].searchGroup);
    expect(INSPECTION_SOURCES).toEqual(
      ordered(
        'inspectionPosition',
        SOURCE_DESCRIPTOR_KINDS.filter((kind) => !SOURCE_DESCRIPTORS[kind].card),
      ),
    );
    expect(INBOX_FEED_SOURCES).toEqual(
      ordered(
        'inboxPosition',
        SOURCE_DESCRIPTOR_KINDS.filter((kind) => SOURCE_DESCRIPTORS[kind].inboxPosition !== null),
      ),
    );
    expect(sorted(CARD_SOURCES)).toEqual(
      sorted(SOURCE_DESCRIPTOR_KINDS.filter((kind) => SOURCE_DESCRIPTORS[kind].card)),
    );
    expect(sorted(CHAT_SOURCES)).toEqual(
      sorted(SOURCE_DESCRIPTOR_KINDS.filter((kind) => SOURCE_DESCRIPTORS[kind].chat)),
    );
    expect(CONNECTOR_IDS).toEqual(ordered('settingsPosition'));
  });
  it('derives lanes and cadence and provides each renderer fact', () => {
    expect(sorted(DESCRIPTOR_CONTENT_KINDS)).toEqual(
      sorted(SOURCE_KINDS.filter((kind) => !SOURCE_DESCRIPTORS[kind].card)),
    );
    expect(sorted(Object.keys(DESCRIPTOR_CONTENT_LABELS))).toEqual(sorted(DESCRIPTOR_CONTENT_KINDS));
    expect(sorted(Object.keys(DESCRIPTOR_ROW_LABELS))).toEqual(sorted(DESCRIPTOR_CONTENT_KINDS));
    expect(sorted(Object.keys(DESCRIPTOR_CONNECTOR_LABELS))).toEqual(sorted(SOURCE_KINDS));
    for (const kind of SOURCE_KINDS) {
      const descriptor = SOURCE_DESCRIPTORS[kind];
      expect(SOURCE_SYNC_LANE[kind]).toBe(descriptor.lane);
      expect(SOURCE_SYNC_CADENCE_MS[kind]).toBe(descriptor.cadenceMs);
      expect(DESCRIPTOR_CONNECTOR_LABELS[kind]).toBe(descriptor.connectorLabel);
      expect(DESCRIPTOR_PERMISSIONS[kind]).toBe(descriptor.permission ?? undefined);
      expect(descriptor.displayName.length).toBeGreaterThan(0);
      expect(descriptor.logoId.length).toBeGreaterThan(0);
    }
    for (const kind of DESCRIPTOR_CONTENT_KINDS) {
      expect(DESCRIPTOR_CONTENT_LABELS[kind]).toBe(SOURCE_DESCRIPTORS[kind].contentLabel);
      expect(DESCRIPTOR_ROW_LABELS[kind]).toBe(SOURCE_DESCRIPTORS[kind].rowLabel);
    }
  });
  it('BRAND_SOURCES, the renderer-safe list of every kind, is exactly SOURCE_KINDS', () => {
    expect(sorted(BRAND_SOURCES)).toEqual(sorted(SOURCE_KINDS));
  });
  it('the Settings order (CONNECTOR_IDS) places every source kind exactly once', () => {
    expect(sorted(CONNECTOR_IDS)).toEqual(sorted(SOURCE_KINDS));
  });
});

// Value: protects=Settings draws a reach ruler only for a walk verified to be date-ordered, and "back to" only inside an import window (show-import-progress D4); fails_when=a source claims an order its driver does not walk, or a windowless source gains a window; why_new=new descriptor fields; seam=none
describe('import walk order and window (show-import-progress D4)', () => {
  it('pins each source reach and window with its evidence', () => {
    const expected: Record<SourceKind, { reach: 'newest-first' | 'oldest-first' | 'none'; window: boolean }> = {
      // messages.list q=after:<lower>: Gmail's default order, which the API does not guarantee. The fixture lists
      // newest first (test-fixtures.ts `sorted`), but no real-account contract records it, so no ruler.
      gmail: { reach: 'none', window: true },
      // Graph's default order, unspecified.
      'outlook-mail': { reach: 'none', window: true },
      // ROWID ascending: insertion order, not date.
      'apple-mail': { reach: 'none', window: true },
      'apple-notes': { reach: 'none', window: false },
      // Chats by id, newest first within a chat: not ordered across chats.
      imessage: { reach: 'none', window: true },
      // Only the reconcile pass walks (ts, rowid).
      whatsapp: { reach: 'none', window: true },
      // Per conversation, ascending from the window start: not ordered across conversations.
      slack: { reach: 'none', window: true },
      // Each calendar in the provider's default order.
      'google-calendar': { reach: 'none', window: true },
      // 30-day slices, oldest first.
      'apple-calendar': { reach: 'oldest-first', window: true },
      'google-contacts': { reach: 'none', window: false },
      'google-drive': { reach: 'none', window: false },
      'apple-contacts': { reach: 'none', window: false },
      obsidian: { reach: 'none', window: false },
      // Each selected conversation within the window: not ordered across conversations.
      teams: { reach: 'none', window: true },
    };
    for (const kind of SOURCE_DESCRIPTOR_KINDS)
      expect({ kind, reach: SOURCE_DESCRIPTORS[kind].reach, window: SOURCE_DESCRIPTORS[kind].window }).toEqual({
        kind,
        ...expected[kind],
      });
  });

  it('names what each source imports, in Settings words', () => {
    expect(Object.fromEntries(SOURCE_DESCRIPTOR_KINDS.map((k) => [k, SOURCE_DESCRIPTORS[k].recordNoun]))).toEqual({
      gmail: 'messages',
      'outlook-mail': 'messages',
      'apple-mail': 'messages',
      imessage: 'messages',
      whatsapp: 'messages',
      slack: 'messages',
      'google-calendar': 'events',
      'apple-calendar': 'events',
      'google-contacts': 'contacts',
      'apple-contacts': 'contacts',
      'google-drive': 'files',
      'apple-notes': 'notes',
      obsidian: 'notes',
      teams: 'messages',
    });
  });
});

// Value: protects=Teams is a source kind like the others (unify-teams-shared-surfaces D2); fails_when=the kind, its descriptor or its Microsoft lane is missing, or Teams reaches the shared Chat or Inbox feeds before their owners read it; why_new=new kind; seam=none
describe('Microsoft Teams source kind (unify-teams-shared-surfaces task 1.1)', () => {
  it('is a source kind with a Microsoft descriptor, a Content source and a Messages search source', () => {
    expect(SOURCE_KINDS).toContain('teams');
    expect(SOURCE_DESCRIPTORS.teams).toMatchObject({
      displayName: 'Microsoft Teams',
      brand: 'microsoft',
      lane: 'microsoft',
      card: false,
      searchGroup: 'messages',
    });
    expect(INSPECTION_SOURCES).toContain('teams');
    expect(groupOfSource('teams')).toBe('messages');
    expect(brandOfSource('teams')).toBe('microsoft');
    expect(db.prepare("SELECT 1 FROM source_kinds WHERE source='teams'").get()).toBeTruthy();
  });

  // Task 4.1 makes Teams a chat source; task 5.1 gives it its Inbox position after Slack, in Messaging only.
  it('is a chat source and an Inbox source of Messaging, after Slack', () => {
    expect(SOURCE_DESCRIPTORS.teams.chat).toBe(true);
    expect(CHAT_SOURCES).toEqual(['slack', 'teams', 'whatsapp', 'imessage']);
    expect(INBOX_FEED_SOURCES).toEqual([
      'gmail',
      'apple-mail',
      'outlook-mail',
      'imessage',
      'whatsapp',
      'slack',
      'teams',
    ]);
    expect(INBOX_GROUP_SOURCES.messaging).toContain('teams');
    expect(INBOX_GROUP_SOURCES.email).not.toContain('teams');
  });

  it('stores a Teams message record in the Teams tables and reads it back', () => {
    const record = seedRecord(db, 'teams', 'registry');
    expect(readRetrievalSource(db, getSourceRecord(db, record.id)!)).toMatchObject({
      source: 'teams',
      context: 'work',
      metadata: { source: 'teams', chatKind: 'direct', direction: 'incoming' },
    });
    expect(db.prepare('SELECT count(*) FROM teams_messages WHERE record_id=?').pluck().get(record.id)).toBe(1);
  });
});
