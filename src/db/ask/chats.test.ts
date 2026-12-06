/**
 * src/db/ask/chats.ts — Ask's storage (docs/designs/search-ask-chats.md §2.2, §4.4).
 *
 * The cases that matter are the ones a crash, a branch switch or a 1,000-chat
 * sidebar exercises: the first Send is one transaction or nothing, an edit
 * leaves the old branch readable, a page of the sidebar is ONE query, and the
 * boot sweep touches nothing but `streaming` rows.
 *
 * Every write takes its clock, so nothing here reads the wall clock
 * (CLAUDE.md: a test that pins a date injects it everywhere).
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { open as openDb, type Db } from '../index.js';
import { ensureSourceAccount } from '../source/sourceAccounts.js';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords.js';
import { rebuildRagIndex } from '../rag/indexer';
import { activateRagModel } from '../rag/model';
import { MalformedCursorError } from '../_cursor.js';
import {
  appendUserTurn,
  chatTitleFromQuestion,
  contentIdsOnHeadBranch,
  createChatWithFirstTurn,
  deleteChat,
  editUserMessage,
  finishAssistantMessage,
  flushAssistantContent,
  getChat,
  getChatMessage,
  insertAssistantMessage,
  listChats,
  regenerateAnswer,
  renameChat,
  setChatHead,
  sweepInterruptedChats,
  finishToolCall,
  insertToolCall,
} from './chats.js';
import type { SourceEntry } from '../../shared/web/types.js';

const NOW = Date.parse('2026-09-15T12:00:00Z');

let dataDir: string;
let db: Db;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'brief-chats-'));
  db = openDb(join(dataDir, 'brief.db'));
});

afterEach(() => {
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

// ─── Fixtures ─────────────────────────────────────────────────────────────

/** A live Gmail record, so a copy of it reads as current until the record goes. */
function seedRecord(id: string): void {
  const account = ensureSourceAccount(db, 'gmail', 'me@example.test');
  putSourceRecord(db, {
    id,
    account_id: account.id,
    native_key: id,
    kind: 'gmail',
    revision: 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  });
}
function removeRecord(id: string): void {
  db.prepare("UPDATE source_records SET state='deleted', revision=revision+1 WHERE id=?").run(id);
}

function entry(contentId: string, overrides: Partial<SourceEntry> = {}): SourceEntry {
  const account = ensureSourceAccount(db, 'gmail', 'me@example.test');
  return {
    contentId,
    source: 'gmail',
    reference: { kind: 'source', source: 'gmail', accountId: account.id, recordId: contentId },
    sentRevision: 1,
    context: 'work',
    timestamp: NOW - 60_000,
    title: 'Q3 launch sync',
    threadId: 'gmail:thread-1',
    bodyStatus: 'ok',
    deepLink: 'https://mail.google.com/mail/u/0/#all/1',
    participants: [{ name: 'Anna Lopez', identifiers: ['anna@example.com'] }],
    metadataLines: ['Location: Room 4'],
    topics: ['Q3 launch'],
    bodyMd: `the whole body of ${contentId}`,
    ...overrides,
  };
}

/** Freeze copies on an answer the way a finished tool call does (tool-driven Ask). */
function attachViaTool(assistantMessageId: string, entries: readonly SourceEntry[], at: number = NOW): string {
  const seq = (
    db.prepare('SELECT count(*) n FROM chat_tool_calls WHERE message_id=?').get(assistantMessageId) as { n: number }
  ).n;
  const call = insertToolCall(db, { messageId: assistantMessageId, seq, name: 'search', arguments: {} }, at);
  finishToolCall(
    db,
    {
      toolCallId: call,
      ok: true,
      resultText: '{}',
      sent: entries.map((e) => ({ entry: e, sentAs: 'whole' as const })),
    },
    at,
  );
  return call;
}

/** An answered question under `parentMessageId`, with copies of `contentIds` on the answer. */
function answer(parentMessageId: string, contentIds: readonly string[], at: number, text = 'the answer'): string {
  for (const id of contentIds) seedRecord(id);
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId }, at);
  if (contentIds.length)
    attachViaTool(
      assistantMessageId,
      contentIds.map((id) => entry(id)),
      at,
    );
  finishAssistantMessage(
    db,
    {
      messageId: assistantMessageId,
      content: text,
      status: 'complete',
      finish: 'stop',
      provider: 'anthropic',
      modelId: 'claude-sonnet-5',
      tier: 1,
    },
    at + 1,
  );
  return assistantMessageId;
}

