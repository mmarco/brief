/**
 * retain-deleted-source-records, task 3 (design Decision 3): historical retrieval and active eligibility stay
 * separate. A record proven deleted at source keeps its last acquired version: Search, the search index's Contact leg,
 * known-ID reads, listings, thread listings and counts return it once, labelled Deleted at source, at its original
 * source time; every active view (the Inbox and Unread lists and counts, Contact histories and recency, current card
 * recognition and source-owned Groups) leaves it out.
 * Each case runs the real pipeline: SourceIngestion, the search index and Contact projectors, the engine and the
 * shared readers (RetentionFixture).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import type { SourceKind, SourcePayloads } from '../../source/contract';
import { rebuildRagIndex } from '../rag/indexer';
import { recordsOfContacts } from '../contacts/contactRelations';
import { getContactForSourceCard } from '../contacts/contactRelations';
import { CONTACT_TARGET, stepContactProjection } from '../contacts/contactProjection';
import { currentSourceContactStats } from '../contacts/contacts';
import {
  importedContactIdsOfGroup,
  importedGroupId,
  publishImportedGroupSnapshot,
} from '../contacts/contactImportedGroups';
import { inboxFilterCounts } from '../inbox/inboxFilterCounts';
import { enqueueProjection, getProjectionTarget } from './sourceProjection';
import { getSourceConnection } from './sourceAccounts';
import type { SourcePayload } from '../../source/contract';
import { listRecords } from '../recordListing';
import { countRecords } from '../recordCounts';
import { listThreads } from '../threadListing';
import { getRecords } from '../../mcp/tools/getRecord';
import { inspectContent, inspectionSummaries, listInspectedContent } from './sourceInspection';
import { readProvenancedRetrievalSource } from './sourceRetrieval';
import { getSourceRecord } from './sourceRecords';
import { deletedAtSourceStatuses, isContentBrowsable } from './sourceLifecycle';
import { removeSourceRecordsPage, retainedSourceData } from './sourceRetention';
import { readChatHistory } from '../chat/chatConversations';
import { beginStarDispatch, finishStarDispatch, messageStarStates, setMessageStar } from '../stars/messageStars';

const NOW = 1_800_000_000_000;
let fixtures: RetentionFixture[] = [];
afterEach(() => {
  for (const h of fixtures) h.close();
  fixtures = [];
});
function fixture(source: SourceKind = 'gmail'): RetentionFixture {
  const h = createRetentionFixture(source, { now: () => NOW });
  fixtures.push(h);
  return h;
}
const deletedAtSource = expect.objectContaining({ state: 'deleted-at-source' });
/** The account's Inbox counts, as the sidebar reads them (inboxFilterCounts). */
function inboxCounts(h: RetentionFixture): { all: number; unread: number } {
  const row = inboxFilterCounts(h.db, NOW).find((c) => c.accountId === h.accountId);
  return { all: row?.all ?? 0, unread: row?.unread ?? 0 };
}
/** The Contact holding the fixture's mail party (a@example.test). */
function mailContact(h: RetentionFixture): string {
  return (
    h.db
      .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_kind='email' AND identity_value=?")
      .get('a@example.test') as { contact_id: string }
  ).contact_id;
}

