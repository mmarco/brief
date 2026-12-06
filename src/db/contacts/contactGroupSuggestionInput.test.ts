/**
 * The bounded evidence a Group suggestion run analyzes (refresh-people-and-suggest-groups D4). Code selects and bounds
 * the held conversation text before any model reads it. Fixtures go through the real projection and clustering passes.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import type { SourceKind } from '../../shared/web/sourceDescriptors';
import { seedRecord } from '../rag/testing';
import { setSourceEnabled } from '../source/sourceAccounts';
import { contactProjectionStatus, stepContactProjection } from './contactProjection';
import { setContactKind } from './contactEntityKind';
import { contactGroupSuggestionInput, GROUP_SUGGESTION_LIMITS } from './contactGroupSuggestionInput';

const DAY = 86_400_000;
const NOW = new Date(2026, 10, 8, 12, 0, 0).getTime();

type Msg = { from: string; at: number; thread?: string; body?: string; status?: 'ok' | 'not-downloaded' };

/** One held message of `source` from `from`, in conversation `thread`. */
function message(db: Db, source: SourceKind, key: string, m: Msg) {
  return seedRecord(db, source, key, {
    edit: (payload) => {
      const p = payload as unknown as Record<string, unknown>;
      p.timestamp = m.at;
      p.body = m.body ?? `Message ${key}`;
      p.bodyStatus = m.status ?? 'ok';
      if (source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail') {
        p.sentAt = m.at;
        p.receivedAt = m.at;
        p.threadId = m.thread ?? key;
        p.participants = [{ role: 'sender', kind: 'email', value: m.from }];
      } else if (source === 'imessage') {
        const handle = { handle: m.from, kind: 'phone', value: m.from };
        p.chatKey = m.thread ?? m.from;
        p.chat = { rowId: 1, identifier: m.from, name: '', isGroup: false, service: 'iMessage', members: [handle] };
        p.participants = [
          { role: 'sender', self: false, handle },
          { role: 'to', self: true, handle: null },
        ];
      } else if (source === 'whatsapp') {
        const jid = `${m.from.replace('+', '')}@s.whatsapp.net`;
        const party = { jid, kind: 'phone', value: m.from, name: null };
        const chatKey = m.thread ?? jid;
        p.chatKey = chatKey;
        p.nativeKey = JSON.stringify([chatKey, key]);
        p.chat = { kind: 'direct', name: '', members: [party] };
        p.participants = [{ role: 'sender', self: false, party }];
      } else if (source === 'slack') {
        const party = { userId: m.from, value: `slack:T0FIXTURE:${m.from}`, name: m.from, bot: false };
        const conversation = m.thread ?? `D-${m.from}`;
        p.conversationId = conversation;
        p.nativeKey = `message:${conversation}:${key}`;
        p.conversation = { kind: 'im', name: m.from, members: [party] };
        p.sender = party;
        p.participants = [{ role: 'sender', self: false, party }];
      }
    },
  });
}

async function project(db: Db): Promise<void> {
  for (let n = 0; n < 200; n++) {
    await stepContactProjection(db, 'US');
    if (contactProjectionStatus(db).pending === 0) break;
  }
}

function enableAll(db: Db): void {
  for (const row of db.prepare('SELECT id FROM source_accounts').all() as Array<{ id: string }>)
    setSourceEnabled(db, row.id, true);
}

const cp = (text: string) => Array.from(text).length;