const countRows = (table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** A Db whose `prepare` calls are counted, to pin "one query per page". */
function countingDb(real: Db): { db: Db; prepares: () => number } {
  let n = 0;
  const proxy = new Proxy(real, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop);
      if (typeof value !== 'function') return value;
      const fn = value as (...a: unknown[]) => unknown;
      if (prop === 'prepare') {
        return (...a: unknown[]): unknown => {
          n += 1;
          return fn.apply(target, a);
        };
      }
      return fn.bind(target);
    },
  });
  return { db: proxy, prepares: () => n };
}

/** A chat with one question and one answer whose tools sent `contentIds`. */
function chatWithAnswer(
  question: string,
  contentIds: readonly string[],
  at: number = NOW,
): { chatId: string; userMessageId: string; assistantMessageId: string } {
  const created = createChatWithFirstTurn(db, { question }, at);
  return { ...created, assistantMessageId: answer(created.userMessageId, contentIds, at + 1) };
}

// ─── The first Send ───────────────────────────────────────────────────────

describe('createChatWithFirstTurn', () => {
  test('writes the chat and the question, and titles the chat from the question', () => {
    const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'When did Anna send the Q3 deck?' }, NOW);
    const view = getChat(db, chatId);
    expect(view?.chat.title).toBe('When did Anna send the Q3 deck?');
    expect(view?.chat.titleIsCustom).toBe(false);
    expect(view?.chat.lastActiveAt).toBe(NOW);
    expect(view?.chat.headMessageId).toBe(userMessageId);
    expect(view?.chat.messageCount).toBe(1);
    expect(view?.messages.map((m) => [m.role, m.content, m.status])).toEqual([
      ['user', 'When did Anna send the Q3 deck?', 'complete'],
    ]);
    expect(view?.items).toEqual([]);
    expect(view?.toolCalls).toEqual([]);
  });

  test('a copy is stored whole: every SourceEntry field comes back as the tool sent it', () => {
    const full = entry('gmail:1', {
      title: 'Re: Q3\nlaunch',
      participants: [
        { name: 'Anna Lopez', identifiers: ['anna@example.com', '+15085551234'] },
        { name: 'Bob', identifiers: [] },
      ],
      metadataLines: ['Location: Room 4', 'Organizer: Anna'],
      topics: ['Q3 launch', 'hiring'],
      bodyMd: 'x'.repeat(150_000),
    });
    const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'q' }, NOW);
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW);
    attachViaTool(assistantMessageId, [full]);
    expect(getChat(db, chatId)?.items.map((i) => i.entry)).toEqual([full]);
    expect(getChat(db, chatId)?.items.map((i) => [i.origin, i.sentAs, i.messageId])).toEqual([
      ['retrieval', 'whole', assistantMessageId],
    ]);
  });

  test('source snapshots track live eligibility by source/account identity without changing copied text', () => {
    const account = ensureSourceAccount(db, 'apple-contacts', 'local-store');
    const record: SourceRecord = {
      id: 'source-card-id',
      account_id: account.id,
      native_key: 'native-card',
      kind: 'apple-contacts',
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live',
    };
    putSourceRecord(db, record);
    const sourceEntry = entry(record.id, {
      source: 'apple-contacts',
      context: 'personal',
      timestamp: null,
      bodyMd: 'frozen card text',
      reference: { kind: 'source', source: 'apple-contacts', accountId: account.id, recordId: record.id },
      sentRevision: 1,
    });
    const created = createChatWithFirstTurn(db, { question: 'q' }, NOW);
    const chatId = created.chatId;
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: created.userMessageId }, NOW);
    attachViaTool(assistantMessageId, [sourceEntry]);
    const first = getChat(db, chatId);
    expect(first?.items[0]?.reference).toEqual(sourceEntry.reference);
    expect(first?.items[0]?.entry.bodyMd).toBe('frozen card text');
    expect(first?.items[0]?.entry.timestamp).toBeNull();
    expect(first?.items[0]?.sourceRemoved).toBe(false);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
    expect(getChat(db, chatId)?.items[0]?.sourceRemoved).toBe(true);
    expect(listChats(db, { limit: 5 }).rows[0]?.hasRemovedSources).toBe(true);
    db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(account.id);
    expect(getChat(db, chatId)?.items[0]?.sourceRemoved).toBe(false);
    putSourceRecord(db, { ...record, revision: 2, state: 'deleted' });
    expect(getChat(db, chatId)?.items[0]?.sourceRemoved).toBe(true);
    expect(getChat(db, chatId)?.items[0]?.entry.bodyMd).toBe('frozen card text');
    putSourceRecord(db, { ...record, revision: 3, state: 'live' });
    expect(getChat(db, chatId)?.items[0]?.sourceRemoved).toBe(false);
    expect(getChat(db, chatId)?.items[0]?.entry.sentRevision).toBe(1);
    expect(getChat(db, chatId)?.items[0]?.entry.bodyMd).toBe('frozen card text');
    db.prepare("UPDATE chat_tool_calls SET result_text='frozen card text'").run();
    rebuildRagIndex(db);
    activateRagModel(db, 'nomic-embed-text-v1.5');
    expect(getChat(db, chatId)?.items[0]?.entry.bodyMd).toBe('frozen card text');
    // A rebuild never touches what a tool call sent (D50, mcp-tool-ask).
    expect(db.prepare('SELECT result_text FROM chat_tool_calls').all()).toEqual([{ result_text: 'frozen card text' }]);
  });

  test('the title is the first 60 characters, whitespace collapsed', () => {
    expect(chatTitleFromQuestion(`  what did\n\n Anna  say?  `)).toBe('what did Anna say?');
    expect(chatTitleFromQuestion('a'.repeat(200))).toHaveLength(60);
    // Sliced by code point: a surrogate pair is never cut in half.
    expect([...chatTitleFromQuestion('😀'.repeat(80))]).toHaveLength(60);
  });

  test('a throw rolls a tool call back with its copies: no half-attached copies', () => {
    const { userMessageId } = createChatWithFirstTurn(db, { question: 'q' }, NOW);
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW);
    const call = insertToolCall(db, { messageId: assistantMessageId, seq: 0, name: 'search', arguments: {} }, NOW);
    // context is CHECKed in migration 011; a bad value fails the second insert.
    const malformed = entry('gmail:2', { context: 'secret' as SourceEntry['context'] });
    expect(() =>
      finishToolCall(
        db,
        {
          toolCallId: call,
          ok: true,
          resultText: '{}',
          sent: [
            { entry: entry('gmail:1'), sentAs: 'whole' },
            { entry: malformed, sentAs: 'whole' },
          ],
        },
        NOW,
      ),
    ).toThrow(/CHECK/);
    expect(countRows('chat_context_items')).toBe(0);
    expect(db.prepare('SELECT status FROM chat_tool_calls').get()).toEqual({ status: 'running' });
  });
});