describe('Search returns retained source-deleted records, labelled, while active views exclude them', () => {
  it('returns the last acquired version once, Deleted at source, and leaves it out of every active view', async () => {
    const h = fixture();
    const ref = h.deliver('a', 'needle');
    h.deliver('b', 'sibling');
    h.proveDeletion('a');
    await h.drainProjection();
    expect(await h.search('needle')).toEqual([
      expect.objectContaining({ id: ref.recordId, version: ref, sourceStatus: deletedAtSource }),
    ]);
    expect(h.activeIds()).toEqual([h.recordId('b')]);
    expect(await h.search('sibling')).toEqual([
      expect.objectContaining({ id: h.recordId('b'), sourceStatus: expect.objectContaining({ state: 'current' }) }),
    ]);
  });

  it('takes a Gmail message out of Inbox, Unread and its Contact recency once deleted at source', async () => {
    const h = fixture();
    const gone = h.deliver('a', 'needle');
    const kept = h.deliver('b', 'sibling');
    // Both unread Inbox messages; the one deleted later is the newer.
    const unread = (key: string, timestamp: number): SourcePayload =>
      ({ ...h.payload(key), labels: ['INBOX', 'UNREAD'], timestamp: NOW - 300 + timestamp }) as SourcePayload;
    h.send([
      { type: 'upsert', payload: unread('a', 200) },
      { type: 'upsert', payload: unread('b', 100) },
    ]);
    await h.drainProjection();
    const contactId = mailContact(h);
    expect(inboxCounts(h)).toEqual({ all: 2, unread: 2 });
    expect(h.activeIds()).toEqual([gone.recordId, kept.recordId].sort());
    expect(currentSourceContactStats(h.db, NOW, [contactId], 'UTC').get(contactId)?.lastInteractionAt).toBe(NOW - 100);
    h.proveDeletion('a');
    await h.drainProjection();
    expect(inboxCounts(h)).toEqual({ all: 1, unread: 1 });
    expect(h.activeIds()).toEqual([kept.recordId]);
    expect(currentSourceContactStats(h.db, NOW, [contactId], 'UTC').get(contactId)?.lastInteractionAt).toBe(NOW - 200);
    expect(await h.search('needle')).toEqual([
      expect.objectContaining({ id: gone.recordId, sourceStatus: deletedAtSource }),
    ]);
  });

  it('matches only the latest retained text, once, however many versions the record keeps', async () => {
    const h = fixture();
    h.deliver('a', 'needle first');
    h.deliver('a', 'haystack second');
    const latest = h.deliver('a', 'haystack third');
    h.proveDeletion('a');
    await h.drainProjection();
    expect(h.versionCount(latest.recordId)).toBe(3);
    expect(await h.search('needle')).toEqual([]);
    expect(await h.search('haystack')).toEqual([
      expect.objectContaining({ id: latest.recordId, version: latest, sourceStatus: deletedAtSource }),
    ]);
  });

  // Accepted behaviour: a source deletion bumps the registry revision, so the record's old document stops answering at
  // once and the record is absent from Search until the search index re-projects its retained version; from then on
  // it is searchable, labelled Deleted at source, also after an index rebuild and a restart.
  it('is absent from Search while its deletion is being re-projected, then searchable labelled, also after a rebuild and restart', async () => {
    const h = fixture();
    const ref = h.deliver('a', 'needle');
    await h.drainProjection();
    expect(await h.search('needle')).toEqual([expect.objectContaining({ id: ref.recordId })]);
    h.proveDeletion('a');
    // The old document was indexed at the previous revision: it never answers as current.
    expect(await h.search('needle')).toEqual([]);
    expect(h.activeIds()).not.toContain(ref.recordId);
    await h.drainProjection();
    expect(await h.search('needle')).toEqual([
      expect.objectContaining({ id: ref.recordId, sourceStatus: deletedAtSource }),
    ]);
    rebuildRagIndex(h.db);
    expect(await h.search('needle')).toEqual([]);
    await h.drainProjection();
    expect(await h.search('needle')).toEqual([
      expect.objectContaining({ id: ref.recordId, sourceStatus: deletedAtSource }),
    ]);
    h.reopen();
    expect(await h.search('needle')).toEqual([
      expect.objectContaining({ id: ref.recordId, sourceStatus: deletedAtSource }),
    ]);
    expect(h.activeIds()).not.toContain(ref.recordId);
  });

  it('keeps a WhatsApp tombstone searchable by its last acquired text; an undeleted sibling is unchanged', async () => {
    const h = fixture('whatsapp');
    const ref = h.deliver('a', 'needle in a chat');
    const sibling = h.deliver('b', 'needle again');
    await h.drainProjection();
    expect(inboxCounts(h).all).toBe(2);
    h.proveDeletion('a', 'sender-deleted');
    await h.drainProjection();
    // Deleted at source: no longer an active Inbox message (inbox-membership delta).
    expect(inboxCounts(h).all).toBe(1);
    const hits = await h.search('needle');
    expect(hits).toHaveLength(2);
    expect(hits).toContainEqual(
      expect.objectContaining({
        id: ref.recordId,
        version: ref,
        sourceStatus: expect.objectContaining({ state: 'deleted-at-source', reason: 'sender-deleted' }),
      }),
    );
    expect(hits).toContainEqual(
      expect.objectContaining({ id: sibling.recordId, sourceStatus: expect.objectContaining({ state: 'current' }) }),
    );
    expect(h.activeIds()).toEqual([sibling.recordId]);
  });

  it('returns an Obsidian note missing from its vault, but never an excluded one', async () => {
    const h = fixture('obsidian');
    const missing = h.deliver('a', 'needle note');
    const excluded = h.deliver('b', 'needle private');
    h.proveDeletion('a');
    h.send([
      {
        type: 'upsert',
        payload: { ...h.payload('b'), removedAt: NOW, removedReason: 'excluded' } as SourcePayloads['obsidian'],
      },
    ]);
    await h.drainProjection();
    expect(await h.search('needle')).toEqual([
      expect.objectContaining({
        id: missing.recordId,
        sourceStatus: expect.objectContaining({ state: 'deleted-at-source', reason: 'missing-from-vault' }),
      }),
    ]);
    expect(h.status(excluded.recordId)?.state).toBe('current');
    expect(h.activeIds()).toEqual([]);
  });

  it('keeps an Outlook message out after a folder move, and returns it labelled after Microsoft proves its deletion', async () => {
    const h = fixture('outlook-mail');
    const ref = h.deliver('a', 'needle');
    h.send([
      {
        type: 'upsert',
        payload: {
          ...h.payload('a'),
          folder: { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false },
        } as SourcePayloads['outlook-mail'],
      },
    ]);
    await h.drainProjection();
    expect(await h.search('needle')).toEqual([]);
    h.proveDeletion('a');
    await h.drainProjection();
    expect(await h.search('needle')).toEqual([
      expect.objectContaining({ id: ref.recordId, sourceStatus: deletedAtSource }),
    ]);
    expect(h.activeIds()).toEqual([]);
  });

  it('refuses a pending-deletion account and a purged record before any cleanup', async () => {
    const h = fixture();
    const kept = h.deliver('a', 'needle kept');
    const purged = h.deliver('b', 'needle purged');
    h.proveDeletion('a');
    h.proveDeletion('b');
    await h.drainProjection();
    expect((await h.search('needle')).map((hit) => hit.id).sort()).toEqual([kept.recordId, purged.recordId].sort());
    // Delete from Brief's acceptance (Task 4's owner) marks the lifecycle; the index still holds the document.
    h.db
      .prepare(
        "UPDATE source_record_lifecycle SET state='deleted-from-brief',purge_state='pending',epoch=epoch+1 WHERE record_id=?",
      )
      .run(purged.recordId);
    expect(await h.search('needle')).toEqual([expect.objectContaining({ id: kept.recordId })]);
    expect(readProvenancedRetrievalSource(h.db, getSourceRecord(h.db, purged.recordId)!)).toBeUndefined();
    h.db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(h.accountId);
    expect(await h.search('needle')).toEqual([]);
  });
});