describe('contactGroupSuggestionInput', () => {
  it('selects held mail and messages from all 6 eligible sources and nothing else', async () => {
    const db = open(':memory:');
    try {
      message(db, 'gmail', 'g1', { from: 'ana@example.test', at: NOW - DAY });
      message(db, 'apple-mail', 'a1', { from: 'bo@example.test', at: NOW - 2 * DAY });
      message(db, 'outlook-mail', 'o1', { from: 'cy@example.test', at: NOW - 3 * DAY });
      message(db, 'imessage', 'i1', { from: '+15555550101', at: NOW - 4 * DAY });
      message(db, 'whatsapp', 'w1', { from: '+15555550102', at: NOW - 5 * DAY });
      message(db, 'slack', 's1', { from: 'U1DEE', at: NOW - 6 * DAY });
      seedRecord(db, 'apple-notes', 'note');
      enableAll(db);
      await project(db);
      const input = contactGroupSuggestionInput(db, { now: NOW });
      expect(input.records.map((r) => r.source).sort()).toEqual(
        ['apple-mail', 'gmail', 'imessage', 'outlook-mail', 'slack', 'whatsapp'].sort(),
      );
      expect(input.conversations).toHaveLength(6);
      for (const record of input.records) {
        expect(record.participants.some((p) => p.candidate !== null)).toBe(true);
        expect(record.ref).toMatch(/^r\d+$/);
        expect(input.conversations.map((c) => c.ref)).toContain(record.conversation);
      }
      for (const candidate of input.candidates) expect(candidate.ref).toMatch(/^p\d+$/);
      expect(input.coverage).toMatchObject({ windowDays: 90, selectedRecords: 6, selectedConversations: 6 });
      expect(input.fingerprint).toMatch(/^[0-9a-f]{16,}$/);
    } finally {
      db.close();
    }
  });

  it('keeps the 90 local calendar day boundary', async () => {
    const db = open(':memory:');
    try {
      const start = new Date(NOW);
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - 89);
      message(db, 'gmail', 'inside', { from: 'in@example.test', at: start.getTime() });
      message(db, 'gmail', 'outside', { from: 'out@example.test', at: start.getTime() - 1 });
      message(db, 'gmail', 'future', { from: 'future@example.test', at: NOW + DAY });
      enableAll(db);
      await project(db);
      const input = contactGroupSuggestionInput(db, { now: NOW });
      expect(input.records.map((r) => r.text)).toEqual(['Message inside']);
      expect(input.window).toEqual({ from: start.getTime(), to: NOW, days: 90 });
    } finally {
      db.close();
    }
  });

  it('caps conversations and candidates at 50 and records at 200, round-robin so one thread cannot dominate', async () => {
    const db = open(':memory:');
    try {
      // One dominant thread with 260 messages from 2 people, then 59 small conversations with 1 sender each.
      for (let i = 0; i < 260; i++)
        message(db, 'gmail', `big-${i}`, {
          from: i % 2 ? 'big1@example.test' : 'big2@example.test',
          at: NOW - DAY + i,
          thread: 'big',
        });
      for (let c = 0; c < 59; c++)
        for (let i = 0; i < 3; i++)
          message(db, 'gmail', `small-${c}-${i}`, {
            from: `p${c}@example.test`,
            at: NOW - 2 * DAY - c * 1000 + i,
            thread: `small-${c}`,
          });
      enableAll(db);
      await project(db);
      // One-way bulk senders read as services; the user says these two are people.
      for (const value of ['big1@example.test', 'big2@example.test'])
        setContactKind(
          db,
          db
            .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_kind='email' AND identity_value=?")
            .pluck()
            .get(value) as string,
          'person',
          NOW,
        );
      const input = contactGroupSuggestionInput(db, { now: NOW });
      expect(input.conversations.length).toBeLessThanOrEqual(GROUP_SUGGESTION_LIMITS.conversations);
      expect(input.records.length).toBeLessThanOrEqual(GROUP_SUGGESTION_LIMITS.records);
      expect(input.candidates.length).toBeLessThanOrEqual(GROUP_SUGGESTION_LIMITS.candidates);
      // 50 conversations give 200 records round-robin; their 51 people exceed the 50 candidates, so the least
      // frequent person's 3 records and conversation are left out.
      expect(input.conversations).toHaveLength(49);
      expect(input.records).toHaveLength(197);
      const perConversation = new Map<string, number>();
      for (const r of input.records)
        perConversation.set(r.conversation, (perConversation.get(r.conversation) ?? 0) + 1);
      // 49 small conversations give all 3 records each; the big thread gets the remaining 53.
      expect(Math.max(...perConversation.values())).toBe(53);
      expect(input.coverage).toMatchObject({
        eligibleConversations: 60,
        selectedConversations: 49,
        selectedRecords: 197,
        candidateContacts: 50,
        omittedCandidates: 1,
        partial: true,
      });
      for (const record of input.records)
        for (const p of record.participants)
          if (p.candidate) expect(input.candidates.map((c) => c.ref)).toContain(p.candidate);
      // Deterministic: the same corpus selects the same input.
      expect(contactGroupSuggestionInput(db, { now: NOW }).fingerprint).toBe(input.fingerprint);
    } finally {
      db.close();
    }
  }, 120_000);

  it('bounds text at 2,000 code points per record and 64,000 in total, counting Unicode code points', async () => {
    const db = open(':memory:');
    try {
      const emoji = '👩🏽‍💻é';
      for (let i = 0; i < 40; i++)
        message(db, 'gmail', `long-${i}`, {
          from: `long${i}@example.test`,
          at: NOW - DAY - i,
          body: emoji.repeat(1_000),
        });
      enableAll(db);
      await project(db);
      const input = contactGroupSuggestionInput(db, { now: NOW });
      for (const r of input.records) {
        expect(cp(r.text)).toBeLessThanOrEqual(GROUP_SUGGESTION_LIMITS.recordCodePoints);
        expect(r.truncated).toBe(true);
        // No split surrogate pair.
        expect(r.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      }
      const total = input.records.reduce((n, r) => n + cp(r.text), 0);
      expect(total).toBeLessThanOrEqual(GROUP_SUGGESTION_LIMITS.totalCodePoints);
      expect(input.coverage.textCodePoints).toBe(total);
      expect(input.coverage.truncatedRecords).toBe(input.records.length);
      expect(input.coverage.textLimited).toBe(true);
    } finally {
      db.close();
    }
  });

  it('excludes deleted-at-source rows, disconnected accounts, missing bodies and hidden-only records', async () => {
    const db = open(':memory:');
    try {
      const deleted = message(db, 'gmail', 'deleted', { from: 'del@example.test', at: NOW - DAY });
      message(db, 'gmail', 'empty', { from: 'empty@example.test', at: NOW - DAY, body: '', status: 'not-downloaded' });
      message(db, 'gmail', 'kept', { from: 'kept@example.test', at: NOW - DAY });
      const off = message(db, 'slack', 'off', { from: 'U1OFF', at: NOW - DAY });
      enableAll(db);
      await project(db);
      db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(deleted.id);
      setSourceEnabled(db, off.account_id, false);
      const input = contactGroupSuggestionInput(db, { now: NOW });
      expect(input.records.map((r) => r.text)).toEqual(['Message kept']);
    } finally {
      db.close();
    }
  });

  it('keeps shared identities ambiguous and Unknown Contacts with their identifier', async () => {
    const db = open(':memory:');
    try {
      message(db, 'gmail', 'shared', { from: 'team@example.test', at: NOW - DAY });
      message(db, 'gmail', 'unknown', { from: 'stranger@example.test', at: NOW - DAY });
      enableAll(db);
      await project(db);
      // Two Contacts hold team@: one shared identity, no single holder.
      const holder = db
        .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_kind='email' AND identity_value=?")
        .pluck()
        .get('team@example.test') as string;
      const other = db
        .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_kind='email' AND identity_value=?")
        .pluck()
        .get('stranger@example.test') as string;
      db.prepare(
        "UPDATE contact_identity_holders SET shared=1 WHERE identity_kind='email' AND identity_value='team@example.test'",
      ).run();
      db.prepare(
        "INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared) VALUES('email','team@example.test',?,1)",
      ).run(other);
      expect(holder).not.toBe(other);
      const input = contactGroupSuggestionInput(db, { now: NOW });
      // The shared-only record has no unambiguous person: it is left out.
      expect(input.records.map((r) => r.text)).toEqual(['Message unknown']);
      expect(input.candidates).toEqual([
        expect.objectContaining({ id: other, status: 'unknown', identifier: 'stranger@example.test' }),
      ]);
    } finally {
      db.close();
    }
  });

  it('reports insufficient evidence for an empty corpus', () => {
    const db = open(':memory:');
    try {
      const input = contactGroupSuggestionInput(db, { now: NOW });
      expect(input.records).toEqual([]);
      expect(input.coverage).toMatchObject({ selectedRecords: 0, eligibleConversations: 0, partial: false });
    } finally {
      db.close();
    }
  });

  it('reads only: a read-only connection selects the same input and nothing is written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-group-input-'));
    const path = join(dir, 'brief.db');
    try {
      const db = open(path);
      message(db, 'gmail', 'g1', { from: 'ana@example.test', at: NOW - DAY });
      enableAll(db);
      await project(db);
      const writable = contactGroupSuggestionInput(db, { now: NOW });
      db.close();
      const readonly = new Database(path, { readonly: true, fileMustExist: true });
      try {
        const before = readonly.prepare('PRAGMA data_version').pluck().get();
        expect(contactGroupSuggestionInput(readonly as unknown as Db, { now: NOW }).fingerprint).toBe(
          writable.fingerprint,
        );
        expect(readonly.prepare('PRAGMA data_version').pluck().get()).toBe(before);
      } finally {
        readonly.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