test('a frozen snippet upgrades to whole attachment facts while older copies remain unknown', () => {
  seedRecord('gmail:media');
  seedRecord('gmail:old');
  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'photos?' }, NOW);
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW + 1);
  const snippet = insertToolCall(db, { messageId: assistantMessageId, seq: 0, name: 'search', arguments: {} }, NOW + 2);
  finishToolCall(
    db,
    {
      toolCallId: snippet,
      ok: true,
      resultText: '{}',
      sent: [
        {
          entry: entry('gmail:media', {
            bodyMd: 'snippet',
            attachmentSummary: { coverage: 'complete', kinds: ['image'] },
          }),
          sentAs: 'snippet',
        },
        { entry: entry('gmail:old'), sentAs: 'snippet' },
      ],
    },
    NOW + 3,
  );
  const whole = insertToolCall(
    db,
    { messageId: assistantMessageId, seq: 1, name: 'get_record', arguments: { id: 'gmail:media' } },
    NOW + 4,
  );
  const facts = {
    coverage: 'complete' as const,
    attachments: [
      {
        kind: 'image' as const,
        filename: 'photo.jpg',
        mimeType: 'image/jpeg',
        declaredSize: 10,
        availability: 'not-downloaded' as const,
      },
    ],
  };
  finishToolCall(
    db,
    {
      toolCallId: whole,
      ok: true,
      resultText: '{}',
      sent: [{ entry: entry('gmail:media', { attachmentFacts: facts }), sentAs: 'whole' }],
    },
    NOW + 5,
  );
  const items = getChat(db, chatId)?.items ?? [];
  expect(items.find((i) => i.contentId === 'gmail:media')).toMatchObject({
    sentAs: 'whole',
    entry: { attachmentFacts: facts },
  });
  expect(items.find((i) => i.contentId === 'gmail:old')?.entry).not.toHaveProperty('attachmentFacts');
  removeRecord('gmail:media');
  expect(getChat(db, chatId)?.items.find((i) => i.contentId === 'gmail:media')).toMatchObject({
    sourceRemoved: true,
    entry: { attachmentFacts: facts },
  });
});

