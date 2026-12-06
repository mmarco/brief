import { describe, it, expect } from 'vitest';
import { open } from '../index';
import { activateImessage, IMESSAGE_FIXTURE_STORE } from './imessageAccounts';
import { setSourceEnabled } from '../source/sourceAccounts';
import { beginSourceDisconnect } from '../source/sourceRetention';
import { inspectionSummaries, listInspectedContent, inspectContent } from '../source/sourceInspection';
import { ImsgClient } from '../../connectors/imessage/imsg-client';
import { createImessageFixture } from '../../connectors/imessage/test-fixtures';
import { runImessageSource } from '../../main/imessageSourceDriver';
import { normalizeContent } from '../../shared/node/contentNormalization';

const NOW = Date.parse('2026-09-19T12:00:00.000Z');
async function imported(extra = 0) {
  const db = open(':memory:');
  const account = activateImessage(db, IMESSAGE_FIXTURE_STORE, NOW - 365 * 86_400_000);
  const fixture = createImessageFixture({ now: NOW });
  const alice = fixture.server.corpus.history.get(2)!;
  const at = new Date(NOW - 3_600_000).toISOString();
  for (let i = 0; i < extra; i++)
    alice.push({
      ...alice[0]!,
      id: 20_000 + i,
      guid: `TIED-${String(i).padStart(3, '0')}`,
      text: `tied <b>${i}</b>`,
      created_at: at,
    });
  alice.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
  const client = new ImsgClient({
    binaryPath: '/unused',
    capabilities: ['read'] as const,
    spawnFn: fixture.spawnFn,
    respawn: false,
    stderr: () => {},
  });
  await runImessageSource(db, client, account, { region: 'US', signal: new AbortController().signal, now: () => NOW });
  return { db, account };
}