describe('Contact-expanded Search reads historical parties', () => {
  it("reaches a retained record through its party's Contact beside a current sibling, creating no identity", async () => {
    const h = fixture();
    const ref = h.deliver('a', 'needle');
    const sibling = h.deliver('b', 'sibling');
    await h.drainProjection();
    const contactOf = () =>
      (
        h.db
          .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_kind='email' AND identity_value=?")
          .get('a@example.test') as { contact_id: string }
      ).contact_id;
    const identities = (h.db.prepare('SELECT count(*) n FROM contact_identities').get() as { n: number }).n;
    h.proveDeletion('a');
    await h.drainProjection();
    const contactId = contactOf();
    expect(
      recordsOfContacts(h.db, [contactId], 10, { indexed: true })
        .map((r) => r.recordId)
        .sort(),
    ).toEqual([ref.recordId, sibling.recordId].sort());
    // Retained parties create nothing new: no identity, so no new Contact.
    expect((h.db.prepare('SELECT count(*) n FROM contact_identities').get() as { n: number }).n).toBe(identities);
    expect(h.activeIds()).toEqual([sibling.recordId]);
  });

  it('makes no Known Contact, imported Group member, unread or recency contribution from a deleted source card', async () => {
    const h = fixture('apple-contacts');
    const card = h.deliver('a', 'needle card');
    const accountKey = (
      h.db.prepare('SELECT account_key FROM source_accounts WHERE id=?').get(h.accountId) as { account_key: string }
    ).account_key;
    const groupId = importedGroupId('apple-contacts', accountKey, 'family');
    expect(
      publishImportedGroupSnapshot(h.db, {
        source: 'apple-contacts',
        accountId: h.accountId,
        accountKey,
        generation: String(getSourceConnection(h.db, h.accountId).generation),
        complete: true,
        groups: [
          {
            nativeGroupId: 'family',
            name: 'Family',
            isFavorite: false,
            membersComplete: true,
            memberTotal: 1,
            nativeMemberCardKeys: [h.payload('a').nativeKey],
          },
        ],
      }),
    ).toBe(true);
    await h.drainProjection();
    const contactId = getContactForSourceCard(h.db, card.recordId);
    expect(contactId).not.toBeNull();
    expect(importedContactIdsOfGroup(h.db, groupId)).toEqual([contactId]);
    expect(h.activeIds()).toEqual([card.recordId]);
    h.proveDeletion('a');
    await h.drainProjection();
    expect(h.status(card.recordId)?.state).toBe('deleted-at-source');
    // No current card recognition, so no Known Contact: the card-minted Contact is retired.
    expect(getContactForSourceCard(h.db, card.recordId)).toBeNull();
    expect((h.db.prepare('SELECT count(*) n FROM contact_source_cards').get() as { n: number }).n).toBe(0);
    expect(h.db.prepare('SELECT 1 FROM contacts WHERE id=?').get(contactId)).toBeUndefined();
    // No source-owned Group member, no unread, no conversation recency.
    expect(importedContactIdsOfGroup(h.db, groupId)).toEqual([]);
    expect(inboxCounts(h)).toEqual({ all: 0, unread: 0 });
    expect(
      currentSourceContactStats(h.db, NOW, [contactId!], 'UTC').get(contactId!)?.lastInteractionAt ?? null,
    ).toBeNull();
    expect(h.activeIds()).toEqual([]);
  });

  it("withdraws a purged record's parties, but never withdraws a current record it cannot read", async () => {
    const h = fixture();
    const kept = h.deliver('a', 'needle');
    const purged = h.deliver('b', 'other');
    await h.drainProjection();
    const parties = (id: string) =>
      (h.db.prepare('SELECT count(*) n FROM source_participant_identifiers WHERE record_id=?').get(id) as { n: number })
        .n;
    expect([parties(kept.recordId), parties(purged.recordId)]).toEqual([1, 1]);
    const target = getProjectionTarget(h.db, CONTACT_TARGET);
    const generation = getSourceConnection(h.db, h.accountId).generation;
    // Delete from Brief accepted (Task 4's owner): the projection withdraws what it projected.
    h.db
      .prepare(
        "UPDATE source_record_lifecycle SET state='deleted-from-brief',purge_state='pending',epoch=epoch+1 WHERE record_id=?",
      )
      .run(purged.recordId);
    enqueueProjection(h.db, getSourceRecord(h.db, purged.recordId)!, generation, target);
    await stepContactProjection(h.db, 'US');
    expect(parties(purged.recordId)).toBe(0);
    // A registry-live, current record whose source rows are gone is an inconsistency: the work fails and retries,
    // and its parties stay.
    h.db.prepare('DELETE FROM gmail_messages WHERE record_id=?').run(kept.recordId);
    enqueueProjection(h.db, getSourceRecord(h.db, kept.recordId)!, generation, target);
    await stepContactProjection(h.db, 'US');
    expect(parties(kept.recordId)).toBe(1);
    expect(
      h.db
        .prepare('SELECT attempts FROM source_projection_work WHERE record_id=? AND target_id=?')
        .get(kept.recordId, CONTACT_TARGET),
    ).toMatchObject({ attempts: 1 });
  });
});