test('saved attachment metadata rejects malformed containers and sanitizes invalid descriptors', () => {
  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'photos?' }, NOW);
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW + 1);
  attachViaTool(assistantMessageId, [entry('gmail:media')]);
  // Attachment facts are stored with the source-owned representation of what was sent (retain-deleted-source-records).
  const update = (value: unknown) =>
    db
      .prepare(
        'UPDATE source_evidence_representations SET attachments_json=? WHERE id IN (SELECT representation_id FROM ask_source_version_refs WHERE chat_id=?)',
      )
      .run(JSON.stringify(value), chatId);
  update({
    attachmentSummary: { coverage: 'invalid', kinds: ['image'] },
    attachmentFacts: { coverage: 'complete', attachments: null },
  });
  expect(getChat(db, chatId)?.items[0]?.entry).not.toHaveProperty('attachmentSummary');
  expect(getChat(db, chatId)?.items[0]?.entry).not.toHaveProperty('attachmentFacts');
  update({
    attachmentSummary: { coverage: 'unknown', kinds: ['image', 'invented'] },
    attachmentFacts: {
      coverage: 'unknown',
      attachments: [
        null,
        'bad',
        { kind: 'invented' },
        { kind: 'image', filename: 5, mimeType: false, declaredSize: -1, availability: 'made-up' },
        { kind: 'video', filename: 'clip.mp4', mimeType: 'video/mp4', declaredSize: 0, availability: 'available' },
      ],
    },
  });
  expect(getChat(db, chatId)?.items[0]?.entry).toMatchObject({
    attachmentSummary: { coverage: 'unknown', kinds: ['image'] },
    attachmentFacts: {
      coverage: 'unknown',
      attachments: [
        { kind: 'image', filename: null, mimeType: null, declaredSize: null, availability: 'unknown' },
        { kind: 'video', filename: 'clip.mp4', mimeType: 'video/mp4', declaredSize: 0, availability: 'available' },
      ],
    },
  });
});

// ─── The answer's lifecycle ───────────────────────────────────────────────

