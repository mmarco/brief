/**
 * Ask's scope reads on the reader worker (broaden-ask-tools D6): count_records
 * and list_threads walk a whole scope, so main hands them to the reader. The
 * reader's connection is read-only, so both reads must work without writing,
 * and the tools must use the reader when main supplies one.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openReadOnly, type Db } from '../../db/index';
import { indexAll, seedRecord } from '../../db/rag/testing';
import { inProcessReader } from '../ipc/testing/reader';
import type { ReadName } from './reader-protocol';
import { countRecordsTool } from '../../mcp/tools/counts';
import { listThreadsTool } from '../../mcp/tools/threads';
import { toolDeps } from '../../mcp/tools/testing';
import type { ToolDeps } from '../../mcp/tools/types';
import { catalogEntry, party, slackHarness, slackMessage, slackTs } from '../../db/testing/slack';

let dir: string;
let db: Db;
let readOnly: Db;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brief-reader-scope-'));
  db = open(join(dir, 'brief.db'));
  for (let i = 0; i < 3; i++)
    seedRecord(db, 'gmail', `m${i}`, {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = 'q';
          p.title = 'Quarterly plan';
          p.timestamp = Date.parse('2026-09-20T12:00:00Z') + i;
        }
      },
    });
  await indexAll(db);
  readOnly = openReadOnly(join(dir, 'brief.db'));
});
afterEach(() => {
  readOnly.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// Value: protects=count_records and list_threads run on the reader's read-only connection; fails_when=either read writes or the tools bypass the reader; why_new=tool tests run in-process only; seam=none
it('answers count_records and list_threads through the reader on a read-only connection', async () => {
  const reads: ReadName[] = [];
  const port = inProcessReader(() => readOnly, reads);
  const deps: ToolDeps = {
    ...toolDeps(db),
    scopeReader: () => ({
      countRecords: (scope, groupBy, limit, zone) => port.read('countRecords', scope, groupBy, limit, zone),
      listThreads: (query) => port.read('listThreads', query),
    }),
  };
  expect(await countRecordsTool(deps, { groupBy: 'thread' })).toMatchObject({
    ok: true,
    data: { total: 3, groups: [{ name: 'Quarterly plan', kind: 'mail', count: 3 }] },
  });
  expect(await listThreadsTool(deps, { query: 'quarterly' })).toMatchObject({
    ok: true,
    data: { threads: [{ name: 'Quarterly plan', records: 3 }] },
  });
  expect(await countRecordsTool(deps, { groupBy: 'contact', sources: ['gmail'] })).toMatchObject({ ok: true });
  expect(reads).toEqual(['countRecords', 'listThreads', 'countRecords']);
});

// Value: protects=add-ask-attention-filters on the reader: the scope crosses serialized with main's clock, and the per-account unread walks (each account numbered), the mentions index and a reply chain are read on the read-only connection, giving what main's in-process read gives; fails_when=a filter needs a write (a temp table), drops in the clone, or the reader reads its own clock; why_new=the filters are new; seam=READS.countRecords
it('counts with inbox, unread, mentionsMe and a reply chain through the reader on a read-only connection', async () => {
  seedRecord(db, 'gmail', 'unread', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.labels = ['INBOX', 'UNREAD'];
        p.timestamp = Date.parse('2026-09-21T12:00:00Z');
      }
    },
  });
  // Received inside the chat window of the tools' clock (2026-09-22), but not of the reader's own.
  seedRecord(db, 'imessage', 'recent', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.direction = 'incoming';
        p.timestamp = Date.parse('2026-09-21T12:00:00Z');
      }
    },
  });
  const t = slackHarness([catalogEntry('C1', 'channel')], db);
  const root = slackTs(1_790_000_000);
  t.send([
    slackMessage({
      conversation: 'C1',
      ts: root,
      threadTs: root,
      replyCount: 1,
      from: party('U1ANA', 'Anna'),
      mentionsSelf: true,
    }),
    slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_060), threadTs: root, from: party('U1ANA', 'Anna') }),
  ]);
  await indexAll(db);
  const replyThreadId = db
    .prepare('SELECT reply_thread_key FROM rag_documents WHERE reply_thread_key IS NOT NULL LIMIT 1')
    .pluck()
    .get() as string;
  const scopes = [
    { unread: true },
    { inbox: true },
    { mentionsMe: true },
    { replyThreadId },
    { unread: true, sources: ['imessage' as const] },
  ];
  const reads: ReadName[] = [];
  const port = inProcessReader(() => readOnly, reads);
  const seen: unknown[] = [];
  const deps: ToolDeps = {
    ...toolDeps(db),
    scopeReader: () => ({
      countRecords: (scope, groupBy, limit, zone) => {
        seen.push(scope);
        return port.read('countRecords', scope, groupBy, limit, zone);
      },
      listThreads: (query) => port.read('listThreads', query),
    }),
  };
  for (const scope of scopes) {
    const viaReader = await countRecordsTool(deps, { groupBy: 'source', ...scope });
    const inProcess = await countRecordsTool(toolDeps(db), { groupBy: 'source', ...scope });
    expect(viaReader, JSON.stringify(scope)).toEqual(inProcess);
    expect(viaReader.ok && viaReader.data.total, JSON.stringify(scope)).toBeGreaterThan(0);
  }
  expect(reads).toEqual(scopes.map(() => 'countRecords'));
  // No scope carries main's clock across, the unread one included: Ask's default 30-day window is resolved on main
  // into from/allDayFrom (the flag that reports it stays on main).
  expect(seen[0]).toEqual({
    inbox: true,
    unread: true,
    from: Date.parse('2026-08-23T04:00:00Z'),
    allDayFrom: Date.parse('2026-08-23T00:00:00Z'),
  });
  expect(seen[2]).toEqual({ mentionsMe: true });
});