// complete-uat-ws05-search-drive D4/D5 (REV-28): a Drive file the account no longer reaches is Access lost, not
// Deleted at source: kept with every version, out of Search and the record tools, still openable in Content.
describe('Access lost withholds a Drive file from new use and keeps it', () => {
  async function lost() {
    const h = fixture('google-drive');
    const ref = h.deliver('f', 'needle shared plan');
    h.deliver('g', 'needle own plan');
    await h.drainProjection();
    h.send([{ type: 'access-lost', nativeKey: h.payload('f').nativeKey }]);
    await h.drainProjection();
    return { h, ref };
  }

  it('markAccessLost keeps versions and bumps epoch', async () => {
    const { h, ref } = await lost();
    expect(h.status(ref.recordId)).toMatchObject({ state: 'access-lost', reason: 'drive-access-lost' });
    expect(h.status(ref.recordId)!.epoch).toBeGreaterThan(0);
    expect(h.versionCount(ref.recordId)).toBeGreaterThanOrEqual(1);
    expect(h.versionText(ref)).toContain('needle shared plan');
  });

  it('access-lost excluded from search, counts and listings; get_record reports not found', async () => {
    const { h, ref } = await lost();
    expect((await h.search('needle')).map((x) => x.id)).toEqual([h.recordId('g')]);
    expect(listRecords(h.db, { limit: 10 }).records.map((r) => r.recordId)).toEqual([h.recordId('g')]);
    expect(countRecords(h.db, {}, 'source', 10, 'UTC')).toMatchObject({ total: 1, deletedAtSource: 0 });
    const result = await getRecords(
      { db: h.db, retrieval: () => undefined, now: () => NOW, zone: 'UTC', region: 'US' },
      { ids: [ref.recordId] },
    );
    expect(result.ok).toBe(false);
  });

  it('access-lost is not deleted-at-source, and Content detail still opens it', async () => {
    const { h, ref } = await lost();
    expect(deletedAtSourceStatuses(h.db, [ref.recordId]).size).toBe(0);
    expect(isContentBrowsable(h.db, getSourceRecord(h.db, ref.recordId)!)).toBe(true);
    expect(inspectContent(h.db, ref.recordId)).toMatchObject({
      source: 'google-drive',
      sourceStatus: { state: 'access-lost', reason: 'drive-access-lost' },
    });
  });

  it('restore from access-lost returns current', async () => {
    const { h, ref } = await lost();
    const epoch = h.status(ref.recordId)!.epoch;
    h.deliver('f', 'needle shared again');
    await h.drainProjection();
    expect(h.status(ref.recordId)).toMatchObject({ state: 'current', reason: null });
    expect(h.status(ref.recordId)!.epoch).toBeGreaterThan(epoch);
    expect((await h.search('again')).map((x) => x.id)).toEqual([ref.recordId]);
  });

  // The account's own file cannot lose access: Google's not-found means it was deleted (design D4).
  it('owned removal is Deleted at source', async () => {
    const h = fixture('google-drive');
    const ref = h.deliver('f', 'needle mine');
    h.send([{ type: 'upsert', payload: { ...h.payload('f'), ownedByMe: true } as SourcePayload }]);
    h.send([{ type: 'access-lost', nativeKey: h.payload('f').nativeKey }]);
    await h.drainProjection();
    expect(h.status(ref.recordId)).toMatchObject({ state: 'deleted-at-source', reason: 'source-deleted' });
    expect((await h.search('needle')).map((x) => x.id)).toEqual([ref.recordId]);
  });

  it('unknown ownership falls back to owner emails', async () => {
    const h = fixture('google-drive');
    const key = h.db.prepare('SELECT account_key FROM source_accounts WHERE id=?').pluck().get(h.accountId) as string;
    const mine = h.deliver('m', 'needle mine');
    const theirs = h.deliver('t', 'needle theirs');
    h.send([{ type: 'upsert', payload: { ...h.payload('m'), ownerEmails: [key.toUpperCase()] } as SourcePayload }]);
    h.send([
      { type: 'upsert', payload: { ...h.payload('t'), ownerEmails: ['someone@example.test'] } as SourcePayload },
    ]);
    h.send([
      { type: 'access-lost', nativeKey: h.payload('m').nativeKey },
      { type: 'access-lost', nativeKey: h.payload('t').nativeKey },
    ]);
    expect(h.status(mine.recordId)).toMatchObject({ state: 'deleted-at-source' });
    expect(h.status(theirs.recordId)).toMatchObject({ state: 'access-lost' });
  });

  // Review finding 1/9: account Delete purges Access lost rows (and their read text) like any retained record, and a
  // disconnected source holding only Access lost records still holds data.
  it('account Delete purges access-lost typed rows; Disconnect sees them as retained data', async () => {
    const { h, ref } = await lost();
    h.send([{ type: 'access-lost', nativeKey: h.payload('g').nativeKey }]);
    h.db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(h.accountId);
    expect(retainedSourceData(h.db, 'google-drive')).toBe(true);
    h.db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(h.accountId);
    for (let i = 0; i < 20 && removeSourceRecordsPage(h.db, 'google-drive', h.accountId) > 0; i++);
    expect(h.db.prepare('SELECT count(*) FROM google_drive_files WHERE record_id=?').pluck().get(ref.recordId)).toBe(0);
    expect(h.versionCount(ref.recordId)).toBe(0);
  });

  it('a purge still wins over access loss', async () => {
    const { h, ref } = await lost();
    await h.purge(ref);
    expect(h.status(ref.recordId)).toMatchObject({ state: 'deleted-from-brief' });
  });
});