describe('the assistant message lifecycle', () => {
  test('streaming → flush → complete, with the route and usage recorded', () => {
    const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'q' }, NOW);
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW + 10);

    const streaming = getChatMessage(db, assistantMessageId);
    expect([streaming?.status, streaming?.content, streaming?.role]).toEqual(['streaming', '', 'assistant']);
    expect(getChat(db, chatId)?.chat.streaming).toBe(true);
    expect(getChat(db, chatId)?.chat.headMessageId).toBe(assistantMessageId);

    expect(flushAssistantContent(db, assistantMessageId, 'Anna sent it on', NOW + 20)).toBe(true);
    expect(getChatMessage(db, assistantMessageId)?.content).toBe('Anna sent it on');

    const done = finishAssistantMessage(
      db,
      {
        messageId: assistantMessageId,
        content: 'Anna sent it on Sep 1 {{cite:gmail:1}}',
        status: 'complete',
        finish: 'length',
        provider: 'anthropic',
        modelId: 'claude-sonnet-5',
        tier: 1,
        downgradeReason: null,
        usage: { inputTokens: 900, outputTokens: 120, cacheReadTokens: 800, cacheWriteTokens: 40 },
        citationsRemoved: true,
      },
      NOW + 30,
    );

    expect(done).toMatchObject({
      status: 'complete',
      finish: 'length',
      content: 'Anna sent it on Sep 1 {{cite:gmail:1}}',
      provider: 'anthropic',
      modelId: 'claude-sonnet-5',
      tier: 1,
      downgradeReason: null,
      inputTokens: 900,
      outputTokens: 120,
      cacheReadTokens: 800,
      cacheWriteTokens: 40,
      citationsRemoved: true,
      updatedAt: NOW + 30,
    });
    expect(getChat(db, chatId)?.chat.streaming).toBe(false);
    expect(getChat(db, chatId)?.chat.lastActiveAt).toBe(NOW + 30);
  });

  test('reads back an answer from the llmapi.ai gateway with its provider (add-llmapi-ask-backend)', () => {
    const { userMessageId } = chatWithAnswer('q-gw', [], NOW);
    const a = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW + 10);
    finishAssistantMessage(
      db,
      {
        messageId: a.assistantMessageId,
        content: 'ok',
        status: 'complete',
        finish: 'stop',
        provider: 'llmapi',
        modelId: 'gemini-3.8-flash',
        tier: 1,
      },
      NOW + 11,
    );
    expect(getChatMessage(db, a.assistantMessageId)).toMatchObject({
      provider: 'llmapi',
      modelId: 'gemini-3.8-flash',
      tier: 1,
    });
  });

  test('reads back an OpenAI answer with its provider (unify-ai-provider D8a)', () => {
    const { userMessageId } = chatWithAnswer('q-openai', [], NOW);
    const a = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW + 10);
    finishAssistantMessage(
      db,
      {
        messageId: a.assistantMessageId,
        content: 'ok',
        status: 'complete',
        finish: 'stop',
        provider: 'openai',
        modelId: 'gpt-6-sol',
        tier: 1,
      },
      NOW + 11,
    );
    expect(getChatMessage(db, a.assistantMessageId)).toMatchObject({
      provider: 'openai',
      modelId: 'gpt-6-sol',
      tier: 1,
    });
  });

  test('cancel and error keep the partial text and their own status', () => {
    const cancelled = chatWithAnswer('q1', [], NOW);
    const errored = chatWithAnswer('q2', [], NOW + 1000);

    const a = insertAssistantMessage(db, { parentMessageId: cancelled.userMessageId }, NOW + 10);
    flushAssistantContent(db, a.assistantMessageId, 'half an ans', NOW + 11);
    finishAssistantMessage(
      db,
      { messageId: a.assistantMessageId, content: 'half an ans', status: 'cancelled' },
      NOW + 12,
    );
    expect(getChatMessage(db, a.assistantMessageId)).toMatchObject({
      status: 'cancelled',
      content: 'half an ans',
      error: null,
    });

    const b = insertAssistantMessage(db, { parentMessageId: errored.userMessageId }, NOW + 20);
    finishAssistantMessage(
      db,
      {
        messageId: b.assistantMessageId,
        content: 'partial',
        status: 'error',
        error: '529 overloaded_error',
      },
      NOW + 21,
    );
    expect(getChatMessage(db, b.assistantMessageId)).toMatchObject({
      status: 'error',
      content: 'partial',
      error: '529 overloaded_error',
    });
  });

  test('a flush that lands after the stream finished writes nothing', () => {
    const { userMessageId } = chatWithAnswer('q', [], NOW);
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW + 10);
    finishAssistantMessage(db, { messageId: assistantMessageId, content: 'final', status: 'cancelled' }, NOW + 11);

    expect(flushAssistantContent(db, assistantMessageId, 'a late buffer', NOW + 12)).toBe(false);
    expect(getChatMessage(db, assistantMessageId)?.content).toBe('final');
  });
});

// ─── Branches ─────────────────────────────────────────────────────────────

