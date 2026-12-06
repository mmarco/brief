/**
 * D10: a Gmail run that meets the compose hold ends as yielded, keeping what it committed, so the shared `google`
 * lane moves on; nothing is recorded as a failure, and the next run carries on from the checkpoint.
 */
import { it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../db';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { GogGmailClient } from '../connectors/gmail/gog-client';
import type { GogSpawnFn } from '../connectors/gmail/gog-process';
import {
  createGmailFixture,
  fixtureTokens,
  FIXTURE_SELF_EMAIL,
  defaultFixtureMessages,
} from '../connectors/gmail/test-fixtures';
import { createGmailReadHolds, gmailReadGate, type GmailReadHolds } from '../shared/node/gmailReadHold';
import { runGmailSource } from './gmailSourceDriver';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { GMAIL_SOURCE_STREAM } from '../connectors/gmail/source-connector';
import type { SourceEnvelope } from '../source/contract';
import { listSourceSyncHealth } from '../db/source/sourceSyncSchedule';

const count = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;

function harness(spawnFn: GogSpawnFn, holds: GmailReadHolds, accountId: () => string, dir: string): GogGmailClient {
  return new GogGmailClient({
    binaryPath: '/unused',
    gogHome: join(dir, 'gog'),
    tokens: fixtureTokens(),
    credentials: { clientId: 'c', clientSecret: 's' },
    spawnFn,
    beforeSpawn: () => gmailReadGate(accountId(), holds)(),
  });
}

it('a run that meets the hold ends as yielded with its committed pages and checkpoint kept, then resumes to the whole corpus', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-held-')),
    db = open(join(dir, 'fixture.db'));
  try {
    const template = defaultFixtureMessages()[0]!;
    const fixture = createGmailFixture({
      pageSize: 10,
      messages: Array.from({ length: 60 }, (_, i) => ({
        ...template,
        id: `held-${String(i).padStart(4, '0')}`,
        internalDate: Date.now() - i * 60_000,
      })),
    });
    const holds = createGmailReadHolds();
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    const client = harness(fixture.spawnFn, holds, () => account.id, dir);
    let committedPages = 0;
    // The user opens a composer once the first page of messages is in.
    const afterAccept = async (envelope: SourceEnvelope, committed: boolean): Promise<void> => {
      if (committed && envelope.type === 'batch' && envelope.mutations.length > 0 && ++committedPages === 1)
        holds.hold(account.id, Date.now() + 60_000);
    };
    const held = await runGmailSource(db, client, account, {
      workDomains: [],
      signal: new AbortController().signal,
      afterAccept,
    });
    expect(held.yielded).toBe(true);
    const kept = count(db, 'SELECT count(*) n FROM gmail_messages');
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(60);
    expect(sourceCheckpoint(db, account.id, GMAIL_SOURCE_STREAM)).toBeTruthy();
    // Nothing recorded as a failure or an error for the account.
    expect(
      listSourceSyncHealth(db).filter((r) => r.account_id === account.id && (r.failure_count > 0 || r.error_code)),
    ).toEqual([]);
    // While held, the next run ends at once, reading nothing.
    const calls = fixture.invocations.length;
    expect(
      (await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal })).yielded,
    ).toBe(true);
    expect(fixture.invocations.length).toBe(calls);
    holds.release(account.id);
    const done = await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
    expect(done.yielded).not.toBe(true);
    expect(count(db, 'SELECT count(*) n FROM gmail_messages')).toBe(60);
    expect(count(db, `SELECT max(revision) n FROM source_records WHERE account_id='${account.id}'`)).toBe(1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('a Cancel during a hold still ends the run as cancelled, not as yielded', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-held-cancel-')),
    db = open(join(dir, 'fixture.db'));
  try {
    const fixture = createGmailFixture();
    const holds = createGmailReadHolds();
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    holds.hold(account.id, Date.now() + 60_000);
    const abort = new AbortController();
    abort.abort(new Error('cancelled'));
    await expect(
      runGmailSource(
        db,
        harness(fixture.spawnFn, holds, () => account.id, dir),
        account,
        {
          workDomains: [],
          signal: abort.signal,
        },
      ),
    ).rejects.toThrow('cancelled');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('a files step that meets the hold yields and puts the file back in the queue, never recording it as failed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-held-files-')),
    db = open(join(dir, 'fixture.db')),
    root = join(dir, 'files');
  try {
    const fixture = createGmailFixture({ attachmentFixtures: true });
    const holds = createGmailReadHolds();
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    let holdOnAttachment = false;
    const spawnFn: GogSpawnFn = (args, env, signal, stdin) => {
      // The hold lands while the first attachment downloads: the next one is refused mid-pass.
      if (holdOnAttachment && args[0] === 'gmail' && args[1] === 'attachment')
        holds.hold(account.id, Date.now() + 60_000);
      return fixture.spawnFn(args, env, signal, stdin);
    };
    const client = harness(spawnFn, holds, () => account.id, dir);
    await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
    const pending = count(db, "SELECT count(*) n FROM gmail_attachment_downloads WHERE state='pending'");
    expect(pending).toBeGreaterThan(1);
    holdOnAttachment = true;
    const files = await runGmailSource(db, client, account, {
      workDomains: [],
      signal: new AbortController().signal,
      filesRoot: root,
      step: 'files',
    });
    expect(files.yielded).toBe(true);
    expect(count(db, "SELECT count(*) n FROM gmail_attachment_downloads WHERE state='pending'")).toBe(pending - 1);
    expect(
      count(db, "SELECT count(*) n FROM gmail_attachment_downloads WHERE state NOT IN ('pending','downloaded')"),
    ).toBe(0);
    // Held from the start, a files step reads nothing.
    const calls = fixture.invocations.length;
    expect(
      (
        await runGmailSource(db, client, account, {
          workDomains: [],
          signal: new AbortController().signal,
          filesRoot: root,
          step: 'files',
        })
      ).yielded,
    ).toBe(true);
    expect(fixture.invocations.length).toBe(calls);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