describe('record tools keep historical provenance and active filters', () => {
  async function chat() {
    const h = fixture('whatsapp');
    const gone = h.deliver('a', 'needle gone');
    const kept = h.deliver('b', 'needle kept');
    h.proveDeletion('a', 'deleted-for-me');
    await h.drainProjection();
    return { h, gone, kept };
  }

  it('reads a known ID whole: the last acquired text with its version and deletion provenance', async () => {
    const { h, gone } = await chat();
    const result = await getRecords(
      { db: h.db, retrieval: () => undefined, now: () => NOW, zone: 'UTC', region: 'US' },
      { ids: [gone.recordId] },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sent[0]!.entry.bodyMd).toContain('needle gone');
    expect((result.data as { records: Array<Record<string, unknown>> }).records[0]).toMatchObject({
      sourceStatus: { state: 'deleted-at-source', reason: 'deleted-for-me' },
      version: gone,
    });
  });

  it('lists each record once with its provenance and original source time; Inbox filters list current only', async () => {
    const { h, gone, kept } = await chat();
    const all = listRecords(h.db, { limit: 10 }).records;
    expect(all.map((r) => r.recordId).sort()).toEqual([gone.recordId, kept.recordId].sort());
    expect(all.find((r) => r.recordId === gone.recordId)).toMatchObject({
      timestamp: h.payload('a').timestamp,
      version: gone,
      sourceStatus: { state: 'deleted-at-source' },
    });
    expect(all.find((r) => r.recordId === kept.recordId)).toMatchObject({ sourceStatus: { state: 'current' } });
    expect(listRecords(h.db, { limit: 10, inbox: true }).records.map((r) => r.recordId)).not.toContain(gone.recordId);
  });

  it('counts each record once with a Deleted at source subtotal; attention filters count current records', async () => {
    const { h } = await chat();
    expect(countRecords(h.db, {}, 'source', 10, 'UTC')).toMatchObject({ total: 2, deletedAtSource: 1 });
    expect(countRecords(h.db, { inbox: true }, 'source', 10, 'UTC').deletedAtSource).toBe(0);
    expect(countRecords(h.db, { inbox: true }, 'source', 10, 'UTC').total).toBeLessThanOrEqual(1);
  });

  it('lists the chat once with its historical record counted apart, dated by source time', async () => {
    const { h } = await chat();
    const page = listThreads(h.db, { scope: {}, limit: 10, region: 'US', now: NOW });
    expect(page.threads).toHaveLength(1);
    expect(page.threads[0]).toMatchObject({ records: 2, deletedAtSource: 1, newest: h.payload('b').timestamp });
  });
});