describe('edits and regenerations', () => {
  test('an edit is a sibling under the same parent; the head moves and the old branch stays readable', () => {
    const first = chatWithAnswer('when did Anna send the deck?', ['gmail:1'], NOW);
    const follow = appendUserTurn(
      db,
      {
        chatId: first.chatId,
        parentMessageId: first.assistantMessageId,
        question: 'and Bob?',
      },
      NOW + 100,
    );

    const edited = editUserMessage(db, { messageId: follow.userMessageId, question: 'and Carol?' }, NOW + 200);

    // The head branch now ends at the edit, and the old question is gone from it.
    const afterEdit = getChat(db, first.chatId);
    expect(afterEdit?.chat.headMessageId).toBe(edited.userMessageId);
    expect(afterEdit?.messages.map((m) => m.content)).toEqual([
      'when did Anna send the deck?',
      'the answer',
      'and Carol?',
    ]);
    // Both edits are siblings: same parent, same depth, "‹ 2/2 ›".
    const tail = afterEdit?.messages.at(-1);
    expect(tail?.parentId).toBe(first.assistantMessageId);
    expect([tail?.siblingIndex, tail?.siblingCount]).toEqual([1, 2]);

    // Nothing was deleted: the old branch comes back through setChatHead.
    setChatHead(db, first.chatId, follow.userMessageId);
    const back = getChat(db, first.chatId);
    expect(back?.messages.map((m) => m.content)).toEqual(['when did Anna send the deck?', 'the answer', 'and Bob?']);
    expect(back?.messages.at(-1)?.siblingIndex).toBe(0);
    expect(countRows('chat_messages')).toBe(4);
  });

  test('Regenerate adds an answer beside the first one and makes it the head', () => {
    const { chatId, userMessageId, assistantMessageId } = chatWithAnswer('q', [], NOW);
    const again = regenerateAnswer(db, { userMessageId }, NOW + 50);
    finishAssistantMessage(
      db,
      { messageId: again.assistantMessageId, content: 'a better answer', status: 'complete' },
      NOW + 60,
    );

    expect(again.chatId).toBe(chatId);
    const view = getChat(db, chatId);
    expect(view?.chat.headMessageId).toBe(again.assistantMessageId);
    expect(view?.messages.map((m) => m.content)).toEqual(['q', 'a better answer']);
    expect(view?.messages.at(-1)).toMatchObject({ siblingIndex: 1, siblingCount: 2 });

    setChatHead(db, chatId, assistantMessageId);
    expect(getChat(db, chatId)?.messages.at(-1)).toMatchObject({
      content: 'the answer',
      siblingIndex: 0,
      siblingCount: 2,
    });
  });

  test('setChatHead refuses a message from another chat', () => {
    const a = chatWithAnswer('a', [], NOW);
    const b = chatWithAnswer('b', [], NOW + 1000);
    expect(() => setChatHead(db, a.chatId, b.userMessageId)).toThrow(/not in chat/);
    expect(getChat(db, a.chatId)?.chat.headMessageId).toBe(a.assistantMessageId);
  });
});

// ─── getChat ──────────────────────────────────────────────────────────────

describe('getChat', () => {
  test('returns null for an unknown chat', () => {
    expect(getChat(db, 'nope')).toBeNull();
  });

  test('copies carry sourceRemoved once the live record is gone (D50)', () => {
    const { chatId } = chatWithAnswer('q', ['gmail:1', 'gmail:2'], NOW);
    removeRecord('gmail:1');

    const view = getChat(db, chatId);
    expect(view?.items.map((i) => [i.contentId, i.sourceRemoved])).toEqual([
      ['gmail:1', true],
      ['gmail:2', false],
    ]);
    // The copy itself is untouched — that is the whole point of the snapshot.
    expect(view?.items.at(0)?.entry.bodyMd).toBe('the whole body of gmail:1');
    expect(view?.chat.hasRemovedSources).toBe(true);
  });

  test('only the head branch is returned: messages, copies and tool calls alike', () => {
    const first = chatWithAnswer('q1', ['gmail:1'], NOW);
    const abandoned = appendUserTurn(
      db,
      { chatId: first.chatId, parentMessageId: first.assistantMessageId, question: 'abandoned' },
      NOW + 100,
    );
    answer(abandoned.userMessageId, ['gmail:abandoned'], NOW + 110, 'abandoned answer');
    const kept = editUserMessage(db, { messageId: abandoned.userMessageId, question: 'kept' }, NOW + 200);
    answer(kept.userMessageId, ['gmail:kept'], NOW + 210, 'kept answer');

    const view = getChat(db, first.chatId);
    expect(view?.messages.map((m) => m.content)).toEqual(['q1', 'the answer', 'kept', 'kept answer']);
    expect(view?.items.map((i) => i.contentId)).toEqual(['gmail:1', 'gmail:kept']);
    expect(view?.toolCalls).toHaveLength(2);
  });
});

// ─── The sidebar ──────────────────────────────────────────────────────────

