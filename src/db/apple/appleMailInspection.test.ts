import { it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../index';
import { seedLocalAppleMail } from '../../main/testing/appleMailSeed';
import { beginSourceOperation, ensureSourceAccount } from '../source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import { appleMailRepository } from './appleMail';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { listInspectedContent, inspectContent, inspectionSummaries } from '../source/sourceInspection';
import type { SourcePayloads } from '../../source/contract';

/** A profile with the earlier local Apple Mail data: 1 account and 1 message. */
function profile() {
  const root = mkdtempSync(join(tmpdir(), 'brief-mail-inspection-'));
  return { root, db: open(join(root, 'brief.db')) };
}
it('inspects source-only summaries, safe details, every body/context state and stable nullable pagination', async () => {
  const { root, db } = profile();
  try {
    const { account: a } = await seedLocalAppleMail(db);
    const op = beginSourceOperation(db, a.id, 'inspection');
    const ingest = new SourceIngestion(
      db,
      { 'apple-mail': appleMailRepository },
      { limits: { records: 200, bytes: 10000000 } },
    );
    const states = ['ok', 'source-empty', 'not-downloaded', 'partial', 'encrypted', 'failed'] as const;
    const contexts = ['personal', 'work', 'ambiguous'] as const;
    const mutations = Array.from({ length: 125 }, (_, i) => {
      const p = fixturePayload(String(i + 10), 'apple-mail') as SourcePayloads['apple-mail'];
      return {
        type: 'upsert' as const,
        payload: {
          ...p,
          sourceMessageId: String(i + 10),
          storeKey: a.epoch,
          body: '<script>window.bad=1</script><p>safe</p><img src="https://tracker.invalid/t.gif" width="1" height="1">',
          bodyFormat: 'html' as const,
          timestamp: i < 120 ? 50 : null,
          bodyStatus: states[i % states.length]!,
          context: contexts[i % contexts.length]!,
          headers: [{ name: 'X-Test', value: '<img src=x onerror=bad>' }],
        },
      };
    });
    ingest.accept(
      {
        contractVersion: 1,
        source: 'apple-mail',
        accountId: a.id,
        streamId: 'inspection',
        ingestionOperationId: op.ingestion_operation_id!,
        generation: op.generation,
        batchId: 'all',
        sequence: 0,
        checkpoint: null,
        type: 'batch',
        terminal: true,
        mutations,
      },
      'available',
    );
    const first = listInspectedContent(db, { source: 'apple-mail', accountId: a.id, limit: 100 });
    const next = listInspectedContent(db, {
      source: 'apple-mail',
      accountId: a.id,
      limit: 100,
      cursor: first.nextCursor!,
    });
    expect(first.rows).toHaveLength(100);
    expect(next.rows).toHaveLength(26);
    expect(next.rows.at(-1)?.timestamp).toBeNull();
    expect(new Set([...first.rows, ...next.rows].map((x) => x.id)).size).toBe(126);
    expect(first.rows[0]).not.toHaveProperty('bodyMd');
    const details = [...first.rows, ...next.rows].map((r) => inspectContent(db, r.id)!);
    expect(new Set(details.map((d) => d.bodyStatus)).size).toBe(6);
    expect(new Set(details.map((d) => d.context)).size).toBe(3);
    const stored = db.prepare('SELECT record_id id,body_format format FROM apple_mail_messages').all() as Array<{
      id: string;
      format: string;
    }>;
    expect(details.map((d) => [d.id, d.bodyFormat])).toEqual(
      details.map((d) => [d.id, stored.find((s) => s.id === d.id)?.format]),
    );
    expect(details.some((d) => d.bodyFormat === 'html')).toBe(true);
    expect(details.some((d) => d.bodyMd?.includes('<script>'))).toBe(false);
    expect(JSON.stringify(details)).not.toContain('locator');
    expect(JSON.stringify(details)).not.toContain('tracker.invalid');
    expect(inspectionSummaries(db).find((s) => s.accountId === a.id)?.count).toBe(126);
    const other = ensureSourceAccount(db, 'gmail', 'other');
    expect(() => listInspectedContent(db, { source: 'apple-mail', accountId: other.id, limit: 10 })).toThrow(
      'account-mismatch',
    );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('lists an account until its deletion is pending, and then returns an empty page', async () => {
  const { root, db } = profile();
  try {
    const { account: a } = await seedLocalAppleMail(db);
    const request = { source: 'apple-mail' as const, accountId: a.id, limit: 10 };
    expect(listInspectedContent(db, request).rows.length).toBeGreaterThan(0);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(a.id);
    expect(listInspectedContent(db, request)).toEqual({ rows: [], nextCursor: null });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