describe('Content shows retained history labelled', () => {
  it('lists, counts and opens a Gmail message retained Deleted at source; Inbox stays current', () => {
    const h = fixture();
    const kept = h.deliver('kept', 'still here');
    const gone = h.deliver('gone', 'deleted at source');
    h.proveDeletion('gone');
    const rows = listInspectedContent(h.db, { source: 'gmail', accountId: h.accountId, limit: 50 }).rows;
    expect(rows.map((r) => r.id).sort()).toEqual([kept.recordId, gone.recordId].sort());
    expect(rows.find((r) => r.id === gone.recordId)?.sourceStatus).toMatchObject({ state: 'deleted-at-source' });
    expect(rows.find((r) => r.id === kept.recordId)?.sourceStatus).toBeUndefined();
    const summary = inspectionSummaries(h.db).find((s) => s.source === 'gmail' && s.accountId === h.accountId)!;
    expect(summary).toMatchObject({ count: 1, deletedAtSourceCount: 1 });
    expect(inspectContent(h.db, gone.recordId)).toMatchObject({
      bodyMd: expect.stringContaining('deleted at source'),
      sourceStatus: { state: 'deleted-at-source' },
    });
  });

  it('shows nothing of a deletion with no retained version: detail, list, count and Search agree', async () => {
    const h = fixture();
    const kept = h.deliver('kept', 'still here');
    const gone = h.deliver('gone', 'legacy text');
    h.proveDeletion('gone');
    await h.drainProjection();
    // A record acquired before retained versions existed: its deletion is recorded, with nothing retained.
    h.db.prepare('UPDATE source_record_lifecycle SET current_version_id=NULL WHERE record_id=?').run(gone.recordId);
    h.db.prepare('DELETE FROM source_record_versions WHERE record_id=?').run(gone.recordId);
    expect(h.status(gone.recordId)?.state).toBe('deleted-at-source');
    expect(inspectContent(h.db, gone.recordId)).toBeNull();
    expect(
      listInspectedContent(h.db, { source: 'gmail', accountId: h.accountId, limit: 50 }).rows.map((r) => r.id),
    ).toEqual([kept.recordId]);
    const summary = inspectionSummaries(h.db).find((s) => s.source === 'gmail' && s.accountId === h.accountId)!;
    expect(summary.count).toBe(1);
    expect(summary.deletedAtSourceCount).toBeUndefined();
    expect(await h.search('legacy')).toEqual([]);
  });

  it('lists and shows a retained WhatsApp message’s kept text in Content and chat history; a pre-upgrade tombstone has none (section 9)', () => {
    const h = fixture('whatsapp');
    const gone = h.deliver('a', 'kept walrus words');
    const old = h.deliver('b', 'erased heron words');
    h.proveDeletion('a');
    h.proveDeletion('b');
    // A message tombstoned before retained versions existed: Brief never kept its text.
    h.db.prepare('DELETE FROM source_record_versions WHERE record_id=?').run(old.recordId);
    const { account_id: accountId, chat_jid: chatJid } = h.db
      .prepare('SELECT account_id,chat_jid FROM whatsapp_messages WHERE record_id=?')
      .get(gone.recordId) as { account_id: string; chat_jid: string };
    const rows = listInspectedContent(h.db, { source: 'whatsapp', accountId, limit: 10 }).rows;
    expect(rows.find((r) => r.id === gone.recordId)?.preview).toContain('kept walrus words');
    expect(rows.find((r) => r.id === old.recordId)?.preview).toBe('');
    const history = readChatHistory(h.db, {
      conversation: { source: 'whatsapp', accountId, nativeConversationId: chatJid },
      limit: 10,
    });
    const kept = history.messages.find((m) => m.id === gone.recordId)!;
    expect(kept).toMatchObject({ deleted: true, bodyMd: expect.stringContaining('kept walrus words') });
    expect(history.messages.find((m) => m.id === old.recordId)).toMatchObject({ deleted: true, bodyMd: null });
  });

  it('opens a retained WhatsApp message with its last acquired text', () => {
    const h = fixture('whatsapp');
    const gone = h.deliver('a', 'needle words');
    h.proveDeletion('a');
    expect(inspectContent(h.db, gone.recordId)).toMatchObject({
      bodyMd: expect.stringContaining('needle words'),
      deleted: expect.objectContaining({ reason: 'sender-deleted' }),
      sourceStatus: { state: 'deleted-at-source' },
    });
  });
});