describe('listChats', () => {
  test('summarizes the opening question and latest completed answer on the active branch', () => {
    const { chatId, userMessageId, assistantMessageId } = chatWithAnswer('Opening question', []);
    db.prepare('UPDATE chat_messages SET content = ? WHERE id = ?').run(
      '## **Completed answer** {{cite:example}}\n\n[Details](https://example.test) ' + 'word '.repeat(200),
      assistantMessageId,
    );
    const { userMessageId: followUp } = appendUserTurn(
      db,
      { chatId, parentMessageId: assistantMessageId, question: 'Follow up' },
      NOW + 10,
    );
    const { assistantMessageId: pending } = insertAssistantMessage(db, { parentMessageId: followUp }, NOW + 20);
    flushAssistantContent(db, pending, 'Incomplete answer', NOW + 21);
    const alternate = answer(userMessageId, [], NOW + 30);
    setChatHead(db, chatId, pending);
    const row = listChats(db, { limit: 1 }).rows[0]!;
    expect(row.openingQuestion).toBe('Opening question');
    expect(row.answerPreview).toMatch(/^Completed answer Details word /);
    expect(row.answerPreview!.length).toBeLessThanOrEqual(240);
    setChatHead(db, chatId, alternate);
    expect(listChats(db, { limit: 1 }).rows[0]?.answerPreview).not.toBe(row.answerPreview);
  });

  test('newest first, with the head-branch message count and both flags', () => {
    chatWithAnswer('older', ['gmail:old'], NOW - 10_000);
    const newer = chatWithAnswer('newer', ['gmail:new'], NOW);
    appendUserTurn(db, { chatId: newer.chatId, parentMessageId: newer.assistantMessageId, question: 'more' }, NOW + 10);
    insertAssistantMessage(db, { parentMessageId: getChat(db, newer.chatId)!.chat.headMessageId! }, NOW + 20);
    removeRecord('gmail:old');

    const page = listChats(db, { limit: 10 });
    expect(page.nextCursor).toBeNull();
    expect(page.rows.map((r) => [r.title, r.messageCount, r.hasRemovedSources, r.streaming])).toEqual([
      ['newer', 4, false, true],
      ['older', 2, true, false],
    ]);
  });

  test('a chat with no head message counts zero messages', () => {
    db.prepare(
      `INSERT INTO chats (id, title, title_is_custom, created_at, last_active_at, draft)
       VALUES ('empty', 'empty', 0, ?, ?, '')`,
    ).run(NOW, NOW);
    expect(listChats(db, { limit: 5 }).rows).toEqual([
      {
        id: 'empty',
        title: 'empty',
        titleIsCustom: false,
        lastActiveAt: NOW,
        messageCount: 0,
        hasRemovedSources: false,
        streaming: false,
      },
    ]);
  });

  test('pages through 1,000 chats — ties included — one query per page, every chat exactly once', () => {
    // 500 timestamps, two chats each: the keyset predicate has to break ties
    // on id or a page boundary would drop or repeat a chat.
    db.transaction(() => {
      for (let i = 0; i < 1000; i += 1) {
        createChatWithFirstTurn(db, { question: `chat ${i}` }, NOW - (i % 500) * 1000);
      }
    })();

    const counting = countingDb(db);
    const seen: string[] = [];
    const timestamps: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: ReturnType<typeof listChats> = listChats(counting.db, { limit: 50, cursor });
      pages += 1;
      for (const row of page.rows) {
        seen.push(row.id);
        timestamps.push(row.lastActiveAt);
      }
      cursor = page.nextCursor;
    } while (cursor !== null && pages < 100);

    // 20 full pages, then one empty page: a full page always hands back a
    // cursor (it cannot know it was the last), the same contract as
    // listContentForContact.
    expect(pages).toBe(21);
    expect(seen).toHaveLength(1000);
    expect(new Set(seen).size).toBe(1000);
    // One prepared statement per page, whatever the counts and flags cost.
    expect(counting.prepares()).toBe(pages);
    // Newest first, all the way down.
    expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
  });

  test('a malformed cursor is rejected, and so is a limit out of range', () => {
    expect(() => listChats(db, { limit: 10, cursor: 'garbage' })).toThrow(MalformedCursorError);
    expect(() => listChats(db, { limit: 10, cursor: '|abc' })).toThrow(MalformedCursorError);
    expect(() => listChats(db, { limit: 0 })).toThrow(/limit must be an integer/);
    expect(() => listChats(db, { limit: 1001 })).toThrow(/limit must be an integer/);
  });
});