describe('Messages in Content', () => {
  it('counts and pages stored messages with stable tied-timestamp cursors, and never touches Contacts', async () => {
    const { db, account } = await imported(125);
    try {
      const summary = inspectionSummaries(db).find((s) => s.source === 'imessage')!;
      const stored = (db.prepare('SELECT count(*) n FROM imessage_messages').get() as { n: number }).n;
      expect(summary).toMatchObject({
        accountId: account.id,
        count: stored,
        enabled: true,
        phase: 'complete',
        lastSuccess: NOW,
        pendingAttachments: 2,
        unavailableAttachments: 3,
      });
      const seen = new Set<string>();
      const labels = new Set<string | null | undefined>();
      let cursor: string | undefined;
      let pages = 0;
      do {
        const p = listInspectedContent(db, {
          source: 'imessage',
          accountId: account.id,
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        for (const r of p.rows) {
          expect(seen.has(r.id)).toBe(false);
          seen.add(r.id);
          labels.add(r.label);
        }
        cursor = p.nextCursor ?? undefined;
        pages++;
      } while (cursor);
      expect(seen.size).toBe(stored);
      expect(pages).toBe(2);
      const first = listInspectedContent(db, { source: 'imessage', accountId: account.id, limit: 100 }).rows;
      expect(first[0]).not.toHaveProperty('bodyMd');
      const tied = first.find((r) => r.preview.startsWith('tied'))!;
      expect(tied).toMatchObject({ label: 'alice@example.com', direction: 'incoming', title: null });
      // Plain text goes through the one normalizer; a typed '<b>' stays text, never live markup.
      expect(inspectContent(db, tied.id)?.bodyMd).toBe(
        normalizeContent({ body: tied.preview, bodyFormat: 'text', bodyStatus: 'ok', title: null }).body,
      );
      expect(labels.has('Family')).toBe(true);
      expect((db.prepare('SELECT count(*) n FROM contacts').get() as { n: number }).n).toBe(0);
    } finally {
      db.close();
    }
  });

  it('shows sender, recipients, reactions, attachments and import details as stored', async () => {
    const { db } = await imported();
    try {
      const id = (guid: string) =>
        (db.prepare('SELECT record_id id FROM imessage_messages WHERE guid=?').get(guid) as { id: string }).id;
      // A message detail has the message's shape, not a universal one.
      const message = (guid: string) => {
        const d = inspectContent(db, id(guid));
        if (d?.source !== 'imessage') throw new Error('expected a message detail');
        return d;
      };
      const dinner = message('FX-CCCC-0001');
      expect(dinner).toMatchObject({
        source: 'imessage',
        direction: 'incoming',
        chat: { name: 'Family', identifier: 'chat-family', isGroup: true, service: 'iMessage' },
      });
      // From the sender, to the user and every other member; the sender is not a recipient.
      expect(dinner.participants[0]).toEqual({
        role: 'sender',
        self: false,
        address: 'bob@example.com',
        contact: null,
      });
      expect(dinner.participants[1]).toEqual({ role: 'to', self: true, address: 'me@icloud.example', contact: null });
      const to = dinner.participants.filter((p) => p.role === 'to').map((p) => p.address);
      expect(to).toContain('(508) 555-1234 (+15085551234)');
      expect(to).not.toContain('bob@example.com');
      expect(dinner.reactions.map((r) => [r.emoji, r.sender, r.direction])).toEqual([
        ['❤️', '+14155551234', 'incoming'],
        ['👍', 'Me', 'outgoing'],
      ]);
      expect(dinner.fields.find((f) => f.label === 'Message GUID')?.value).toBe('FX-CCCC-0001');
      const photos = message('FX-CCCC-0003');
      expect(photos).toMatchObject({ direction: 'outgoing', bodyStatus: 'source-empty', bodyFormat: 'text' });
      expect(photos.participants[0]).toEqual({
        role: 'sender',
        self: true,
        address: 'me@icloud.example',
        contact: null,
      });
      expect(photos.participants.slice(1).every((p) => p.role === 'to' && !p.self)).toBe(true);
      expect(photos.participants.map((p) => p.address)).toContain('bob@example.com');
      expect(photos.attachments.map((a) => [a.filename, a.state])).toEqual([
        ['photo.jpg', 'pending'],
        ['photo.jpg', 'pending'],
        ['offloaded.pdf', 'unavailable'],
      ]);
      // No mail-only or legacy-only fields ride along on a message.
      for (const field of ['deepLinkUri', 'labels', 'mailbox']) expect(photos).not.toHaveProperty(field);
      // A disconnected account's retained messages stay readable.
      setSourceEnabled(db, photos.accountId!, false);
      expect(inspectContent(db, id('FX-CCCC-0003'))?.enabled).toBe(false);
    } finally {
      db.close();
    }
  });

  it('hides an account whose deletion is pending and reports a never-imported store as not imported', async () => {
    const { db, account } = await imported();
    try {
      const some = listInspectedContent(db, { source: 'imessage', accountId: account.id, limit: 1 }).rows[0]!;
      beginSourceDisconnect(db, 'imessage', 'delete');
      expect(inspectionSummaries(db).find((s) => s.source === 'imessage')).toMatchObject({
        phase: 'cleanup-pending',
        count: 0,
      });
      expect(listInspectedContent(db, { source: 'imessage', accountId: account.id, limit: 10 }).rows).toEqual([]);
      expect(inspectContent(db, some.id)).toBeNull();
    } finally {
      db.close();
    }
    const fresh = open(':memory:');
    try {
      expect(inspectionSummaries(fresh).find((s) => s.source === 'imessage')).toMatchObject({
        accountId: null,
        phase: 'not-imported',
        count: 0,
      });
      expect(inspectContent(fresh, 'imessage:FX-1')).toBeNull();
    } finally {
      fresh.close();
    }
  });

  it('lists an account until its deletion is pending, and then returns an empty page', async () => {
    const { db, account } = await imported();
    try {
      const request = { source: 'imessage' as const, accountId: account.id, limit: 10 };
      expect(listInspectedContent(db, request).rows.length).toBeGreaterThan(0);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
      expect(listInspectedContent(db, request)).toEqual({ rows: [], nextCursor: null });
    } finally {
      db.close();
    }
  });
});