// complete-uat-ws03-chat-threads-stars D9: a record's exact-message star across its source's deletion proof.
describe('message stars of records Deleted at source', () => {
  // Value: protects=a record proven deleted at source keeps its star Only in Brief and a pending write ends Not synced
  // with "Message no longer in …" (message-stars lifecycle); fails_when=retainSourceDeletion leaves the row saving or
  // synced, or drops the star; why_new=WS-03 3.3; seam=the source's own deletion proof through SourceIngestion
  it('deleted at source converts the star to local and ends a saving write as not-synced/gone', () => {
    const h = fixture('gmail');
    h.deliver('saving', 'pending star');
    h.deliver('synced', 'confirmed star');
    const saving = h.recordId('saving'),
      synced = h.recordId('synced');
    expect(getSourceConnection(h.db, h.accountId).enabled).toBe(1);
    setMessageStar(h.db, saving, true, true, NOW, true);
    setMessageStar(h.db, synced, true, true, NOW, true);
    beginStarDispatch(h.db, synced, NOW);
    finishStarDispatch(h.db, synced, 1, NOW + 1);
    h.proveDeletion('saving');
    h.proveDeletion('synced');
    expect(h.status(saving)).toEqual(deletedAtSource);
    expect(messageStarStates(h.db, [saving, synced])).toEqual([
      { recordId: saving, starred: true, sync: 'not-synced', failure: 'gone', providerOrigin: null },
      { recordId: synced, starred: true, sync: 'local', failure: null, providerOrigin: null },
    ]);
    // A retained record takes only a local star and is never dispatched.
    expect(beginStarDispatch(h.db, saving, NOW + 2)).toBeNull();
    expect(setMessageStar(h.db, saving, true, true, NOW + 3, true)).toMatchObject({ sync: 'local' });
  });
});