describe('rename and delete', () => {
  test('rename marks the title custom and the first Send no longer owns it', () => {
    const { chatId } = chatWithAnswer('the original question', [], NOW);
    renameChat(db, chatId, 'Q3 deck hunt');
    expect(getChat(db, chatId)?.chat).toMatchObject({ title: 'Q3 deck hunt', titleIsCustom: true });
  });

  test('a chat longer than SQLite trigger-depth limit can still be deleted', () => {
    // `chat_messages.parent_id` must carry no ON DELETE CASCADE: the chat_id
    // cascade already reaches every message, and a second self-referential
    // cascade re-fires once per link, so a parent chain past 999 threw
    // "too many levels of trigger recursion" and rolled the DELETE back. The
    // chat was then undeletable by any path, stranding its body_snapshot
    // copies — the one thing D50 says deleting the chat is for.
    const created = chatWithAnswer('q0', ['gmail:deep'], NOW);
    let parent = created.assistantMessageId;
    // 1,200 links: comfortably past SQLITE_MAX_TRIGGER_DEPTH (1000).
    db.transaction(() => {
      for (let i = 0; i < 1_200; i++) {
        parent = insertAssistantMessage(db, { parentMessageId: parent }, NOW + i).assistantMessageId;
      }
    })();

    expect(() => deleteChat(db, created.chatId)).not.toThrow();
    expect(getChat(db, created.chatId)).toBeNull();
    expect(countRows('chats')).toBe(0);
    expect(countRows('chat_messages')).toBe(0);
    expect(countRows('chat_context_items')).toBe(0);
    expect(countRows('chat_tool_calls')).toBe(0);
  });

  test('delete cascades to every message and every copied source', () => {
    const keep = chatWithAnswer('keep', ['gmail:keep'], NOW);
    const drop = chatWithAnswer('drop', ['gmail:drop'], NOW + 10);
    regenerateAnswer(db, { userMessageId: drop.userMessageId }, NOW + 20);

    deleteChat(db, drop.chatId);

    expect(getChat(db, drop.chatId)).toBeNull();
    expect(countRows('chats')).toBe(1);
    expect(db.prepare(`SELECT DISTINCT chat_id FROM chat_messages`).all()).toEqual([{ chat_id: keep.chatId }]);
    expect(db.prepare(`SELECT DISTINCT chat_id FROM chat_context_items`).all()).toEqual([{ chat_id: keep.chatId }]);
  });
});

// ─── Head-branch copies and the boot sweep ───────────────────────────────────────────────

describe('contentIdsOnHeadBranch', () => {
  test('returns exactly the head branch, the old branch excluded', () => {
    const first = chatWithAnswer('q1', ['gmail:1'], NOW);
    const abandoned = appendUserTurn(
      db,
      { chatId: first.chatId, parentMessageId: first.assistantMessageId, question: 'abandoned' },
      NOW + 100,
    );
    const abandonedAnswer = answer(abandoned.userMessageId, ['gmail:abandoned'], NOW + 110);
    const kept = editUserMessage(db, { messageId: abandoned.userMessageId, question: 'kept' }, NOW + 200);
    answer(kept.userMessageId, ['gmail:kept'], NOW + 210);

    expect(contentIdsOnHeadBranch(db, first.chatId)).toEqual(['gmail:1', 'gmail:kept']);

    // Switching back to the abandoned branch changes the answer.
    setChatHead(db, first.chatId, abandonedAnswer);
    expect(contentIdsOnHeadBranch(db, first.chatId)).toEqual(['gmail:1', 'gmail:abandoned']);
  });

  test('is empty for a chat that attached nothing', () => {
    const { chatId } = chatWithAnswer('q', [], NOW);
    expect(contentIdsOnHeadBranch(db, chatId)).toEqual([]);
  });
});

describe('sweepInterruptedChats', () => {
  test('marks streaming answers interrupted at boot and leaves every other status alone', () => {
    const base = chatWithAnswer('q', [], NOW); // one complete answer
    const streaming = insertAssistantMessage(db, { parentMessageId: base.userMessageId }, NOW + 10);
    flushAssistantContent(db, streaming.assistantMessageId, 'half an answer', NOW + 11);

    const other = chatWithAnswer('q2', [], NOW + 100);
    const cancelled = insertAssistantMessage(db, { parentMessageId: other.userMessageId }, NOW + 110);
    finishAssistantMessage(
      db,
      { messageId: cancelled.assistantMessageId, content: 'stopped', status: 'cancelled' },
      NOW + 111,
    );

    expect(sweepInterruptedChats(db, NOW + 500)).toBe(1);

    expect(getChatMessage(db, streaming.assistantMessageId)).toMatchObject({
      status: 'interrupted',
      content: 'half an answer',
      updatedAt: NOW + 500,
    });
    expect(getChatMessage(db, base.assistantMessageId)?.status).toBe('complete');
    expect(getChatMessage(db, cancelled.assistantMessageId)?.status).toBe('cancelled');
    expect(getChatMessage(db, base.userMessageId)?.status).toBe('complete');

    // Idempotent: a second boot has nothing left to sweep.
    expect(sweepInterruptedChats(db, NOW + 600)).toBe(0);
  });
});
